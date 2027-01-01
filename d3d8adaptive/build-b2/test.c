// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
#define __declspec(x)
#include "adaptive_native.c"
static int sys3(int n,int a,int b,int c){int r;__asm__ volatile("int $0x80":"=a"(r):"a"(n),"b"(a),"c"(b),"d"(c):"memory");return r;}
static void say(const char* s){int n=0;while(s[n])n++;sys3(4,1,(int)s,n);}
static void num(u32 v){char t[12];int i=11;t[i]=0;do{t[--i]='0'+v%10;v/=10;}while(v);say(t+i);}
static void die(const char* s){say("FAIL: ");say(s);say("\n");sys3(1,1,0,0);}
static u32 tick=1;
void* WINAPI LoadLibraryA(const char* n){(void)n;return (void*)1;}
u32 WINAPI GetTickCount(void){return tick;}
void* WINAPI GetStdHandle(u32 x){(void)x;return (void*)1;}
static int quiet=1;
BOOL WINAPI WriteFile(void* h,const void* p,u32 n,u32* w,void* q){(void)h;(void)q;*w=n;if(!quiet)sys3(4,1,(int)p,(int)n);return 1;}
BOOL WINAPI VirtualProtect(void* a,u32 b,u32 c,u32* d){(void)a;(void)b;*d=c;return 1;}

// ---- reference counted fake resources ----
typedef struct { void** vt; int refs; u32 id; u8 data[4096]; } Res;
static void* rvt[20];
static HR WINAPI rAdd(void* r){return ++((Res*)r)->refs;}
static HR WINAPI rRel(void* r){return --((Res*)r)->refs;}
static HR WINAPI rLock(void* r,u32 off,u32 size,u32 pp,u32 fl){(void)size;(void)fl;*(u8**)pp=((Res*)r)->data+off;return 0;}
static HR WINAPI rUnlock(void* r){(void)r;return 0;}
static Res TEX[8], VB[4];

