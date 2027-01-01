# d3d8adaptive build b2

Source of the layer `d3d8.dll` inside `d3d8wrap-radapt1.zip` (test switch `?d3d8wrap=radapt1`): build b (`../build-b/`) plus one fix.

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho).
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). Result: 25,600 bytes, SHA-256
  `2fdafde1d8abead61adfe698c6e653c23d1f12fff06f5bdc3a698e44227e6468` as shipped (a rebuild differs only in the PE timestamp).

The fix (both layers): a game may call Direct3DCreate8 and CreateDevice a second time. All IDirect3D8 objects share one vtable, so

1. the CreateDevice slot is patched only once per vtable. Before, each layer saved the other one's hook as "the original" and
   they called each other until the stack was full (seen with Touhou 8 on 2027-01-01);
2. a new device starts from Direct3D's defaults: remembered states, held draws and vertex buffer copies of the old one are dropped.

A game that sets up once gets the same calls as before.

Checks: `sh run.sh adaptive.c 300` prints `OK frames=1200 ...`; `python3 twice.py . ../../d3d8wrap/build-r2 40` runs both layers on a
mock device and must print `'same': 80` (`twice.py ../build-b ../../d3d8wrap/build-r 40` prints 80 stack overflows).
