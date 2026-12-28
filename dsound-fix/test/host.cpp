// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
#include "anytouhousound.h"
struct Mem{ void read(void*d,uint32_t a,uint32_t n){memcpy(d,(void*)(uintptr_t)a,n);} void write(uint32_t a,const void*s,uint32_t n){memcpy((void*)(uintptr_t)a,s,n);} };
static AnyTouhouSound::Mixer mx; static Mem mem;
extern "C" uint32_t host_call(uint32_t f,const void*a,void*d,uint32_t c){
 if(f==AnyTouhouSound::CALL_MIX) return mx.run(mem,*(const AnyTouhouSound::MixArgs*)a,1);
 return mx.norm16(mem,(uint32_t)(uintptr_t)a,(uint32_t)(uintptr_t)d,c);}