// ---- mock device: keeps state and rasterizes ----
#define W 640
#define H 480
typedef struct { u32 rs[256], tss[8][32], tex[8], fvf, vb, stride, world[16], texm[16], view[16], proj[16], vp[6]; } State;
typedef struct { void** vt; State s; u32 fb[H][W]; float zb[H][W]; u32 draws, switches, last; } Dev;
static Dev dA, dB;   // A: direct, B: below the layer
static State game; static int checking;
static void mclear(Dev* d){for(int y=0;y<H;y++)for(int x=0;x<W;x++){d->fb[y][x]=0;d->zb[y][x]=1.0f;}}
static u32 hh(u32 h,u32 v){return (h^v)*16777619u;}
static u32 colorOf(const State* s,u32 tag){
  u32 h=2166136261u; for(int i=0;i<256;i++)h=hh(h,s->rs[i]); for(int a=0;a<3;a++)for(int i=0;i<32;i++)h=hh(h,s->tss[a][i]);
  h=hh(h,s->tex[0]);h=hh(h,s->tex[1]);h=hh(h,s->tex[2]);h=hh(h,s->fvf);h=hh(h,tag); if(s->tss[0][24]==2&&(s->fvf&0xE)!=4){h=hh(h,s->texm[8]);h=hh(h,s->texm[9]);}
  return h^(h>>15);
}
static u32 sat(u32 a){return a>255?255:a;}
static void pixel(Dev* d,int x,int y,float z,u32 src){
  const State* s=&d->s;
  if(s->rs[7]&&!(z<=d->zb[y][x]))return;
  if(s->rs[14])d->zb[y][x]=z;
  u32 dst=d->fb[y][x],out=src;
  if(s->rs[27]){u32 a=src>>24; out=0; for(int k=0;k<32;k+=8){u32 sc=(src>>k)&255,dc=(dst>>k)&255;
      u32 sf=s->rs[19]==2?255:s->rs[19]==5?a:0; u32 df=s->rs[20]==2?255:s->rs[20]==6?255-a:0;
      out|=sat(sc*sf/255+dc*df/255)<<k;}}
  d->fb[y][x]=out;
}
static float fl(u32 v){union{u32 u;float f;}x;x.u=v;return x.f;}
static u32 fu(float v){union{u32 u;float f;}x;x.f=v;return x.u;}
static void tri(Dev* d,const float* p0,const float* p1,const float* p2,u32 col){
  float minx=p0[0],maxx=p0[0],miny=p0[1],maxy=p0[1]; const float* p[3]={p0,p1,p2};
  for(int i=1;i<3;i++){if(p[i][0]<minx)minx=p[i][0];if(p[i][0]>maxx)maxx=p[i][0];if(p[i][1]<miny)miny=p[i][1];if(p[i][1]>maxy)maxy=p[i][1];}
  int x0=(int)minx-1,x1=(int)maxx+1,y0=(int)miny-1,y1=(int)maxy+1; if(x0<0)x0=0;if(y0<0)y0=0;if(x1>W-1)x1=W-1;if(y1>H-1)y1=H-1;
  float area=(p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0]); if(area==0)return;
  for(int y=y0;y<=y1;y++)for(int x=x0;x<=x1;x++){
    float px=x+0.0f,py=y+0.0f;
    float e0=((p2[0]-p1[0])*(py-p1[1])-(p2[1]-p1[1])*(px-p1[0]))/area;
    float e1=((p0[0]-p2[0])*(py-p2[1])-(p0[1]-p2[1])*(px-p2[0]))/area;
    float e2=1.0f-e0-e1; if(e0<0||e1<0||e2<0)continue;
    pixel(d,x,y,e0*p0[2]+e1*p1[2]+e2*p2[2],col);
  }
}
static void raster(Dev* d,u32 type,u32 prims,const u8* data,u32 stride){
  State* s=&d->s; u32 fvf=s->fvf;
  u32 nv=type==4?prims*3:prims+2; static float sv[512][4]; if(nv>512)die("nv");
  for(u32 i=0;i<nv;i++){const float* p=(const float*)(data+i*stride);
    if((fvf&0xE)==4){sv[i][0]=p[0];sv[i][1]=p[1];sv[i][2]=p[2];}
    else{ float v[4]={p[0],p[1],p[2],1},t[4]; const u32* M[3]={s->world,s->view,s->proj};
      for(int m=0;m<3;m++){for(int j=0;j<4;j++)t[j]=v[0]*fl(M[m][j])+v[1]*fl(M[m][4+j])+v[2]*fl(M[m][8+j])+v[3]*fl(M[m][12+j]);for(int j=0;j<4;j++)v[j]=t[j];}
      if(v[3]<=0.001f)return;
      sv[i][0]=(float)s->vp[0]+(v[0]/v[3]+1)*0.5f*s->vp[2];sv[i][1]=(float)s->vp[1]+(1-v[1]/v[3])*0.5f*s->vp[3];sv[i][2]=v[2]/v[3];}
  }
  u32 tag=((const u32*)data)[stride/4-1];
  u32 col=colorOf(s,hh(tag,s->rs[60]));
  u32 h=colorOf(s,s->vb&&0); if(h!=d->last){d->switches++;d->last=h;}
  for(u32 t=0;t<prims;t++){u32 a,b,c; if(type==4){a=t*3;b=a+1;c=a+2;}else if(type==5){a=t;b=t+1;c=t+2;}else{a=0;b=t+1;c=t+2;}
    tri(d,sv[a],sv[b],sv[c],col);}
  d->draws++;
}
#define D ((Dev*)d)
static HR WINAPI mRS(void* d,u32 a,u32 v){D->s.rs[a]=v;return 0;}
static HR WINAPI mTSS(void* d,u32 a,u32 b,u32 v){D->s.tss[a][b]=v;return 0;}
static HR WINAPI mTex(void* d,u32 a,u32 v){D->s.tex[a]=v;return 0;}
static HR WINAPI mVS(void* d,u32 v){D->s.fvf=v;return 0;}
static HR WINAPI mStream(void* d,u32 n,u32 vb,u32 st){(void)n;D->s.vb=vb;D->s.stride=st;return 0;}
static HR WINAPI mXf(void* d,u32 t,u32 m){u32* to=t==256?D->s.world:t==16?D->s.texm:t==2?D->s.view:D->s.proj;for(int i=0;i<16;i++)to[i]=((u32*)m)[i];return 0;}
static HR WINAPI mVp(void* d,u32 v){for(int i=0;i<6;i++)D->s.vp[i]=((u32*)v)[i];return 0;}
static HR WINAPI mDP(void* d,u32 t,u32 st,u32 n){if(!D->s.vb)die("DrawPrimitive with no stream");raster(D,t,n,((Res*)D->s.vb)->data+st*D->s.stride,D->s.stride);return 0;}
static HR WINAPI mDPUP(void* d,u32 t,u32 n,u32 p,u32 st){raster(D,t,n,(const u8*)p,st);D->s.vb=0;D->s.stride=0;return 0;}
static void check(Dev* d){
  if(d!=&dB||!checking)return; const u32* a=(const u32*)&d->s; const u32* b=(const u32*)&game;
  for(u32 i=0;i<sizeof(State)/4;i++)if(a[i]!=b[i]){say("word ");num(i);say(" ");die("device state differs from the game's at a barrier");}
}
static HR WINAPI mScene(void* d){check(D);return 0;}
static HR WINAPI mMat(void* d,u32 m){(void)m;check(D);return 0;}
static HR WINAPI mClear(void* d,u32 a,u32 b,u32 c,u32 e,u32 f,u32 g){(void)a;(void)b;(void)c;(void)e;(void)f;(void)g;check(D);mclear(D);return 0;}
static u32 frameHash[2];
static HR WINAPI mPresent(void* d,u32 a,u32 b,u32 c,u32 e){(void)a;(void)b;(void)c;(void)e;check(D);u32 h=2166136261u;for(int y=0;y<H;y++)for(int x=0;x<W;x++)h=hh(h,D->fb[y][x]);frameHash[D==&dB]=h;return 0;}
static HR WINAPI mNull(void* d){(void)d;return 0;}
static void* vtA[97]; static void* vtB[97];
static void fill(void** vt){for(int i=0;i<97;i++)vt[i]=(void*)mNull;vt[15]=(void*)mPresent;vt[34]=(void*)mScene;vt[35]=(void*)mScene;vt[36]=(void*)mClear;
  vt[37]=(void*)mXf;vt[40]=(void*)mVp;vt[42]=(void*)mMat;vt[50]=(void*)mRS;vt[61]=(void*)mTex;vt[63]=(void*)mTSS;vt[70]=(void*)mDP;vt[72]=(void*)mDPUP;vt[76]=(void*)mVS;vt[83]=(void*)mStream;}

