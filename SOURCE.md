# Source code for the engine builds

AnyTouhou has three layers, each with its own license:

1. **AnyTouhou's own code** (the page, installer, archive reader, thcrap code, `d3d8wrap`, `d3d8adaptive`,
   `d3d8breaks`, `engine-patches/`): GPL-2.0-or-later, Copyright (c) 2026 ToFo (GitHub: AnyToho). Source is this repository.
2. **Upstream software that AnyTouhou runs on**: Boxedwine (GPL-2.0-or-later), Wine 11.0 with Boxedwine's
   patches (LGPL-2.1-or-later), the Tiny Core Linux 15 userland and its libraries (GPL, LGPL, MIT, BSD and
   others) and the Noto Sans font (SIL OFL 1.1). Each stays under its own license; where AnyToho
   changed one (the Boxedwine patches in `engine-patches/`) the change is listed there. Source: below.
3. **Third-party content**: translation data (the Touhou Patch Center's names of spell cards, stages and music are
   CC BY-SA 4.0 by its site notice; the license of the dialogue and ending scripts is not confirmed; no license
   found for the nmlgc patch data) and the games themselves (ZUN / Team Shanghai Alice, never included).
   See `THIRD_PARTY_NOTICES.md`.

The `boxedwine*.js` and `boxedwine*.wasm` files in this repository are builds of Boxedwine
(GPL-2.0-or-later, https://github.com/danoon2/Boxedwine). This page says where the corresponding
source is, as the GPL requires.

- **Upstream source:** https://github.com/danoon2/Boxedwine at commit
  `0fa70a84992fb5bf638f05eaf889e0b465282d90`, built with Emscripten 5.0.7.
- **Build recipes:** https://github.com/AnyToho/AnyTouhou_Engine. Branch `main` has the plain build
  workflows. Branch `variants` has the workflow that applies patch 0001 and builds the three
  patched engines (outputs on branch `variants-out`); branch `lean-engine` builds the two lean engines (patches 0001
  and 0002) and branch `track-engine` the tracker engine (patches 0001 to 0003), branch `sound-engine` the two
  sound engines (patches 0001, 0002, 0004 and 0005) and branch `dsound-build` Wine's changed `dsound.dll.so`. The earlier unpatched builds came from the
  same workflow files, run in the repository Eywkzuum/AnyTouhou-Engine.
- **Our changes to Boxedwine:** `engine-patches/` in this repository. It lists each change, its
  date and the files it affects: five C++ patches applied before building, two scripts applied to
  the built `.js` glue files, and one script that rewrites the stored translated code.
- **`boxedwine-shell.js`** is unchanged from the upstream commit.

| Engine file here | Built from |
|---|---|
| `boxedwine.js/.wasm` | upstream commit, target `multiThreadedJit`, no changes |
| `boxedwine-multiThreaded.*`, `boxedwine-release.*`, `boxedwine-release-legacy.*` | upstream commit, no source changes (build flags only) |
| `boxedwine-jit.*`, `boxedwine-jit-legacy.*`, `boxedwine-jit-legacy-notail.*` | upstream commit + `engine-patches/0001-...patch`; the `.js` files also have `share_groups.py` applied |
| `boxedwine-jit-legacy-notail-lean.*` | upstream commit + `engine-patches/0001-...patch` and `0002-...patch`, built by `engine-patches/lean-engine-build.yml`; the `.js` also has `share_groups.py` and `share_instances.py` applied. Used only with `?lean=1`, added 2026-12-25 |
| `boxedwine-jit-lean.*` | the same source, patches and scripts as `boxedwine-jit-legacy-notail-lean.*`, built with tail calls and the newer exception format (job `engine-jit` in `engine-patches/lean-engine-build.yml`). Used with `?lean=1` on Android and computers, added 2026-12-27 |
| `boxedwine-jit-legacy-notail-track.*` | the same source, patches and scripts as `boxedwine-jit-legacy-notail-lean.*`, plus `engine-patches/0003-anytouhou-tracker.patch`, compiled with `-DANYTOUHOU_TRACK` by `engine-patches/track-engine-build.yml` (branch `track-engine` of AnyToho/AnyTouhou_Engine). Measuring points for the full tracker; used only with `?track=1` or `?track=times`, added 2026-12-28 |
| `boxedwine-jit-legacy-notail-snd.*`, `boxedwine-jit-snd.*` | the same source, patches and scripts as the two lean engines above, plus `engine-patches/0004-anytouhou-sound.patch` (native sound mixing, 44,100 Hz) and `0005-anytouhou-midi.patch` (MIDI messages go to the page), built by `engine-patches/sound-engine-build.yml` (branch `sound-engine` of AnyToho/AnyTouhou_Engine). Used only with `?sound=new`, added 2026-12-28 |
| `wasm-jit-grouped-jitLegacyNoTailLean.zip` | the blocks of `wasm-jit-modules-jitLegacyNoTail.zip`, rewritten by `engine-patches/compact_jit_cache.mjs` and grouped by Boxedwine's own cache pipeline; checked with `engine-patches/test_compact_jit_cache.mjs`. Used only with `?lean=1`, added 2026-12-25 |
| `boxedwine-jit-legacy-notail-o3.*`, `-prof.*` | test builds of the single-thread JIT with other build flags (no C++ patch); the `.js` files have `share_groups.py` applied |

| `wasm-jit-modules-jitLegacyNoTail.zip` | stored translated code: 18,720 small WebAssembly pieces that the engine itself made while running Wine and Tiny Core code from the base image, recorded in December 2026. The game program's own code was left out when recording (no piece has an address below `0x10000000`; the game's program sits at `0x00400000`) |
| `wasm-jit-grouped-jitLegacyNoTail.zip` | the same 18,720 pieces, grouped by Boxedwine's `boxedwine-wasm-jit-cache-pipeline.mjs --no-direct-calls` |
| `wasm-jit-grouped-big-jitLegacyNoTail.zip` | those pieces plus 10,855 more recorded with our own test program and `d3d8wrap`, grouped the same way. Used only with `?jitbig=1` |

