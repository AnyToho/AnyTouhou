# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
# sh run.sh [layer source] [seeds] [merge source]; CF="-DTOGGLE -DFPS=8" etc. for the variants
M=${3:-../../d3d8wrap/build-t/d3d8wrap.c}
F="--target=i686-linux-gnu -O2 -msse2 -mfpmath=sse -fno-strict-aliasing -ffreestanding -fno-builtin -fno-stack-protector -mstackrealign -w"
fix() { sed 's/_thk/thk/g; s/_flushFromThunk/flushFromThunk/g; s/_g_orig/g_orig/g' "$1"; }
fix ${1:-adaptive.c} > adaptive_native.c && fix $M | sed 's/__declspec(dllimport)//' > merge_native.c &&
clang $F -c merge_native.c -o m0.o && objcopy --redefine-sym Direct3DCreate8_=Merge_Create -G Merge_Create -G AnyBakeOk_ -G AnyDrawBaked_ m0.o merge.o &&
clang $F -nostdlib -static -fuse-ld=lld -DSEEDS=${2:-300} ${CF} test.c merge.o -o test.bin && timeout 900 ./test.bin