// ---- random game: every call goes to the direct device and through the layer ----
static u32 rng=1; static u32 R(u32 n){rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return rng%n;}
#define CALL(dev,i,T,...) ((T)((dev)->vt[i]))(__VA_ARGS__)
#define BOTH(i,T,...) do{CALL(&dA,i,T,&dA,__VA_ARGS__);CALL(&dB,i,T,&dB,__VA_ARGS__);}while(0)
static void rs(u32 a,u32 v){game.rs[a]=v;BOTH(50,F2,a,v);}
static void tss(u32 a,u32 b,u32 v){game.tss[a][b]=v;BOTH(63,F3,a,b,v);}
static void tex(u32 a,Res* t){game.tex[a]=(u32)t;BOTH(61,F2,a,(u32)t);}
static void fvf(u32 v){game.fvf=v;BOTH(76,F1,v);}
static void stream(Res* b,u32 st){game.vb=(u32)b;game.stride=st;BOTH(83,F3,0,(u32)b,st);}
static void xform(u32 t,const float* m){u32* to=t==256?game.world:t==16?game.texm:t==2?game.view:game.proj;for(int i=0;i<16;i++)to[i]=fu(m[i]);BOTH(37,F2,t,(u32)m);}
static void relock(int i){
  u8* p; float half=(i?20.0f:8.0f)+R(6);
  for(int k=0;k<2;k++){Dev* d=k?&dB:&dA;(void)d;}
  VB[i].vt=rvt; CALL((&VB[i]),11,F4,&VB[i],0,80,(u32)&p,0);
  float q[4][5]={{-half,-half,0,0,0},{half,-half,0,1,0},{-half,half,0,0,1},{half,half,0,1,1}};
  for(int a=0;a<4;a++){for(int b=0;b<5;b++)((float*)p)[a*5+b]=q[a][b];((u32*)p)[a*5+4]=R(3)+i*7;}
  CALL((&VB[i]),12,F0,&VB[i]);
}
static int style;   // 0 sprites in two looks mixed; 1 anything can change; 2 additive bullets
static void frame(void){
  static const float ident[16]={1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1};
  u32 v[6]={0,0,640,480,0,0x3f800000}; if(style==1&&R(4)==0){v[0]=32;v[1]=16;v[2]=384;v[3]=448;}
  for(int i=0;i<6;i++)game.vp[i]=v[i]; BOTH(40,F1,(u32)v);
  BOTH(36,F6,0,0,3,0,0x3f800000,0); CALL(&dA,34,F0,&dA);CALL(&dB,34,F0,&dB);
  float view[16]={1,0,0,0,0,1,0,0,0,0,1,0,-320,-240,500,1};
  float proj[16]={2*500.0f/640,0,0,0,0,2*500.0f/480,0,0,0,0,1.001f,1,0,0,-1.001f,0};
  xform(2,view);xform(3,proj);
  u32 n=20+R(style==2?600:250);
  for(u32 i=0;i<n;i++){
    u32 up=R(2);
    if(style==1){
      for(u32 k=R(4);k;k--){switch(R(12)){case 0:rs(27,R(2));break;case 1:rs(19,R(2)?5:2);break;case 2:rs(20,R(2)?2:6);break;case 3:rs(14,R(2));break;case 4:rs(7,R(2));break;
        case 5:tex(R(2),&TEX[R(4)]);break;case 6:tss(R(2),1+R(6),R(4));break;case 7:tss(0,24,R(2)*2);break;case 8:rs(22,1+R(3));break;case 9:rs(R(2)?52:171,R(2));break;
        case 10:if(R(8)==0){checking=1;BOTH(42,F1,0);}break;case 11:if(R(6)==0){if(R(2))relock(R(2));else tex(2,&TEX[R(4)]);}break;}}
    } else if(style==0){ u32 k=R(3); tex(0,&TEX[k]); rs(20,k==2?2:6); rs(14,k==0); }
    else { tex(0,&TEX[R(3)]); rs(20,2); rs(14,R(6)==0); if(R(50)==0)rs(20,6); }
    if(R(3)==0)rs(60,R(5)*0x1234567u);
    if(game.tss[0][24]==2&&R(3)==0){float t[16];for(int j=0;j<16;j++)t[j]=ident[j];t[8]=(float)R(4);t[9]=(float)R(4);xform(16,t);}
    float cx=(float)((int)R(700)-30),cy=(float)((int)R(540)-30); if(R(3)==0){cx=(float)(100+R(120));cy=(float)(100+R(120));}
    float sz=(float)(3+R(R(20)==0?150:14)), z=R(10)/11.0f+0.02f;
    if(up){
      static float q[4][7]; u32 tag=R(3);
      float c[4][2]={{cx-sz,cy-sz},{cx+sz,cy-sz},{cx-sz,cy+sz},{cx+sz,cy+sz}};
      for(int a=0;a<4;a++){q[a][0]=c[a][0]+R(100)/100.0f;q[a][1]=c[a][1]+R(100)/100.0f;q[a][2]=z;q[a][3]=1;q[a][4]=0;q[a][5]=0;((u32*)q[a])[6]=tag;}
      fvf(0x144);
      BOTH(72,F4,5,2,(u32)q,28); game.vb=0;game.stride=0;
    } else {
      float w[16]; for(int j=0;j<16;j++)w[j]=ident[j];
      float s=(float)(1+R(8))*0.25f; w[0]=s;w[5]=s; if(R(3)==0){w[1]=0.5f*s;w[4]=-0.5f*s;}
      w[12]=cx;w[13]=480-cy;w[14]=(style==1&&R(30)==0)?-600.0f:z*100;
      xform(256,w); fvf(0x102); stream(&VB[R(2)],20);
      BOTH(70,F3,5,0,2);
    }
  }
  CALL(&dA,35,F0,&dA);CALL(&dB,35,F0,&dB);
  checking=1; tick+=17; BOTH(15,F4,0,0,0,0);
}
static void* d3dvt[20]; static void** d3dObj=d3dvt;
static HR WINAPI mCreate(void* s,u32 a,u32 b,u32 c,u32 e,u32 f,u32 pp){(void)s;(void)a;(void)b;(void)c;(void)e;(void)f;*(void**)pp=&dB;return 0;}
static void* WINAPI mD3D(u32 v){(void)v;d3dvt[15]=(void*)mCreate;return &d3dObj;}
void* WINAPI GetProcAddress(void* h,const char* n){(void)h;(void)n;return (void*)mD3D;}
static HR WINAPI mCreateVB(void* d,u32 len,u32 us,u32 f,u32 pool,u32 pp){(void)d;(void)len;(void)us;(void)f;*(void**)pp=&VB[pool];return 0;}