The stored translated code is a machine translation of the programs it was recorded from, so it stays under their
licenses (mainly Wine, LGPL-2.1-or-later, and Boxedwine for the parts its translator adds, GPL-2.0-or-later). Their
source is described below and above.

- **`reg-sound.zip`** holds three small text files: the nearly empty registry that Wine writes by itself in the base
  image, plus the entry for Wine's sound device class. It is configuration, not a program.
- **`dsound-fix.zip`** holds one file, Wine's sound library `dsound.dll.so` with our changes (LGPL-2.1-or-later). Source: Wine
  11.0 at commit `db11d0fe6a169c457e23d007e20404643d067aa8` (https://github.com/wine-mirror/wine), Boxedwine's patches
  `wine11_dsound_sse_resampler.patch` and `wine11_dsound_primary_owner.patch` (in `source-mirror/`), and our
  `dsound-fix/0001-dsound-silence-and-native-mixing.patch`. `dsound-fix/dsound-build.yml` has every build step. Built without
  our patch, the same steps give the image's own `dsound.dll.so` except for the builder's folder name in three texts.
  `dsound-fix/test/` compares the changed mixer with the original one. Added 2026-12-28; the default since 2026-12-29.
- **`anytouhou-midi.wasm`** is built by `midi/build.sh` from `midi/anytouhou-midi.c` (ours) and `midi/tsf.h` (TinySoundFont,
  unchanged). **`TimGM6mb.sf2`** is the unchanged instrument file of the Debian/Ubuntu package `timgm6mb-soundfont`; a SoundFont
  is its own editable form, so there is no other source. Added 2026-12-28; the default since 2026-12-29.
- **`d3d8wrap/`** is the source of the proxy Direct3D 8 library (see its README).
  **`d3d8adaptive/`** (with `build-b/` and `build-d/`) and **`d3d8breaks/`** hold the source of the add-on libraries, with build scripts.
- **Everything else** (the page, installer, archive reader, thcrap code) is plain source and needs no build.

## The Wine and Tiny Core base image

The page downloads `TinyCore15Wine11.0-web-ja.zip` (hosted at
https://huggingface.co/datasets/AnyToho/boxedwine-base). It is Boxedwine's published Wine 11.0 web image
(Tiny Core Linux 15 userland plus Wine 11.0, filesystem revision 48) with one addition by AnyToho: a
Japanese font and 24 Japanese locale files. Nothing else in it was changed. `IMAGE_COMPONENTS.md` lists
its main components with the versions found in the image, their licenses and where their source is.

**Written offer.** For every program or library in that image that is licensed under the GPL or LGPL,
AnyToho will give you, on request (open an issue on this repository), the complete corresponding source
code for the exact version in the image, or the link to where the unmodified upstream source of that
version is published. This offer is valid for three years from the date a file was last distributed.
This covers Wine as built for the image, which means Wine 11.0 **plus Boxedwine's own patches to
it**, not only an upstream Wine checkout.

- Boxedwine commit that released the image's filesystem revision 48:
  **`0fa70a84992fb5bf638f05eaf889e0b465282d90`** ("Release Wine 11 filesystems v48 with packed RGB565
  transfers", 2026-11-24), https://github.com/danoon2/Boxedwine/tree/0fa70a84992fb5bf638f05eaf889e0b465282d90 .
  Its `tools/buildWine/webgl_filesystems.json` has the manifest id
  `wine11-webgl-filesystems-v48-rgb565-transfers-20261124` and names the Wine commit
  `db11d0fe6a169c457e23d007e20404643d067aa8`.
- How this was checked (2026-12-17): the SHA-256 of all 15 files that the manifest lists with a hash (the eight
  WebGL DLLs under `home/username/.wine/drive_c/webgl/`, `lib/libGL.so.1`, `lib/libGLESv2.so.2`,
  `lib/libEGL.so.1`, `etc/ld.so.cache`, `libXxf86vm.so.1`, and the GStreamer `libgstwavparse.so` and
  `libgstavi.so`) equals the value in that manifest. `provenance/base-image.sha256` lists the SHA-256 of every
  file in the image (4,264 files), so anyone can compare the rest against Boxedwine's published image.
- Boxedwine's patches to Wine are `tools/buildWine/patches/` (67 files at that commit). The build recipes are
  `tools/buildWine/build_wine.py` and `build_media_base.py`; the OpenGL stub libraries come from
  `tools/fs_passthrough/`. These folders at that commit are also kept in this repository, so they do not
  depend on GitHub keeping the history: `source-mirror/boxedwine-0fa70a84-build-sources.tar.xz`
  (see `source-mirror/README.md`; Boxedwine is GPL-2.0, its `license.txt` is included).
- Upstream Wine 11.0 itself, BusyBox, glibc and the other Tiny Core sources are **not** mirrored here; they are
  covered by the written offer above.

The written offer in this file has not been reviewed by a lawyer. A link to upstream is not always enough on
its own for a modified component, so the safest form is to ship or host the exact source next to the binaries.
Upstream locations: Tiny Core 15 sources (BusyBox, kernel, toolchain) in the `src/` folder of the
Tiny Core 15.x x86 release (http://tinycorelinux.net/15.x/x86/release/src/), Wine 11.0 at
https://www.winehq.org/ (commit `db11d0fe6a169c457e23d007e20404643d067aa8`), glibc and GCC at
https://ftp.gnu.org/gnu/, and the other libraries from their own projects.

## Direct3D 8 wrapper zips

| Zip | Source here |
|---|---|
| `d3d8wrap-merge.zip` | `d3d8wrap/` (build q; rebuilt and compared, see its README) |
| `d3d8wrap-skip4.zip` | the same `d3d8.dll` and `d3d8_real.dll` as `d3d8wrap-merge.zip`; only `d3d8wrap.cfg` differs (`mode=skip`, `n=4`). Test switch `?d3d8wrap=skip4`, added 2026-12-17 |
| `d3d8wrap-rprof.zip`, `d3d8wrap-rhold.zip`, `d3d8wrap-rprof2.zip`, `d3d8wrap-rlog.zip` | `d3d8wrap/build-r/` (build r = build q plus the `prof=1\|2` timing report and the `hold=1` option; rebuilt 2026-12-21 with clang 18.1.3 it differs from the shipped `d3d8.dll` only in the PE build timestamp). Same `d3d8_real.dll` as `d3d8wrap-merge.zip`; only `d3d8wrap.cfg` differs. Test switches `?d3d8wrap=rprof`, `rhold`, `rprof2`, `rlog`, added 2026-12-21 |
| `d3d8wrap-rstats.zip` | the same `d3d8.dll` and `d3d8_real.dll` as `d3d8wrap-rhold.zip` (build r, `d3d8wrap/build-r/`); only `d3d8wrap.cfg` differs (`hold=1`, `stats=1`). Test switch `?d3d8wrap=rstats`, added 2026-12-21 (build 20261221b) |
| `d3d8wrap-rsplit.zip` | build s `d3d8.dll` (`d3d8wrap/build-s/`, build r plus the test-only `maxbatch=N` key) and the same unmodified `d3d8_real.dll` as `d3d8wrap-rhold.zip`; `d3d8wrap.cfg` = `hold=1`, `prof=1`, `maxbatch=4`. Test switch `?d3d8wrap=rsplit`, added 2026-12-22 (build 20261222a) |
| `d3d8wrap-radapt.zip` | `d3d8.dll` = the adaptive layer built from `d3d8adaptive/build-b/` (the `d3d8adaptive/` layer plus a one-line fix, see its README; a rebuild differs only in the PE timestamp), `d3d8_merge.dll` = the build r merge DLL (`d3d8wrap/build-r/`, identical to the `d3d8.dll` of `d3d8wrap-rhold.zip`), the same unmodified `d3d8_real.dll`; `d3d8wrap.cfg` = `hold=1`, `prof=1`, `stats=1`. Test switch `?d3d8wrap=radapt`, added 2026-12-22 (build 20261222b) |
| `d3d8wrap-radapt0.zip` | the same `d3d8.dll`, `d3d8_merge.dll` and `d3d8_real.dll` as `d3d8wrap-radapt.zip` (adaptive layer from `d3d8adaptive/build-b/`, build r merge DLL, unmodified `d3d8_real.dll`); only `d3d8wrap.cfg` differs (`hold=1`, no `prof`, no `stats`, so the run carries no measuring cost). Switch `?d3d8wrap=radapt0`, added 2026-12-24 (build 20261224a); **the default wrapper since build 20261224b** (`?d3d8wrap=merge` gives the previous default) |
| `d3d8wrap-rfuse.zip` | `d3d8.dll` = the adaptive layer build d (`d3d8adaptive/build-d/`), `d3d8_merge.dll` = the merge DLL build t (`d3d8wrap/build-t/`); each README lists its hash, a rebuild differs only in the PE timestamp. The same unmodified `d3d8_real.dll` and the same `d3d8wrap.cfg` as `d3d8wrap-radapt0.zip`. Test switch `?d3d8wrap=rfuse`, added 2026-12-24 (build 20261224c) |
| `d3d8wrap-radapt1.zip` | `d3d8.dll` = the adaptive layer build b2 (`d3d8adaptive/build-b2/`), `d3d8_merge.dll` = the merge DLL build r2 (`d3d8wrap/build-r2/`); each README lists its hash, a rebuild differs only in the PE timestamp. The same unmodified `d3d8_real.dll` and the same `d3d8wrap.cfg` as `d3d8wrap-radapt0.zip`. Test switch `?d3d8wrap=radapt1`, added 2027-01-02 (build 20270102a) |
| `d3d8wrap-drop.zip` | the same `d3d8.dll` and `d3d8_real.dll` as `d3d8wrap-merge.zip`; only `d3d8wrap.cfg` differs (`mode=drop`). Test switch `?d3d8wrap=drop`, restored 2026-12-17 |
| `d3d8wrap-adaptive.zip` | `d3d8adaptive/` (rebuilds to the shipped DLL except 3 timestamp bytes) |
| `d3d8wrap-breaks.zip` | `d3d8breaks/` (`sh build.sh`; rebuilt 2026-12-17 with clang 18.1.3 it matches the shipped `d3d8.dll` except 3 bytes of PE timestamp) |

Each zip also contains Wine's unmodified `d3d8.dll` as `d3d8_real.dll`.

If you want a source copy of something and cannot find it, open an issue on this repository.
