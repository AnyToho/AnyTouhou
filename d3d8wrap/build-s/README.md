# d3d8wrap build s (test build)

Source of the proxy `d3d8.dll` inside `d3d8wrap-rsplit.zip` (test switch `?d3d8wrap=rsplit`).

- License: GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho).
- Build s is build r (`../build-r/`) plus one test-only config key, `maxbatch=N`: a merged batch is flushed after
  N draws, so the same scene gets extra flushes. It is there to measure what one flush costs on a device
  (device time against the `full=` flushes per frame in the report, with the scene held fixed).
  Without the key (or `maxbatch=0`) the limit is the old `MAXPEND` (4096) and it behaves exactly like build r.
  The report's config line now ends with `maxbatch=`.
- The only changes to build r: the `pendCap` variable, its parsing in `readConfig`, `pendN >= pendCap` at the two
  `F_FULL` sites, and the extra field in the config line.
- Build: `sh build.sh` (needs `clang`, `llvm-dlltool`, `lld-link`). Result: 81,920 bytes,
  SHA-256 `6814bea3edecb3f42c9e75a307fbb1aef4586c00cc27f7efb344da3d3f035814` (a rebuild differs only in the PE timestamp).
- `d3d8wrap-rsplit.zip` holds this `d3d8.dll`, the unmodified Wine `d3d8_real.dll` of `d3d8wrap-merge.zip`, and
  `d3d8wrap.cfg` = `mode=merge n=2 report=5000 prof=1 hold=1 maxbatch=4`.
