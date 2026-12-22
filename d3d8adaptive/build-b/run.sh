# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
sed 's/_thk/thk/g; s/_flushFromThunk/flushFromThunk/g; s/_g_orig/g_orig/g' ${1:-adaptive.c} > adaptive_native.c && clang --target=i686-linux-gnu -O2 -msse2 -mfpmath=sse -ffreestanding -fno-builtin -fno-stack-protector -mstackrealign -nostdlib -static -fuse-ld=lld -DSEEDS=${2:-300} test.c -o test.bin && timeout 900 ./test.bin
