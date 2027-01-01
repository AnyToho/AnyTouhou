# d3d8wrap (build q)

Source of the proxy `d3d8.dll` inside `d3d8wrap-merge.zip` (and the `d3d8_merge.dll` inside
`d3d8wrap-adaptive.zip` / `d3d8wrap-breaks.zip`).

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho) (see `LICENSE`).
- It is loaded as `C:\webgl\d3d8.dll` and loads Wine's own Direct3D 8 library as
  `C:\webgl\d3d8_real.dll`. That second file is the unmodified `d3d8.dll` of the Wine 11.0
  image from Boxedwine (250,089 bytes, SHA-256 `fabc2ab601e4f14c90202c0c1059f114cae3b0026db098f3341d7de44fec5b9c`).
  Wine is LGPL-2.1-or-later; see `THIRD_PARTY_NOTICES.md`.
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`).
- Check: with clang 18.1.3 the result is byte-for-byte identical to the shipped
  `d3d8.dll` (SHA-256 `b479923b803d74ed9241c13b1a1d9f71a517245c6b2d14e016f43b200769512c`,
  61,952 bytes) except for 3 bytes of the PE build timestamp.
- Removed on 2026-12-17: the older test zips `d3d8wrap-log`, `-drop`, `-skip2`, `-skip3`,
  `-merge0` and `-merge2d`, because the merge build replaces them (`d3d8wrap.cfg` selects the same
  modes). All six held the same build (55,808 bytes, SHA-256 `214b45cffc84...`). Its source is
  `older/d3d8wrap-build-p.c` in this folder: built with `-O2 -mno-sse` (the flags of `build.sh`
  without `-msse2 -mfpmath=sse`) and linked as `d3d8wrap.dll`, it reproduces that DLL byte for byte except
  3 bytes of the PE timestamp. The remaining zips are `d3d8wrap-merge` (build q, rebuilt from this source), and the
  add-on test zips `d3d8wrap-adaptive` and `d3d8wrap-breaks` (see SOURCE.md). The page's
  `?d3d8wrap=` switch accepted only `merge` (default), `adaptive` and `off` until build 20261217a.
- Restored on 2026-12-17 (build 20261217a): `d3d8wrap-drop.zip`, for the test switch `?d3d8wrap=drop`. It is
  `d3d8wrap-merge.zip` with one changed line in `d3d8wrap.cfg` (`mode=drop`); the `d3d8.dll` (build q) and
  `d3d8_real.dll` inside are the same files, so nothing new has to be built. The switch now takes `merge`, `adaptive`,
  `drop` and `off`, and the log says when a value is not known.
- Added on 2026-12-17 (build 20261217c): `d3d8wrap-skip4.zip` for `?d3d8wrap=skip4`, again `d3d8wrap-merge.zip` with only
  `d3d8wrap.cfg` changed (`mode=skip`, `n=4`: every 4th frame is drawn).
- Added on 2026-12-21 (build 20261221a): build r (`build-r/`), the test zips `d3d8wrap-rprof.zip`, `d3d8wrap-rhold.zip`, `d3d8wrap-rprof2.zip` and `d3d8wrap-rlog.zip` for `?d3d8wrap=rprof|rhold|rprof2|rlog` (timing report and the optional `hold=1`; see `build-r/README.md`). The default `merge` stays build q.
- Added on 2026-12-21 (build 20261221b): `d3d8wrap-rstats.zip` for `?d3d8wrap=rstats`: the build r `d3d8.dll` and `d3d8_real.dll` of `d3d8wrap-rhold.zip` unchanged, only `d3d8wrap.cfg` differs (`hold=1`, `stats=1`) so the report also lists which state changes end a merged batch.
- Added on 2026-12-22 (build 20261222a): `d3d8wrap-rsplit.zip` for `?d3d8wrap=rsplit`: build s (`build-s/`, build r plus the test-only `maxbatch=N` key that forces a flush every N merged draws) with the same `d3d8_real.dll`; `d3d8wrap.cfg` has `hold=1`, `prof=1`, `maxbatch=4`. It exists only to measure what one flush costs.
- Added on 2026-12-22 (build 20261222b): `d3d8wrap-radapt.zip` for `?d3d8wrap=radapt`: the adaptive reordering layer (`../d3d8adaptive/build-b/`, the older layer plus a one-line fix so 2D sprites no longer send world/texture matrices that ended merged batches) as `d3d8.dll`, the build r merge DLL as `d3d8_merge.dll`, and the same `d3d8_real.dll`; `d3d8wrap.cfg` has `hold=1`, `prof=1`, `stats=1`.
- Added on 2026-12-24 (build 20261224a): `d3d8wrap-radapt0.zip` for `?d3d8wrap=radapt0`: the three DLLs of `d3d8wrap-radapt.zip` unchanged; only `d3d8wrap.cfg` differs (`hold=1`; `prof` and `stats` left off), so a run has no stopwatch or statistics cost (the stopwatch measured about 20 us per call on the iPad, 31-48 calls per frame).
- Since 2026-12-24 (build 20261224b) `radapt0` is the default wrapper; `merge` (build q) stays available as `?d3d8wrap=merge`, and `?breaks=1` still uses the merge-based test zip. Reason: on the iPad (A12, TH06 stage 3, same day) heavy scenes ran at 55 fps against 47 with `merge`. No file changed, only the page's default.
- Added on 2026-12-24 (build 20261224c): `d3d8wrap-rfuse.zip` for `?d3d8wrap=rfuse`: the adaptive layer build d (`../d3d8adaptive/build-d/`) with the merge DLL build t (`build-t/`), which work each 3D sprite out once instead of twice; same `d3d8_real.dll` and `d3d8wrap.cfg` as `radapt0`. Test switch only; the default stays `radapt0`.
- Added on 2027-01-02 (build 20270102a): `d3d8wrap-radapt1.zip` for `?d3d8wrap=radapt1`: `radapt0` for games that set Direct3D up twice (Touhou 8): adaptive layer build b2 (`../d3d8adaptive/build-b2/`) and merge DLL build r2 (`build-r2/`), same `d3d8_real.dll` and `d3d8wrap.cfg`. Test switch only; the default stays `radapt0`.
