# d3d8wrap build t (test build)

Source of the merge DLL `d3d8_merge.dll` inside `d3d8wrap-rfuse.zip` (test switch `?d3d8wrap=rfuse`).

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho) (see `LICENSE` in the site root).
- Build t is build r (`../build-r/`) plus:
  - two exports for the layer in `d3d8adaptive/build-d/`: `AnyBakeOk` (may this kind of draw be handed over with its
    matrices already applied?) and `AnyDrawBaked` (one such draw). The conditions are the ones build r uses itself.
  - with `hold=1`, a batch whose texture factor can be moved into the vertices gets the factor written while it is
    filled. Build r filled the batch first and copied all of it again with the factor when it was drawn.
- Tested together with the layer: see `d3d8adaptive/build-d/README.md`.
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). Result: 85,504 bytes, SHA-256
  `d8590220759a59ed5bc44305bbab98603780fd6402c7041c0a98cb0ea9e486a8` as shipped (a rebuild differs only in the PE timestamp).
