#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
# Mixes random sounds with Wine's original code and with the changed code (and the engine's native helper) and compares every sample.
# Usage: run.sh <Wine 11.0 source with Boxedwine's two dsound patches> <folder with anytouhousound.h> [number of sounds]
# Needs gcc, g++, python3 and objcopy on x86-64 Linux. Result to expect: "sample differences in 0, position differences in 0".
set -e
T=$(cd "$(dirname "$0")" && pwd); W=$1; I=$2; N=${3:-60000}; D=$(mktemp -d); cp "$T"/*.c "$T"/*.cpp "$T"/*.h "$D"; cd "$D"
cp "$W/dlls/dsound/mixer.c" old_mixer.c; cp "$W/dlls/dsound/fir.h" .; mkdir -p dlls/dsound; cp old_mixer.c dlls/dsound/mixer.c; patch -s -p1 < "$T/../0001-dsound-silence-and-native-mixing.patch"
sed -n '/^#ifdef WORDS_BIGENDIAN/,$p' "$W/dlls/dsound/dsound_convert.c" | sed 's/^const normfunc/static const normfunc/;s/^const bitsgetfunc/static const bitsgetfunc/' > conv.inc
python3 - <<'P'
def cut(src, dst, new):
    s = open(src).read(); a = s.index('#define FREQ_ADJUST_SHIFT 32'); r = s[a:s.index('void DSOUND_RecalcVolPan')]
    a = s.index('static inline float get_current_sample'); r += s[a:s.index('/**\n * Mix some frames from the given secondary buffer')]
    if new:  # the call into the engine becomes a normal function call
        a = r.index('#if defined(__i386__)'); b = r.index('#endif', a) + 6
        r = r[:a] + 'static BOOL engine_can_mix(void){return g_engine;}\nstatic DWORD engine_call(DWORD f,const void*a,void*d,DWORD c){g_calls++;return host_call(f,a,d,c);}\n' + r[b:]
    open(dst, 'w').write(r)
cut('old_mixer.c', 'old.inc', False); cut('dlls/dsound/mixer.c', 'new_t.inc', True)
P
F="-O2 -w -ffp-contract=off -fno-pie -DCLR -I$I -I."
gcc $F -DNEW -c side.c -o new.o; gcc $F -c side.c -o old.o
for o in old new; do nm $o.o | awk '($2=="T"||$2=="D"||$2=="R"||$2=="B"){print $3}' | grep -v '^old_\|^new_\|^g_' | sed "s/.*/& ${o}__&/" > r.$o; objcopy --redefine-syms=r.$o $o.o; done
g++ $F -c host.cpp -o host.o; gcc $F -c t.c -o t.o; g++ t.o old.o new.o host.o -lm -no-pie -o t; ./t 0 "$N"; ./t 1 "$N"
