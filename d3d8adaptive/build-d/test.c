// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// End-to-end test: the game's calls go to a mock device directly, and through this layer AND the real merge DLL source
// (../../d3d8wrap/build-t) to a second one. The mock resolves the texture stages the way Direct3D does (factor, diffuse,
// texture matrix), so batches with a moved factor or baked vertices compare equal only if they mean the same picture.
#define __declspec(x)
#include "adaptive_native.c"
static int sys3(int n,int a,int b,int c){int r;__asm__ volatile("int $0x80":"=a"(r):"a"(n),"b"(a),"c"(b),"d"(c):"memory");return r;}
static void say(const char* s){int n=0;while(s[n])n++;sys3(4,1,(int)s,n);}
static void num(u32 v){char t[12];int i=11;t[i]=0;do{t[--i]='0'+v%10;v/=10;}while(v);say(t+i);}
static void die(const char* s){say("FAIL: ");say(s);say("\n");sys3(1,1,0,0);}
static u32 tick=1;
void* WINAPI LoadLibraryA(const char* n){while(*n&&*n!='_')n++;return n[0]&&n[1]=='r'?(void*)2:(void*)1;}   // ..._real.dll or ..._merge.dll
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
typedef struct { void** vt; State s; u32 fb[H][W]; float zb[H][W]; u32 draws, tris, switches, last; } Dev;
static Dev dA, dB;   // A: direct, B: below the layer
static State game; static int checking;
static void mclear(Dev* d){for(int y=0;y<H;y++)for(int x=0;x<W;x++){d->fb[y][x]=0;d->zb[y][x]=1.0f;}}
static u32 hh(u32 h,u32 v){return (h^v)*16777619u;}
static float fl(u32 v);
static u32 fu(float v);
static u32 colorOf(const State* s,const u8* vtx,u32 stride){   // what one flat triangle looks like: settings with every argument resolved
  u32 f=s->fvf,xyz=(f&0xE)==2,off=xyz?12:16,diff=0xFFFFFFFFu; if(f&0x40){diff=*(const u32*)(vtx+off);off+=4;} if(f&0x80)off+=4;
  u32 h=2166136261u; for(int i=0;i<256;i++)if(i!=60)h=hh(h,s->rs[i]);
  const float* tc=(const float*)(vtx+off); float u=tc[0],v=tc[1];
  if(xyz&&s->tss[0][24]==2){float a=u*fl(s->texm[0])+v*fl(s->texm[4])+fl(s->texm[8]);v=u*fl(s->texm[1])+v*fl(s->texm[5])+fl(s->texm[9]);u=a;}
  h=hh(h,fu(u+0.0f));h=hh(h,fu(v+0.0f));h=hh(h,xyz);
  for(int st=0;st<3;st++){ if(s->tss[st][1]==1)break; h=hh(h,s->tex[st]);
    for(int i=0;i<32;i++){ if(xyz&&st==0&&i==24)continue; u32 x=s->tss[st][i];
      if(i==2||i==3||i==5||i==6){u32 op=s->tss[st][i<4?1:4]; if((op==1&&i>4)||(op==2&&(i==3||i==6))||(op==3&&(i==2||i==5)))continue; h=hh(h,x&~15u); if((x&15)==3)h=hh(h,s->rs[60]);else if((x&15)==0||((x&15)==1&&st==0))h=hh(h,diff);else h=hh(h,0x777+(x&15));}
      else h=hh(h,x);} }
  // things Direct3D works out from the untouched vertex: such a draw must arrive with its own matrices and coordinates
  if(xyz&&(s->rs[137]||s->rs[151]||s->tss[0][11]))for(int i=0;i<16;i++)h=hh(h,s->world[i]);
  if(s->tss[0][1]!=1&&s->tss[1][1]!=1){h=hh(h,fu(tc[0]));h=hh(h,fu(tc[1]));}
  (void)stride; return h^(h>>15);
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
  float area=(p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0]); if(area==0)return; if((d->s.rs[22]==2&&area>0)||(d->s.rs[22]==3&&area<0))return;   // back-face culling sees the corner order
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
  u32 nv=type==4?prims*3:prims+2; static float sv[60000][4]; if(nv>60000)die("nv");
  for(u32 i=0;i<nv;i++){const float* p=(const float*)(data+i*stride);
    if((fvf&0xE)==4){sv[i][0]=p[0];sv[i][1]=p[1];sv[i][2]=p[2];sv[i][3]=0;}
    else{ float v[4]={p[0],p[1],p[2],1},t[4]; const u32* M[3]={s->world,s->view,s->proj};
      for(int m=0;m<3;m++){for(int j=0;j<4;j++)t[j]=v[0]*fl(M[m][j])+v[1]*fl(M[m][4+j])+v[2]*fl(M[m][8+j])+v[3]*fl(M[m][12+j]);for(int j=0;j<4;j++)v[j]=t[j];}
      sv[i][3]=v[3]<=0.001f; if(sv[i][3])continue;
      sv[i][0]=(float)s->vp[0]+(v[0]/v[3]+1)*0.5f*s->vp[2];sv[i][1]=(float)s->vp[1]+(1-v[1]/v[3])*0.5f*s->vp[3];sv[i][2]=v[2]/v[3];}
  }
  for(u32 t=0;t<prims;t++){u32 a,b,c; if(type==4){a=t*3;b=a+1;c=a+2;}else if(type==5){a=t;b=t+1;c=t+2;if(t&1){b=t+2;c=t+1;}}else{a=0;b=t+1;c=t+2;}
    d->tris++; if(sv[a][3]||sv[b][3]||sv[c][3])continue;   // behind the camera
    tri(d,sv[a],sv[b],sv[c],colorOf(s,data+a*stride,stride));}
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
  if(d!=&dB||!checking)return; const u32* a=(const u32*)&d->s; const u32* b=(const u32*)&dA.s;
  for(u32 i=0;i<sizeof(State)/4;i++)if(a[i]!=b[i]){say("word ");num(i);say(" ");die("device state differs from the game's at a barrier");}
}
static HR WINAPI mScene(void* d){(void)d;return 0;}
static HR WINAPI mMat(void* d,u32 m){(void)d;(void)m;return 0;}
static HR WINAPI mBarrier(void* d,u32 a){(void)a;check(D);return 0;}   // a method neither DLL hooks: it must see the game's own state
static HR WINAPI mClear(void* d,u32 a,u32 b,u32 c,u32 e,u32 f,u32 g){(void)a;(void)b;(void)c;(void)e;(void)f;(void)g;mclear(D);return 0;}
static u32 frameHash[2];
static HR WINAPI mPresent(void* d,u32 a,u32 b,u32 c,u32 e){(void)a;(void)b;(void)c;(void)e;u32 h=2166136261u;for(int y=0;y<H;y++)for(int x=0;x<W;x++)h=hh(h,D->fb[y][x]);frameHash[D==&dB]=h;return 0;}
static HR WINAPI mGetXf(void* d,u32 t,u32 m){const u32* from=t==256?D->s.world:t==16?D->s.texm:t==2?D->s.view:D->s.proj;for(int i=0;i<16;i++)((u32*)m)[i]=from[i];return 0;}
static HR WINAPI mGetVp(void* d,u32 v){for(int i=0;i<6;i++)((u32*)v)[i]=D->s.vp[i];return 0;}
static HR WINAPI mNull(void* d){(void)d;return 0;}
static void* vtA[97]; static void* vtB[97];
static void fill(void** vt){for(int i=0;i<97;i++)vt[i]=(void*)mNull;vt[15]=(void*)mPresent;vt[34]=(void*)mScene;vt[35]=(void*)mScene;vt[36]=(void*)mClear;
  vt[37]=(void*)mXf;vt[38]=(void*)mGetXf;vt[40]=(void*)mVp;vt[41]=(void*)mGetVp;vt[42]=(void*)mMat;vt[66]=(void*)mBarrier;vt[50]=(void*)mRS;vt[61]=(void*)mTex;vt[63]=(void*)mTSS;vt[70]=(void*)mDP;vt[72]=(void*)mDPUP;vt[76]=(void*)mVS;vt[83]=(void*)mStream;}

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
  for(int a=0;a<4;a++){for(int b=0;b<5;b++)((float*)p)[a*5+b]=q[a][b]+(b>2?R(3)*0.25f:0);}
  CALL((&VB[i]),12,F0,&VB[i]);
}
#ifndef STATIC_VIEW
#define STATIC_VIEW 1
#endif
#ifndef FPS
#define FPS 4
#endif
static u32 toggles;
static void relock2(void){   // buffer 2: six vertices with a diffuse colour (list and fan draws)
  u8* p; CALL((&VB[2]),11,F4,&VB[2],0,144,(u32)&p,0); for(int a=0;a<6;a++){float* v=(float*)(p+a*24);v[0]=(float)R(30)-15;v[1]=(float)R(30)-15;v[2]=0;((u32*)v)[3]=R(4)*0x1020304u;v[4]=R(4)*0.25f;v[5]=R(4)*0.25f;}
  CALL((&VB[2]),12,F0,&VB[2]);
}
static int style;   // 0 sprites in two looks mixed; 1 anything can change; 2 additive bullets
static void frame(void){
  static const float ident[16]={1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1};
  u32 v[6]={0,0,640,480,0,0x3f800000}; if(style==1&&R(4)==0){v[0]=32;v[1]=16;v[2]=384;v[3]=448;}
  for(int i=0;i<6;i++)game.vp[i]=v[i]; BOTH(40,F1,(u32)v);
  BOTH(36,F6,0,0,3,0,0x3f800000,0); CALL(&dA,34,F0,&dA);CALL(&dB,34,F0,&dB);
  float view[16]={1,0,0,0,0,1,0,0,0,0,1,0,-320,-240,500,1};
  float proj[16]={2*500.0f/640,0,0,0,0,2*500.0f/480,0,0,0,0,1.001f,1,0,0,-1.001f,0};
  if(R(3)==0){view[12]+=(float)(R(200))-100;view[13]+=(float)(R(100))-50;view[0]=view[5]=0.7f+R(6)*0.1f;}   // a moving camera
  { static u32 fc; if (fc++ % STATIC_VIEW == 0) { xform(2,view);xform(3,proj); } }
  u32 n=20+R(style==2?600:250);
  for(u32 i=0;i<n;i++){
    if(R(150)==0){view[12]+=(float)(R(60))-30;xform(2,view);}
    u32 up=R(2);
    if(style==1){
      for(u32 k=R(4);k;k--){switch(R(12)){case 0:rs(27,R(2));break;case 1:rs(19,R(2)?5:2);break;case 2:rs(20,R(2)?2:6);break;case 3:rs(14,R(2));break;case 4:rs(7,R(2));break;
        case 5:tex(R(2),&TEX[R(4)]);break;case 6:tss(R(2),R(2)?2+R(2):5+R(2),R(4));break;case 7:tss(0,24,R(2)*2);break;case 8:rs(22,1+R(3));break;case 9:switch(R(7)){case 0:rs(137,R(3)==0);break;case 1:tss(0,11,R(3)==0);break;case 2:tss(1,1,R(3)?1:4);break;case 3:tss(0,2+R(2),R(4));break;case 4:rs(151,R(3)==0);break;default:rs(R(2)?52:171,R(2));}break;
        case 10:if(R(8)==0){checking=1;BOTH(66,F1,0);}break;case 11:if(R(6)==0){if(R(2)){if(R(3))relock(R(2));else relock2();}else tex(2,&TEX[R(4)]);}break;}}
    } else if(style==0){ u32 k=R(3); tex(0,&TEX[k]); rs(20,k==2?2:6); rs(14,k==0); }
    else { tex(0,&TEX[R(3)]); rs(20,2); rs(14,R(6)==0); if(R(50)==0)rs(20,6); }
    if(R(3)==0)rs(60,R(5)*0x1234567u);
    if(game.tss[0][24]==2&&R(3)==0){float t[16];for(int j=0;j<16;j++)t[j]=ident[j];t[8]=(float)R(4);t[9]=(float)R(4);xform(16,t);}
    float cx=(float)((int)R(700)-30),cy=(float)((int)R(540)-30); if(R(3)==0){cx=(float)(100+R(120));cy=(float)(100+R(120));}
    float sz=(float)(3+R(R(20)==0?150:14)), z=R(10)/11.0f+0.02f;
    if(up){
      static float q[4][7]; u32 tag=R(3);
      float c[4][2]={{cx-sz,cy-sz},{cx+sz,cy-sz},{cx-sz,cy+sz},{cx+sz,cy+sz}};
      for(int a=0;a<4;a++){q[a][0]=c[a][0]+R(100)/100.0f;q[a][1]=c[a][1]+R(100)/100.0f;q[a][2]=z;q[a][3]=1;((u32*)q[a])[4]=tag*0x3050709u;q[a][5]=tag*0.25f;q[a][6]=tag*0.5f;}
      if(R(4)){   // no diffuse colour (TH06): the factor can be moved into the vertices
        static float g[6][6]; u32 ty=R(5)==0?4:R(5)==0?6:5; u32 np=ty==5&&R(5)==0?4:2; int nv=ty==4||np==4?6:4;
        for(int a=0;a<nv;a++){for(int b=0;b<4;b++)g[a][b]=q[a&3][b];g[a][4]=q[a&3][5];g[a][5]=q[a&3][6];}
        fvf(0x104); BOTH(72,F4,ty,np,(u32)g,24);
        for(int a=0;a<6;a++)for(int b=0;b<6;b++)g[a][b]=-1;   // the game reuses its memory
      } else { fvf(0x144); BOTH(72,F4,5,2,(u32)q,28); }
      game.vb=0;game.stride=0;
    } else {
      float w[16]; for(int j=0;j<16;j++)w[j]=ident[j];
      float s=(float)(1+R(8))*0.25f; w[0]=s;w[5]=s; if(R(3)==0){w[1]=0.5f*s;w[4]=-0.5f*s;}
      w[12]=cx;w[13]=480-cy;w[14]=(style==1&&R(30)==0)?-600.0f:z*100;
      if(style==1&&R(25)==0)w[3]=0.0001f;   // a projective world matrix cannot be baked
      if(R(6))xform(256,w);
      u32 kind=style==2?0:R(12);
      if(kind==1){fvf(0x142);stream(&VB[2],24);u32 l=R(3);BOTH(70,F3,4+l,0,l?4:2);}
      else if(kind==2){fvf(0x102);stream(&VB[R(2)],20);BOTH(70,F3,6,0,2);}
      else if(kind==3){fvf(0x102);stream(&VB[R(2)],20);BOTH(70,F3,4,1,1);}
      else{fvf(0x102);stream(&VB[R(2)],20);BOTH(70,F3,5,0,2);}
    }
  }
  CALL(&dA,35,F0,&dA);CALL(&dB,35,F0,&dB);
  checking=1; tick+=17; BOTH(15,F4,0,0,0,0);
}
static void* d3dvt[20]; static void** d3dObj=d3dvt;
static HR WINAPI mCreate(void* s,u32 a,u32 b,u32 c,u32 e,u32 f,u32 pp){(void)s;(void)a;(void)b;(void)c;(void)e;(void)f;*(void**)pp=&dB;return 0;}
static void* WINAPI mD3D(u32 v){(void)v;d3dvt[15]=(void*)mCreate;return &d3dObj;}
extern void* WINAPI Merge_Create(u32); extern int WINAPI AnyBakeOk_(const u32*,const u8*); extern void WINAPI AnyDrawBaked_(u32,u32,const u8*,u32,u32,u32);
static u32 nBaked; static void WINAPI cntBaked(u32 a,u32 b,const u8* c,u32 d,u32 e,u32 f){nBaked++;AnyDrawBaked_(a,b,c,d,e,f);}
void* WINAPI GetProcAddress(void* h,const char* n){
  if(h==(void*)2)return (void*)mD3D;   // the merge DLL asks for the real one
  if(n[0]=='A'&&n[3]=='B')return (void*)AnyBakeOk_; if(n[0]=='A'&&n[3]=='D')return (void*)cntBaked;
  return (void*)Merge_Create;}
