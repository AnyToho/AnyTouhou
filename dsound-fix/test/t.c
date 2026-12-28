// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
#define _GNU_SOURCE
#include "shim.h"
#include <stdio.h>
#include <sys/mman.h>
extern int g_engine,g_calls;
void old_setget(IDirectSoundBufferImpl*,int);void new_setget(IDirectSoundBufferImpl*,int);
DWORD old_mix(IDirectSoundBufferImpl*,float*,DWORD);DWORD new_mix(IDirectSoundBufferImpl*,float*,DWORD);
void old_norm(float*,SHORT*,unsigned); DWORD host_call(DWORD,const void*,void*,DWORD);
static uint64_t R=88172645463325252ull; static uint32_t rnd(){R^=R<<13;R^=R>>7;R^=R<<17;return R>>11;}
int main(int ac,char**av){ g_engine=atoi(av[1]); int N=atoi(av[2]); long diff=0,cases=0,state=0,skipped=0;
 BYTE*A=mmap(0,1<<26,3,MAP_PRIVATE|MAP_ANONYMOUS|MAP_32BIT,-1,0); BYTE*mem=A,*com=A+(1<<22); float*m1=(float*)(A+(2<<22)),*m2=(float*)(A+(3<<22)); SHORT*s=(SHORT*)(A+(4<<22)),*s2=(SHORT*)(A+(5<<22));
 int rates[]={8000,11025,16000,22050,32000,44100,48000,96000,100,200000}; int outs[]={11025,22050,44100,48000}; int chs[]={1,2,1,2,1,2,4,6}; long by[4]={0};
 for(int c=0;c<N;c++){ WF iw,ow; memset(&iw,0,sizeof iw); memset(&ow,0,sizeof ow); int ieee=rnd()%8==0; iw.nChannels=chs[rnd()%8]; iw.wBitsPerSample=ieee?32:8*(1+rnd()%4); if(!ieee&&rnd()%2)iw.wBitsPerSample=16; iw.nBlockAlign=iw.nChannels*iw.wBitsPerSample/8;
  ow.nChannels=rnd()%8?2:1; ow.nSamplesPerSec=outs[rnd()%4]; DWORD freq=rnd()%3?rates[rnd()%10]:100+rnd()%199000;
  DEV d1={0},d2={0}; d1.pwfx=d2.pwfx=&ow; BM bm={mem}; IDirectSoundBufferImpl a; memset(&a,0,sizeof a); a.pwfx=&iw;a.buffer=&bm;a.playflags=rnd()%2;a.state=2;a.freq=freq; a.writelead=freq/100*iw.nBlockAlign; a.maxwritelead=2000*iw.nBlockAlign;
  DWORD fr=1+rnd()%(rnd()%3?30000:300); a.buflen=fr*iw.nBlockAlign; a.committedbuff=com; a.sec_mixpos=rnd()%fr*iw.nBlockAlign; a.freqAdjustNum=freq;a.freqAdjustDen=ow.nSamplesPerSec; a.freqAccNum=freq==ow.nSamplesPerSec?0:rnd()%a.freqAdjustDen; a.firgain=min(1.0f,a.freqAdjustDen/(float)freq);
  a.use_committed=rnd()%4==0&&a.writelead; a.committed_mixpos=a.use_committed?rnd()%(a.writelead/iw.nBlockAlign)*iw.nBlockAlign:0;
  a.dsbd.dwFlags=(rnd()%2?0x40:0)|(rnd()%2?0x80:0)|(rnd()%8?0:0x10); a.volpan.lVolume=rnd()%2?-(int)(rnd()%5000):0; a.volpan.lPan=rnd()%2?(int)(rnd()%4000)-2000:0; for(int i=0;i<6;i++)a.volpan.dwTotalAmpFactor[i]=rnd()%20?rnd()%65536:0;
  DSFilter F={(void*)1}; if(rnd()%10==0){a.num_filters=1;a.filters=&F;}
  int kind=rnd()%5; BYTE z=iw.wBitsPerSample==8?0x80:0; DWORD cl=a.writelead+64; /* 0 random,1 silent,2 mostly silent with islands,3 loud,4 sine */
  for(int k=0;k<2;k++){BYTE*p=k?com:mem;DWORD L=k?cl:a.buflen; if(ieee){float*f=(float*)p;for(DWORD i=0;i<L/4;i++)f[i]=kind==1?0:((int)(rnd()%20001)-10000)/8000.f*(kind==2?rnd()%50==0:1);} else for(DWORD i=0;i<L;i++)p[i]=kind==1?z:kind==2?(rnd()%500?z:rnd()):kind==4?(BYTE)(127*sin(i*.01)):rnd();}
  if(kind==2&&!ieee){ /* long silent stretch */ DWORD x=rnd()%a.buflen; memset(mem+x,z,a.buflen-x);} 
  IDirectSoundBufferImpl b=a; a.device=&d1;b.device=&d2; old_setget(&a,ieee);new_setget(&b,ieee);
  for(int round=0;round<4&&a.state;round++){ DWORD n=1+rnd()%(rnd()%4?ow.nSamplesPerSec/100:ow.nSamplesPerSec/33); for(DWORD i=0;i<n*2+8;i++)m1[i]=m2[i]=rnd()%3?((int)(rnd()%2001)-1000)/1000.f:0; 
   if(kind==1&&a.num_filters==0)skipped++;
   IDirectSoundBufferImpl a0=a; old_mix(&a,m1,n); new_mix(&b,m2,n); cases++;
   if(a.sec_mixpos!=b.sec_mixpos||a.freqAccNum!=b.freqAccNum||a.state!=b.state||a.use_committed!=b.use_committed||a.committed_mixpos!=b.committed_mixpos)state++;
   int bad=0; for(DWORD i=0;i<n*2+8;i++) if(m1[i]!=m2[i]&&!(m1[i]!=m1[i]&&m2[i]!=m2[i]))bad++;
   if(bad){ if(!a.num_filters)by[0]++; if(diff<3)printf("DIFF case %d round %d bad %d: ch %d->%d bits %d ieee %d freq %u->%u loop %u buflen %u n %u committed %d kind %d filt %d\n",c,round,bad,iw.nChannels,ow.nChannels,iw.wBitsPerSample,ieee,freq,ow.nSamplesPerSec,a0.playflags,a0.buflen,n,a0.use_committed,kind,a.num_filters); diff++; }
   if(a.num_filters==0&&g_engine){ old_norm(m1,s,n*2); if(host_call(0x41545332,m2,s2,n*2)!=1||memcmp(s,s2,n*4)){ static int q; if(q++<3)printf("NORM diff\n"); } }
  }
  free(d1.tmp_buffer);free(d1.cp_buffer);free(d2.tmp_buffer);free(d2.cp_buffer);
 }
 printf("differences without an effect: %ld\n",by[0]); printf("engine=%d mixes=%ld sample differences in %ld, position differences in %ld, silent mixes %ld, native calls %d\n",g_engine,cases,diff,state,skipped,g_calls); return 0;}
