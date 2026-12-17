#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
# Builds breaks.dll, which is shipped as C:\webgl\d3d8.dll inside d3d8wrap-breaks.zip.
# Needs clang, llvm-dlltool and lld-link (LLVM 18.1.3 was used). Run from anywhere.
# Note: the output file name (breaks.dll) is stored inside the DLL, so keep it.
cd "$(dirname "$0")" || exit 1
set -e
llvm-dlltool -m i386 -k -d w32.def -l w32.lib
clang --target=i686-pc-windows-msvc -O2 -mno-sse -ffreestanding -fno-builtin -fno-stack-protector -fno-asynchronous-unwind-tables -mstack-probe-size=1000000 -Wall -c breaks.c -o breaks.obj
lld-link /dll /entry:DllMain /nodefaultlib /export:Direct3DCreate8=_Direct3DCreate8_@4 /export:D3D8GetSWInfo=d3d8_real.D3D8GetSWInfo /export:DebugSetMute=d3d8_real.DebugSetMute /export:ValidatePixelShader=d3d8_real.ValidatePixelShader /export:ValidateVertexShader=d3d8_real.ValidateVertexShader /out:breaks.dll breaks.obj w32.lib
ls -l breaks.dll
