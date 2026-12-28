// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
/* compiled twice: SIDE=old/new */
#include "shim.h"
#include "fir.h"
#ifdef CLR
#define malloc(n) calloc(1,n)
static void*rz(void*p,size_t n){free(p);return calloc(1,n);}
#define realloc rz
#endif
#include "conv.inc"
#ifdef NEW
int g_engine; int g_calls;
extern DWORD host_call(DWORD f,const void*a,void*d,DWORD c);
#include "new_t.inc"
#else
#include "old.inc"
#endif
#define CAT(a,b) a##b
#define X(a,b) CAT(a,b)
#ifdef NEW
#define P(n) new_##n
#else
#define P(n) old_##n
#endif
void P(setget)(IDirectSoundBufferImpl*d,int ieee){ int ic=d->pwfx->nChannels, oc=d->device->pwfx->nChannels;
  d->get_aux=ieee?getbpp[4]:getbpp[d->pwfx->wBitsPerSample/8-1]; d->put_aux=putieee32; d->get=d->get_aux; d->put=d->put_aux; d->mix_channels=ic;
  if(ic==oc); else if(ic==1){d->mix_channels=1; if(oc==2)d->put=put_mono2stereo;} else if(oc==1){d->mix_channels=1;d->get=get_mono;}
  else if(ic==6&&oc==2){d->mix_channels=6;d->put=put_surround512stereo;d->put_aux=putieee32_sum;} else if(ic==4&&oc==2){d->mix_channels=4;d->put=put_quad2stereo;d->put_aux=putieee32_sum;} }
DWORD P(mix)(IDirectSoundBufferImpl*d,float*m,DWORD n){return DSOUND_MixInBuffer(d,m,n);}
void P(norm)(float*a,SHORT*b,unsigned n){norm16(a,b,n);}
