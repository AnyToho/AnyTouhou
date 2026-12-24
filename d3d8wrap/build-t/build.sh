#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
# Builds d3d8.dll (the AnyTouhou wrapper, build t) from d3d8wrap.c (build t: r plus the direct lane for the adaptive layer) with LLVM: clang, llvm-dlltool, lld-link.
# The wrapper is loaded as C:\webgl\d3d8.dll and loads Wine's own d3d8.dll as C:\webgl\d3d8_real.dll.
set -e
llvm-dlltool -m i386 -k -d w32.def -l w32.lib
clang --target=i686-pc-windows-msvc -O2 -msse2 -mfpmath=sse -fno-strict-aliasing -ffreestanding -fno-builtin -fno-stack-protector -fno-asynchronous-unwind-tables -mstack-probe-size=1000000 -Wall -c d3d8wrap.c -o d3d8wrap.obj
lld-link /dll /entry:DllMain /nodefaultlib /export:Direct3DCreate8=_Direct3DCreate8_@4 /export:AnyBakeOk=_AnyBakeOk_@8 /export:AnyDrawBaked=_AnyDrawBaked_@24 /export:D3D8GetSWInfo=d3d8_real.D3D8GetSWInfo /export:DebugSetMute=d3d8_real.DebugSetMute /export:ValidatePixelShader=d3d8_real.ValidatePixelShader /export:ValidateVertexShader=d3d8_real.ValidateVertexShader /out:d3d8wrap-sse.dll d3d8wrap.obj w32.lib
cp d3d8wrap-sse.dll d3d8.dll; ls -l d3d8.dll
