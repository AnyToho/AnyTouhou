# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
# Run from anywhere: it builds in this folder (needs clang, llvm-dlltool, lld-link; w32.def is next to it).
cd "$(dirname "$0")" || exit 1
llvm-dlltool -m i386 -k -d w32.def -l w32.lib && clang --target=i686-pc-windows-msvc -O2 -msse2 -fno-strict-aliasing -ffreestanding -fno-builtin -fno-stack-protector -fno-asynchronous-unwind-tables -mstack-probe-size=1000000 -Wall -c adaptive.c -o adaptive.obj && lld-link /dll /entry:DllMain /nodefaultlib /export:Direct3DCreate8=_Direct3DCreate8_@4 /export:D3D8GetSWInfo=d3d8_real.D3D8GetSWInfo /export:DebugSetMute=d3d8_real.DebugSetMute /export:ValidatePixelShader=d3d8_real.ValidatePixelShader /export:ValidateVertexShader=d3d8_real.ValidateVertexShader /out:adaptive.dll adaptive.obj w32.lib && ls -l adaptive.dll
