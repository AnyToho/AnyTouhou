# d3d8wrap build r2

Source of `d3d8_merge.dll` inside `d3d8wrap-radapt1.zip` (test switch `?d3d8wrap=radapt1`): build r (`../build-r/`) plus one fix.

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho) (see `LICENSE`).
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). Result: 81,408 bytes, SHA-256
  `90aef15a9f5fe37f327651347973505d01232aff9a10dabd1f54f3c7015fead5` as shipped (a rebuild differs only in the PE timestamp).

The fix (both layers): a game may call Direct3DCreate8 and CreateDevice a second time. All IDirect3D8 objects share one vtable, so

1. the CreateDevice slot is patched only once per vtable. Before, each layer saved the other one's hook as "the original" and
   they called each other until the stack was full (seen with Touhou 8 on 2027-01-01);
2. a new device starts from Direct3D's defaults: remembered states, held draws and vertex buffer copies of the old one are dropped.

A game that sets up once gets the same calls as before.

Check: see `../../d3d8adaptive/build-b2/README.md`.
