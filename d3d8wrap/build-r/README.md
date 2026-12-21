# d3d8wrap build r (test build)

Source of the proxy `d3d8.dll` inside `d3d8wrap-rprof.zip`, `d3d8wrap-rhold.zip`, `d3d8wrap-rprof2.zip` and
`d3d8wrap-rlog.zip` (test switches `?d3d8wrap=rprof|rhold|rprof2|rlog`).

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho) (see `LICENSE`).
- Build r is build q (`../d3d8wrap.c`) plus two things, both off unless `d3d8wrap.cfg` asks for them:
  - `prof=1|2`: every report interval a `[d3d8wrap] prof ms/frame:` line says where a frame's wall time goes
    (Present, the gap before the next frame's first Direct3D call, rendering with the part spent inside the
    device, and the time from EndScene to Present = the game's own logic plus its frame limiter).
    `prof=2` also splits the device time into merged draw calls, state calls and the wrapper's own batching.
  - `hold=1`: after a merged batch the device stays in "batch mode" until a call needs the real state, which
    removes most of the state calls around each batch.
- With neither option set it behaves exactly like build q (checked with the native test harness: identical
  triangle output on 300 random runs, in the random, game-shaped-runs and TH06-like profiles).
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). `w32.def` is the one of build q plus
  `QueryPerformanceCounter@4` and `QueryPerformanceFrequency@4`. Rebuilt on 2026-12-21 with clang 18.1.3 the
  result is 80,896 bytes, SHA-256 `f7477630d5679be738432de1ebbed00c981dc03742d541c5819e65c67768aeeb`
  (a rebuild differs only in the PE build timestamp).
- The four zips hold the same `d3d8.dll` and the unmodified Wine `d3d8_real.dll` of `d3d8wrap-merge.zip`; only
  `d3d8wrap.cfg` differs: rprof `prof=1`, rhold `prof=1 hold=1`, rprof2 `prof=2 hold=1` (all `mode=merge`),
  rlog `mode=log prof=1` (no merging).
