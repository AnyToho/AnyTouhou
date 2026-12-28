# AnyTouhou changes to Boxedwine

Everything here is GPL-2.0-or-later, like Boxedwine itself. Base: https://github.com/danoon2/Boxedwine
at commit `0fa70a84992fb5bf638f05eaf889e0b465282d90`.

| Change | Date | Where it is applied | Files it touches |
|---|---|---|---|
| `0001-st-free-jit-on-process-exit.patch`: single-thread WebAssembly JIT builds free a process's compiled blocks when the process exits | 2026-12-16 | to the C++ source (`source/kernel/kmemory.cpp`) before building; the build workflow is in AnyToho/AnyTouhou_Engine, branch `variants` | `boxedwine-jit.wasm`, `boxedwine-jit-legacy.wasm`, `boxedwine-jit-legacy-notail.wasm` |
| `share_groups.py`: compiled cache groups are shared between emulated processes | 2026-12-16 | to the built `boxedwine-jit*.js` glue files (`python3 share_groups.py boxedwine-jit.js ...`) | `boxedwine-jit.js`, `boxedwine-jit-legacy.js`, `boxedwine-jit-legacy-notail.js`, `boxedwine-jit-legacy-notail-o3.js`, `boxedwine-jit-legacy-notail-prof.js`, `boxedwine-jit-lean.js`, `boxedwine-jit-legacy-notail-track.js`, `boxedwine-jit-legacy-notail-snd.js`, `boxedwine-jit-snd.js` (each carries the marker `/*anytouhouShareGroups*/`) |
| `0002-wasm-jit-compact-cold-paths.patch`: smaller JIT code. Slow memory paths and exits, more than half of all generated code, become calls to shared helpers; locals a block does not use are not declared | 2026-12-25 | to the C++ source after 0001; build and test workflow: `lean-engine-build.yml` (branch `lean-engine` of AnyToho/AnyTouhou_Engine) | `boxedwine-jit-legacy-notail-lean.wasm`, `.js`; since 2026-12-27 also `boxedwine-jit-lean.wasm`, `.js` |
| `0003-anytouhou-tracker.patch`: measuring points for the full tracker (time of every engine part, system call and graphics call, counts and random timings of emulated code). New files `include/anytouhoutrack.h` and `source/util/anytouhoutrack.cpp`; everything is inside `#ifdef ANYTOUHOU_TRACK`, so other builds do not change | 2026-12-28 | to the C++ source after 0002; build and test workflow: `track-engine-build.yml` | `boxedwine-jit-legacy-notail-track.wasm`, `.js` |
| `0004-anytouhou-sound.patch`: Wine's `dsound.dll` (our version, `dsound-fix/`) can have the engine mix its sounds in native code, with the same arithmetic as Wine's; it asks with `cpuid` first. The sound device also accepts 44,100 Hz. New file `include/anytouhousound.h` | 2026-12-28 | to the C++ source after 0002; build and test workflow: `sound-engine-build.yml` | `boxedwine-jit-legacy-notail-snd.*`, `boxedwine-jit-snd.*` |
| `0005-anytouhou-midi.patch`: MIDI messages of the game go to `Module.anytouhouMidi` in the page (`anytouhou-midi.js`), if it exists | 2026-12-28 | to the C++ source after 0004 | the same two |
| `share_instances.py`: one instance per cached group for all emulated processes, and no needless copies of code bytes | 2026-12-25 | to the built `.js`, after `share_groups.py` | `boxedwine-jit-legacy-notail-lean.js`, `boxedwine-jit-lean.js`, `boxedwine-jit-legacy-notail-track.js`, `boxedwine-jit-legacy-notail-snd.js`, `boxedwine-jit-snd.js` (marker `/*anytouhouShareInstances*/`) |
| `compact_jit_cache.mjs`: rewrites the recorded blocks of `wasm-jit-modules-jitLegacyNoTail.zip` into the form patch 0002 generates | 2026-12-25 | before Boxedwine's `boxedwine-wasm-jit-cache-pipeline.mjs --no-direct-calls` | `wasm-jit-grouped-jitLegacyNoTailLean.zip` |

Checks for the lean engine (2026-12-25):
- Boxedwine's own JIT tests (`make testJit`): 0 failed. With `-DBOXEDWINE_WASM_JIT_FORCE_PERSISTENCE` one test fails
  (`Movsd 2a5`), the same one as without our patches.
- `boxedwine-jit-lean` (2026-12-27): `make testJit` with the same flags: 951 OK, 0 failed. Our picture test gives the same
  44 result lines on `boxedwine-jit`, `boxedwine-jit-lean` and `boxedwine-jit-legacy-notail-lean`. The same run rebuilt
  `boxedwine-jit-legacy-notail-lean.wasm` byte for byte.
- `boxedwine-jit-legacy-notail-track` (2026-12-28): `make testJit` with `-DANYTOUHOU_TRACK` and the same flags: 951 OK, 0 failed.
- `boxedwine-jit-legacy-notail-snd` (2026-12-28): `make testJit` with the same flags: 951 OK, 0 failed. Both sound engines return
  the same samples for a test call as the native build of `anytouhousound.h`, which `dsound-fix/test/` compares with Wine's mixer.
- `test_compact_jit_cache.mjs` runs all 18,720 cached blocks in the old and the new form from the same random states:
  224,640 runs, no difference in memory accesses, helper calls or CPU state.

`boxedwine-shell.js` is byte-for-byte the file from the upstream commit above.