void* WINAPI CreateFileA(const char* n,u32 a,u32 b,void* c,u32 e,u32 f,void* g){(void)n;(void)a;(void)b;(void)c;(void)e;(void)f;(void)g;return (void*)3;}
BOOL WINAPI ReadFile(void* h,void* p,u32 n,u32* got,void* o){(void)h;(void)o;const char* c="mode=merge\nn=2\nreport=5000\nhold=1\n";u32 i=0;for(;c[i]&&i<n;i++)((char*)p)[i]=c[i];*got=i;return 1;}
BOOL WINAPI CloseHandle(void* h){(void)h;return 1;}
BOOL WINAPI QueryPerformanceCounter(void* p){((u32*)p)[0]=tick;((u32*)p)[1]=0;return 1;}
BOOL WINAPI QueryPerformanceFrequency(void* p){((u32*)p)[0]=1000;((u32*)p)[1]=0;return 1;}
static HR WINAPI mCreateVB(void* d,u32 len,u32 us,u32 f,u32 pool,u32 pp){(void)d;(void)len;(void)us;(void)f;*(void**)pp=&VB[pool];return 0;}

void cmain(void){
  rvt[1]=(void*)rAdd;rvt[2]=(void*)rRel;rvt[11]=(void*)rLock;rvt[12]=(void*)rUnlock;
  for(int i=0;i<8;i++){TEX[i].vt=rvt;TEX[i].refs=1;} for(int i=0;i<4;i++){VB[i].vt=rvt;VB[i].refs=1;}
  fill(vtA);fill(vtB);vtB[23]=(void*)mCreateVB;dA.vt=vtA;dB.vt=vtB;
  void*** a=Direct3DCreate8_(220); void* dev=0; ((F6)(*a)[15])(a,0,1,0,0,0,(u32)&dev);
  for(int i=0;i<3;i++){void* out;CALL(&dB,23,F5,&dB,i==2?144:80,0,0,i,(u32)&out);if(i<2)relock(i);else relock2();}
  u32 frames=0,movedFrames=0;
  for(u32 seed=1;seed<=SEEDS;seed++){
    rng=seed*2654435761u|1; style=seed%3;
#ifndef TOGGLE
    active=1;phaseFrames=phaseIn=phaseOut=0;
#endif
    // known starting state
    checking=0; rs(7,1);rs(14,1);rs(19,5);rs(20,6);rs(27,1);rs(22,1);rs(60,0);tex(0,&TEX[0]);tex(1,0);tex(2,0);tss(0,24,0);
    rs(137,0);rs(151,0);for(int st=0;st<3;st++)for(int i=0;i<32;i++)tss(st,i,0);
    u32 looks=R(4); tss(0,1,looks==3?2:4);tss(0,2,2);tss(0,3,looks==2?0:3);tss(0,4,4);tss(0,5,2);tss(0,6,3);tss(1,1,1);tss(2,1,1);tss(1,2,2);tss(1,3,1);tss(1,4,1);tss(1,5,2);tss(1,6,1);
    if(looks==1)tss(0,24,2);
    {float w0[16]={1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1};xform(256,w0);xform(16,w0);}
    for(int f=0;f<FPS;f++){ int was=active; frame(); frames++; toggles+=was!=active; if(sMoved)movedFrames++;
      if(frameHash[0]!=frameHash[1]){say("seed ");num(seed);say(" frame ");num(f);say(" ");die("picture differs");} }
    if(dA.tris!=dB.tris)die("triangle count differs");
  }
  // back to an empty queue: every extra reference must have been released
  for(int i=0;i<8;i++)if(TEX[i].refs!=1)die("texture reference leak");
  for(int i=0;i<4;i++)if(VB[i].refs!=1)die("buffer reference leak");
  say("OK frames=");num(frames);say(" draws=");num(dA.draws);say(" issued below=");num(dB.draws);say(" baked=");num(nBaked);say(" toggles=");num(toggles);say(" framesWithMoves=");num(movedFrames);say("\n");
  sys3(1,0,0,0);
}
__asm__(".globl _start\n_start:\n andl $-16,%esp\n call cmain\n hlt\n");