void cmain(void){
  rvt[1]=(void*)rAdd;rvt[2]=(void*)rRel;rvt[11]=(void*)rLock;rvt[12]=(void*)rUnlock;
  for(int i=0;i<8;i++){TEX[i].vt=rvt;TEX[i].refs=1;} for(int i=0;i<4;i++){VB[i].vt=rvt;VB[i].refs=1;}
  fill(vtA);fill(vtB);vtB[23]=(void*)mCreateVB;dA.vt=vtA;dB.vt=vtB;
  void*** a=Direct3DCreate8_(220); void* dev=0; ((F6)(*a)[15])(a,0,1,0,0,0,(u32)&dev);
  for(int i=0;i<2;i++){void* out;CALL(&dB,23,F5,&dB,80,0,0,i,(u32)&out);relock(i);}
  u32 frames=0,movedFrames=0,A=0,B=0;
  for(u32 seed=1;seed<=SEEDS;seed++){
    rng=seed*2654435761u|1; style=seed%3;
    active=1;phaseFrames=phaseIn=phaseOut=0;
    // known starting state
    checking=0; rs(7,1);rs(14,1);rs(19,5);rs(20,6);rs(27,1);rs(22,1);rs(60,0);tex(0,&TEX[0]);tex(1,0);tex(2,0);tss(0,24,0);
    for(int f=0;f<4;f++){ u32 sa=dA.switches,sb=dB.switches; frame(); frames++; A+=dA.switches-sa; B+=dB.switches-sb; if(sMoved)movedFrames++;
      if(frameHash[0]!=frameHash[1]){say("seed ");num(seed);say(" frame ");num(f);say(" ");die("picture differs");} }
    if(dA.draws!=dB.draws)die("draw count differs");
  }
  // back to an empty queue: every extra reference must have been released
  for(int i=0;i<8;i++)if(TEX[i].refs!=1)die("texture reference leak");
  for(int i=0;i<4;i++)if(VB[i].refs!=1)die("buffer reference leak");
  say("OK frames=");num(frames);say(" draws=");num(dA.draws);say(" switches direct=");num(A);say(" through layer=");num(B);say(" framesWithMoves=");num(movedFrames);say("\n");
  sys3(1,0,0,0);
}
__asm__(".globl _start\n_start:\n andl $-16,%esp\n call cmain\n hlt\n");
