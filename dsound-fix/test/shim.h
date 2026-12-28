// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <assert.h>
#include <xmmintrin.h>
typedef uint32_t DWORD,ULONG; typedef int32_t LONG,INT,BOOL,HRESULT; typedef unsigned UINT; typedef uint8_t BYTE; typedef int16_t SHORT; typedef int64_t LONG64; typedef uintptr_t ULONG_PTR,DWORD_PTR;
typedef void *LPVOID,*HANDLE;
#define TRUE 1
#define FALSE 0
#define TRACE(...) do{}while(0)
#define WARN(...) do{}while(0)
#define FIXME(...) do{}while(0)
#define FAILED(h) ((h)<0)
#define DECLSPEC_ALIGN(x) __attribute__((aligned(x)))
#define C_ASSERT(e) _Static_assert(e,"")
#define ARRAY_SIZE(a) (sizeof(a)/sizeof((a)[0]))
#define min(a,b) (((a)<(b))?(a):(b))
#define max(a,b) (((a)>(b))?(a):(b))
#define DS_MAX_CHANNELS 6
#define DSBPLAY_LOOPING 1
#define DSBCAPS_CTRL3D 0x10
#define DSBCAPS_CTRLPAN 0x40
#define DSBCAPS_CTRLVOLUME 0x80
#define DSBCAPS_CTRLPOSITIONNOTIFY 0x100
#define STATE_STOPPED 0
typedef struct {short nChannels; DWORD nSamplesPerSec; short nBlockAlign,wBitsPerSample;} WF;
typedef struct IDirectSoundBufferImpl IDirectSoundBufferImpl;
typedef float (*bitsgetfunc)(const IDirectSoundBufferImpl *, BYTE *, DWORD);
typedef void (*bitsputfunc)(const IDirectSoundBufferImpl *, DWORD, DWORD, float);
typedef struct {DWORD dwTotalAmpFactor[6]; LONG lVolume,lPan;} DSVOLUMEPAN;
typedef struct {float *tmp_buffer,*cp_buffer; DWORD tmp_buffer_len,cp_buffer_len; WF *pwfx;} DEV;
typedef struct {BYTE *memory;} BM;
typedef struct {void*inplace;} DSFilter;
typedef struct {DWORD dwFlags;} DSBD;
struct IDirectSoundBufferImpl { DEV *device; WF *pwfx; BM *buffer; DWORD playflags,state,writelead,maxwritelead,buflen,freq; DSVOLUMEPAN volpan; DSBD dsbd; float firgain; DWORD freqAdjustNum,freqAdjustDen,freqAccNum,sec_mixpos; BOOL use_committed; void *committedbuff; DWORD committed_mixpos; int mix_channels; bitsgetfunc get,get_aux; bitsputfunc put,put_aux; int num_filters; DSFilter *filters; };
typedef void (*normfunc)(const void*,void*,unsigned);
static BOOL secondarybuffer_is_audible(IDirectSoundBufferImpl *b){ for(int i=0;i<b->device->pwfx->nChannels;i++) if(b->volpan.dwTotalAmpFactor[i]) return 1; return 0;}
static void DSOUND_CheckEvent(IDirectSoundBufferImpl*d,DWORD a,INT b){}
static int IMediaObjectInPlace_Process(void*a,DWORD b,BYTE*c,int d,int e){ /* a trivial echo with memory */ static float st; float*f=(float*)c; for(DWORD i=0;i<b/4;i++){ st=st*0.99f+f[i]; f[i]=st;} return 0;}
#define DMO_INPLACE_NORMAL 0
