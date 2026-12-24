# d3d8adaptive build d (test build)

Source of the layer `d3d8.dll` inside `d3d8wrap-rfuse.zip` (test switch `?d3d8wrap=rfuse`).

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho).
- What changed against build b (`../build-b/`, the layer of the default `radapt0`):
  - A 3D sprite's vertices are multiplied by WORLD and the texture matrix once, here. The result gives the screen box
    for the overlap test and goes to the merge DLL finished (`AnyDrawBaked`, `d3d8wrap/build-t/`). Before, both DLLs did
    that work for every sprite. Draws that cannot take this way go through the normal calls as before; so does everything
    when the merge DLL lacks the two exports.
  - Less work per held draw: the settings class is remembered while no setting changes, the overlap grid clears only the
    rows a group uses, and matrices are stored only for draws that need them.
  - While switched off the layer only forwards calls and tracks nothing; it reads view, projection and viewport back
    from the device when it wakes. The first look after waking is 45 frames instead of 150.
  - The report has a second line: draws per frame that took the direct way, and the game speed (fps / 60).
- The rule for reordering is unchanged, so is the picture. Checks:
  - `sh run.sh adaptive.c 300`: random games are drawn once directly and once through this layer and the real merge DLL
    source onto a mock rasterizer; every frame must be equal. `python3 -I mut.py`: 35 deliberate mistakes, all caught.
  - `CF="-DTOGGLE -DFPS=20 -DSTATIC_VIEW=7 -DPROBE=3 -DFIRSTPROBE=2 -DSLEEP=3 -DWATCH=2 -DMINSAVE=40" sh run.sh adaptive.c 100`
    does the same with the layer switching itself on and off.
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). Result: 30,208 bytes, SHA-256
  `889ee4928d772caf6469dc9e04bf417018b345f4f96e9680e69155638f03c418` as shipped (a rebuild differs only in the PE timestamp).
