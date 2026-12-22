# d3d8adaptive build b (test build)

Source of the layer `d3d8.dll` inside `d3d8wrap-radapt.zip` (test switch `?d3d8wrap=radapt`).

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho).
- Build b is the layer in `../` plus one added line in `hold()` of `adaptive.c`:
  `if ((fvf & 0xE) == 4) q->wKnown = q->tKnown = 0;`
  Pre-transformed vertices (FVF position XYZRHW) ignore the world and texture matrices, so the layer no longer
  sends the recorded WORLD/TEXTURE0 matrices with those draws. Before, each such send made the merge DLL end its
  pending batch (about 20 extra flushes per frame in a test scene with 2D sprites between groups of 3D draws).
- `test.c` has the matching one-condition change (the mock rasterizer ignores `texm` for XYZRHW vertices).
  Checks: `sh run.sh adaptive.c 300` prints `OK frames=1200 ...`, and `python3 -I mut.py` reports all 14 mutations as caught.
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). Result: 25,088 bytes, SHA-256
  `a2fd3ceecb034b0ec69bc131d130c76326abd345119539bc0c29dca4741ca815` as shipped (a rebuild differs only in the PE timestamp).
- `d3d8wrap-radapt.zip` holds this `d3d8.dll` (as `C:\webgl\d3d8.dll`), the build r merge DLL (`d3d8wrap/build-r/`,
  identical to the `d3d8.dll` of `d3d8wrap-rhold.zip`) as `d3d8_merge.dll`, the unmodified Wine `d3d8_real.dll`, and
  `d3d8wrap.cfg` = `mode=merge n=2 report=5000 prof=1 hold=1 stats=1`.
