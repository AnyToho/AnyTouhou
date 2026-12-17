# AnyTouhou changes to Boxedwine

Everything here is GPL-2.0-or-later, like Boxedwine itself. Base: https://github.com/danoon2/Boxedwine
at commit `0fa70a84992fb5bf638f05eaf889e0b465282d90`.

| Change | Date | Where it is applied | Files it touches |
|---|---|---|---|
| `0001-st-free-jit-on-process-exit.patch`: single-thread WebAssembly JIT builds free a process's compiled blocks when the process exits | 2026-12-16 | to the C++ source (`source/kernel/kmemory.cpp`) before building; the build workflow is in AnyToho/AnyTouhou_Engine, branch `variants` | `boxedwine-jit.wasm`, `boxedwine-jit-legacy.wasm`, `boxedwine-jit-legacy-notail.wasm` |
| `share_groups.py`: compiled cache groups are shared between emulated processes | 2026-12-16 | to the built `boxedwine-jit*.js` glue files (`python3 share_groups.py boxedwine-jit.js ...`) | `boxedwine-jit.js`, `boxedwine-jit-legacy.js`, `boxedwine-jit-legacy-notail.js`, `boxedwine-jit-legacy-notail-o3.js`, `boxedwine-jit-legacy-notail-prof.js` (each carries the marker `/*anytouhouShareGroups*/`) |

`boxedwine-shell.js` is byte-for-byte the file from the upstream commit above.
