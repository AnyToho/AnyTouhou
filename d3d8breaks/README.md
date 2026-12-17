# d3d8breaks

SPDX-License-Identifier: GPL-2.0-or-later. Copyright (c) 2026 ToFo (GitHub: AnyToho).

A test library that sits on top of the `d3d8wrap` merge DLL and records what stops it from bundling
draw calls (see the header of `breaks.c`). It is shipped as `C:\webgl\d3d8.dll` inside
`d3d8wrap-breaks.zip`, together with the merge DLL (`d3d8_merge.dll`, built from `../d3d8wrap/`) and
Wine's unmodified `d3d8_real.dll`. The page loads it with `?breaks=1`.

- Build: `sh build.sh` (clang, llvm-dlltool, lld-link). Build flags: `-O2 -mno-sse`, freestanding,
  linked under the name `breaks.dll`.
- Check (2026-12-17, clang 18.1.3): the result is 10,240 bytes and identical to the shipped
  `d3d8.dll` in `d3d8wrap-breaks.zip` except 3 bytes of the PE
  build timestamp. The source in this folder is therefore the source of the shipped binary.
