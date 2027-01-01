# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2027 ToFo (GitHub: AnyToho)
# Test "the game sets Direct3D up twice": builds both wrapper layers (or the adaptive one alone) for 32-bit Linux on a mock device.
# The same random game part B is run (1) on a fresh start and (2) after another part A and a second Direct3DCreate8 + CreateDevice.
# The calls that reach the device during part B (arguments, matrices, vertex data) must be the same in both.
# usage: python3 twice.py adaptive-folder merge-folder|none seeds
import subprocess,sys,os,re,tempfile
A,M,N=sys.argv[1],sys.argv[2],int(sys.argv[3]); d=tempfile.mkdtemp()
fix=lambda s,p:re.sub(r'_(flushFromThunk|g_orig)',r'\1',s.replace('_thk','thk')) if not p else re.sub(r'\bg_orig\b','m_orig',re.sub(r'flushFromThunk','mFlushFromThunk',re.sub(r'_(flushFromThunk|g_orig)',r'\1',s.replace('_thk','thk')))).replace('thk','mthk').replace('Direct3DCreate8_','mergeCreate8_')
open(d+'/adaptive_native.c','w').write(fix(open(A+'/adaptive.c').read(),0))
two=M!='none'
if two: open(d+'/merge_native.c','w').write('#define __declspec(x)\n'+fix(open(M+'/d3d8wrap.c').read(),1))
t=open(A+'/test.c').read(); head,_=t.split('static void* d3dvt[20];')
head=head.replace('void* WINAPI LoadLibraryA(const char* n){(void)n;return (void*)1;}','void* WINAPI LoadLibraryA(const char* n){while(*n){if(n[0]==\'_\'&&n[1]==\'m\')return (void*)1;n++;}return (void*)2;}')
# a log of everything that reaches the device below the layers
head=head.replace('#define D ((Dev*)d)','''#define D ((Dev*)d)
static u32 logH, logN; static void L(void* d,u32 a){ if(a-(u32)TEX<sizeof TEX)a-=(u32)TEX; else if(a-(u32)VB<sizeof VB)a=a-(u32)VB+1; if(d==(void*)&dB){logH=(logH^a)*16777619u;logH^=logH>>13;} } static void LM(void* d,u32 p,u32 n){for(u32 i=0;i<n/4;i++)L(d,((u32*)p)[i]);logN++;}
''')
def log(name,body):
    global head
    i=head.index('static HR WINAPI '+name+'('); j=head.index('{',i)+1; head=head[:j]+body+head[j:]
log('mRS','L(d,50);L(d,a);L(d,v);'); log('mTSS','L(d,63);L(d,a);L(d,b);L(d,v);'); log('mTex','L(d,61);L(d,a);L(d,v);'); log('mVS','L(d,76);L(d,v);'); log('mStream','L(d,83);L(d,vb);L(d,st);')
log('mXf','L(d,37);L(d,t);LM(d,m,64);'); log('mVp','L(d,40);LM(d,v,24);'); log('mScene','L(d,34);'); log('mMat','L(d,42);'); log('mClear','L(d,36);'); log('mPresent','L(d,15);return 0;')
log('mDP','if(!D->s.vb)die("DrawPrimitive with no stream");L(d,70);L(d,t);L(d,st);L(d,n);logN++;return 0;')
log('mDPUP','L(d,72);L(d,t);L(d,n);L(d,st);LM(d,p,st*(t==4?n*3:n+2));D->s.vb=0;return 0;')
head=head.replace('if(d!=&dB||!checking)return;','return;')
main='''
static void* d3dvt[20]; static void** d3dObj=d3dvt; static u32 creates;
static HR WINAPI mCreate(void* s,u32 a,u32 b,u32 c,u32 e,u32 f,u32 pp){(void)s;(void)a;(void)b;(void)c;(void)e;(void)f;creates++;for(u32 i=0;i<sizeof(State)/4;i++){((u32*)&dA.s)[i]=0;((u32*)&dB.s)[i]=0;((u32*)&game)[i]=0;}*(void**)pp=&dB;return 0;}
static void* WINAPI mD3D(u32 v){(void)v;if(!d3dvt[15])d3dvt[15]=(void*)mCreate;return &d3dObj;}   // one vtable for every object, as in Wine
void* WINAPI mergeCreate8_(u32);
void* WINAPI GetProcAddress(void* h,const char* n){(void)n;return h==(void*)1&&TWO?(void*)mergeCreate8_:(void*)mD3D;}
#if !TWO
void* WINAPI mergeCreate8_(u32 v){(void)v;return 0;}
#endif
static const char cfg[]="mode=merge\\nn=2\\nreport=5000\\nhold=1\\n";
void* WINAPI CreateFileA(const char* a,u32 b,u32 c,void* e,u32 f,u32 g,void* h){return (void*)5;} BOOL WINAPI CloseHandle(void* h){return 1;}
BOOL WINAPI ReadFile(void* h,void* p,u32 n,u32* got,void* o){u32 i=0;for(;cfg[i];i++)((char*)p)[i]=cfg[i];*got=i;return 1;}
BOOL WINAPI QueryPerformanceCounter(void* p){((u32*)p)[0]=tick;((u32*)p)[1]=0;return 1;} BOOL WINAPI QueryPerformanceFrequency(void* p){((u32*)p)[0]=10000000;((u32*)p)[1]=0;return 1;}
static HR WINAPI mCreateVB(void* d,u32 len,u32 us,u32 f,u32 pool,u32 pp){(void)d;(void)len;(void)us;(void)f;*(void**)pp=&VB[pool];return 0;}
static void setup(void){ void*** a=Direct3DCreate8_(220); void* dev=0; u32 c=creates; ((F6)(*a)[15])(a,0,1,0,0,0,(u32)&dev); if(creates!=c+1||dev!=&dB)die("device not created once"); }
static void part(u32 seed,int frames,int cut){ rng=seed*2654435761u|1; style=seed%3; checking=0; for(int i=0;i<2;i++){void* out;CALL(&dB,23,F5,&dB,80,0,0,i,(u32)&out);relock(i);}
  if(!cut){active=1;phaseFrames=phaseIn=phaseOut=0;}
  rs(7,1);rs(14,1);rs(19,5);rs(20,6);rs(27,1);rs(22,1);rs(60,0);tex(0,&TEX[0]);tex(1,0);tex(2,0);tss(0,24,0); for(int f=0;f<frames;f++)frame();
  if(cut){ // leave with draws and settings still held back, as a game that closes in the middle of a picture
    float w[16]={1,0,0,0,0,1,0,0,0,0,1,0,50,60,10,1}; for(int i=0;i<9;i++){tex(0,&TEX[i%3]);rs(20,i%2?2:6);w[12]=(float)(i*40);xform(256,w);fvf(0x102);stream(&VB[i%2],20);BOTH(70,F3,5,0,2);} } }
void cmain(u32 argc){ u32 SECOND=argc-1;
  rvt[1]=(void*)rAdd;rvt[2]=(void*)rRel;rvt[11]=(void*)rLock;rvt[12]=(void*)rUnlock;
  for(int i=0;i<8;i++){TEX[i].vt=rvt;TEX[i].refs=1;} for(int i=0;i<4;i++){VB[i].vt=rvt;VB[i].refs=1;}
  fill(vtA);fill(vtB);vtB[23]=(void*)mCreateVB;dA.vt=vtA;dB.vt=vtB;
  setup(); if(SECOND)for(int k=0;k<SECOND;k++){ part(SEED+1000+k,3,1); setup(); }
  tick=100000; logH=2166136261u;logN=0; part(SEED,6,0);
  for(int i=0;i<8;i++)if(TEX[i].refs!=1)die("texture reference leak");
  say("calls=");num(logN);say(" hash=");num(logH);say("\\n"); sys3(1,0,0,0);
}
__asm__(".globl _start\\n_start:\\n movl (%esp),%eax\\n andl $-16,%esp\\n subl $16,%esp\\n movl %eax,(%esp)\\n call cmain\\n hlt\\n");
'''
open(d+'/t.c','w').write(head+main)
fl='--target=i686-linux-gnu -O2 -msse2 -mfpmath=sse -fno-strict-aliasing -ffreestanding -fno-builtin -fno-stack-protector -mstackrealign -w'.split()
def sh(a): 
    r=subprocess.run(a,capture_output=True,text=True,cwd=d); 
    if r.returncode: print(r.stderr[:2500]); sys.exit(2)
if two: sh(['clang',*fl,'-c','merge_native.c','-o','m.o'])
first=[]; res={'same':0,'different calls':0,'stack overflow / crash':0,'other':0}; ex=''
for seed in range(1,N+1):
    o=[]
    # one program for all three runs: the number of arguments says how often the game sets up again first (addresses stay equal)
    for second in (0,1,2):
        if second==0: sh(['clang',*fl,f'-DSEED={seed}',f'-DTWO={int(two)}','-nostdlib','-static','-fuse-ld=lld','-Wl,-z,muldefs','t.c',*(['m.o'] if two else []),'-o','tt'])
        r=subprocess.run([d+'/tt']+['x']*second,capture_output=True,text=True,timeout=120); o.append((r.returncode,r.stdout.strip()))
    first.append(o[0][1])
    if o[0][0]: res['other']+=1; ex=ex or str(o)
    else:
        for x in o[1:]:
            k='stack overflow / crash' if x[0]<0 else 'other' if x[0] else 'same' if x[1]==o[0][1] else 'different calls'; res[k]+=1
            if k!='same': ex=ex or str(o)
print(A,'+',M,res,ex[:300])
if len(sys.argv)>4: open(sys.argv[4],'w').write('\n'.join(first))
