# Third-party notices

AnyTouhou is licensed under the GNU General Public License, version 2 or (at your option) any
later version. See `LICENSE`. Files written for this project carry an
`SPDX-License-Identifier: GPL-2.0-or-later` line and `Copyright (c) 2026 ToFo (GitHub: AnyToho)`.

The parts below were not written for this project. Their authors keep their copyrights, and their
own licenses apply to them. Data under a different license (the translation data below) is not
relicensed under the GPL.

## Boxedwine (the emulator engine)
- Files: `boxedwine*.js`, `boxedwine*.wasm`, `boxedwine-shell.js`
- Copyright (C) 2012-2026 The BoxedWine Team, https://github.com/danoon2/Boxedwine
- License: GNU General Public License, version 2 or later (`license.txt` upstream; the header of
  `boxedwine-shell.js` says "version 2 ... or (at your option) any later version").
- Upstream commit: `0fa70a84992fb5bf638f05eaf889e0b465282d90`.
- Changes by AnyToho are listed with their dates in `engine-patches/`. See `SOURCE.md` for the
  source of every engine file.

## Wine
- What: the Wine 11.0 libraries in the base image that the page downloads, including the Direct3D
  libraries (`d3d8.dll`, `d3d9.dll`, `wined3d.dll`, ...). `d3d8wrap-*.zip` include Wine's
  unmodified `d3d8.dll` as `d3d8_real.dll`.
- Wine source commit: `db11d0fe6a169c457e23d007e20404643d067aa8` (Wine 11.0), https://www.winehq.org/
- Built by Boxedwine's tools (`tools/buildWine` in the Boxedwine repository, filesystem manifest
  `wine11-webgl-filesystems-v48-rgb565-transfers-20261124`, patch manifest
  `tools/testing/wine/webgl-test-divergences-v58.json`). Those changes to Wine are Boxedwine's.
- License: GNU Lesser General Public License, version 2.1 or later.
- `dsound-fix.zip` holds Wine's `dsound.dll.so` **changed by AnyTouhou** (2026-12-28): silent sounds are not converted, and
  the engine can do the mixing. Same license, LGPL-2.1-or-later. The changes are in `dsound-fix/`, the build in `SOURCE.md`.
- `wasm-jit-*.zip` hold a machine translation of code from the base image, mainly Wine, made by Boxedwine's engine;
  `reg-sound.zip` holds Wine registry text. No code of the game program is in them. See `SOURCE.md`.
- Image file: `TinyCore15Wine11.0-web-ja.zip`, hosted at
  https://huggingface.co/datasets/AnyToho/boxedwine-base

## Tiny Core Linux 15 (base of the image)
- The image's Linux userland comes from Tiny Core Linux 15 (http://tinycorelinux.net/) and includes
  BusyBox 1.36.1 (GPL-2.0), glibc 2.38 (LGPL-2.1 or later) and many other free libraries under the
  GPL, LGPL, MIT, BSD and similar licenses. `IMAGE_COMPONENTS.md` lists the components found in the
  image with versions, licenses and source locations. `SOURCE.md` has the written source offer.
- AnyToho did not change any of these components. The only addition is the Japanese font and
  locale (next section).

## Japanese font and locale in the base image
- File inside `TinyCore15Wine11.0-web-ja.zip`: `msgothic.ttc` in the Wine prefix's `Fonts` folder.
  It is **Noto Sans CJK JP** (Debian package `fonts-noto-cjk`, upstream https://github.com/notofonts/noto-cjk),
  cut down to the Shift-JIS character set and packed into one font collection. It is not a Microsoft
  font. Only the internal family names were changed to "MS Gothic", "MS PGothic" and "MS UI Gothic",
  because the games ask Wine for a font by that name. The font's own copyright and license records are kept.
- License: SIL Open Font License 1.1. The font's own records say "(c) 2014-2021 Adobe", version 2.004,
  and "Noto is a trademark of Google Inc." The Debian package's copyright file (copyright 2010-2012 Google
  Corporation) ships in the image next to the font as `NotoSansJP-license.txt` and contains the OFL text.
  This font is licensed under the OFL, not the GPL.
- `usr/lib/locale/ja_JP.UTF-8` and `ja_JP.utf8` (24 files) were generated with glibc's `localedef`
  from glibc's `ja_JP` locale source (GNU C Library, LGPL-2.1 or later, https://www.gnu.org/software/libc/).
- The add-on is merged into the Wine 11 image by `addjapanese11.html` (in the `AnyTouhou` Project docs; not part of the site).

## Emscripten filesystem code
- File: `fsfs.js`. Copyright 2022 The Emscripten Authors. MIT License (see the file header).

## TinySoundFont (MIDI synthesizer)
- Files: `midi/tsf.h` (unchanged, commit `a3621a19c6504885cd9583e6e26c35bc954fc8ec`), compiled into `anytouhou-midi.wasm`.
- Copyright (C) 2017-2025 Bernhard Schelling, based on SFZero, copyright (C) 2012 Steve Folta.
  https://github.com/schellingb/TinySoundFont. MIT License; the full text is at the top of `midi/tsf.h`.

## TimGM6mb (MIDI instruments)
- File: `TimGM6mb.sf2`, unchanged. Copyright 2004 Tim Brechbill, 2010 David Bolton.
- License: GNU General Public License, version 2 (text in `LICENSE`). Tim Brechbill's statement, as quoted in Debian's
  copyright file: he made some of the samples himself, all others are public domain or under the GPL.
- Taken from the Ubuntu package `timgm6mb-soundfont`; origin https://github.com/musescore/musescore-old
  (commit `90c33ef9d87b3f5ff92efd3b07d89eb455fb1fef`).

## coi-serviceworker
- File: `coi-serviceworker.js`, https://github.com/gzuidhof/coi-serviceworker, MIT License.

## thcrap
- The thcrap program and its code, https://github.com/thpatch/thcrap: Unlicense (public domain).
  `thcrap-bake.js`, `thcrap-repos.js` and `thcrap-stream.js` here are AnyToho's own code, which read thcrap's patch format.

## Fingerprints of the game programs (`game-versions.js`, only loaded with `?games=many`)
- SHA-256 fingerprints, version numbers and short descriptions of known game programs, collected by the Touhou Patch
  Center community in `base_tsa/versions.js` of https://github.com/thpatch/thcrap-tsa (commit 1a4e2411). That
  repository names no license. The list holds facts about files and no part of any game.

## English patch (Touhou Patch Center), not part of this repository

Since 2026-12-30 this repository holds no translation data. The player's own browser fetches the English patch for
Touhou 6 and 7 (texts, pictures and layout files) directly from the servers named in the patches' own `patch.js`
files (`srv.thpatch.net`, `mirrors.thpatch.net`, `thcrap.nmlgc.net`), as thcrap does on a PC, keeps it in that
browser, and puts it into the copy of the game inside the emulator. The player's own files are not changed.

- **All credit for the translation goes to the Touhou Patch Center community**, https://www.thpatch.net/. The authors
  of each line are shown in the page histories there (for example https://www.thpatch.net/wiki/Th06/).
- The files are not AnyTouhou's work and not under the GPL, and AnyTouhou claims no license for them. **License
  status: not verified yet**, in particular for the story scripts, the pictures (which contain artwork by ZUN / Team
  Shanghai Alice) and nmlgc's `.anm` files. The servers allow web pages to read the files; that is a technical
  setting, not a license.
- AnyTouhou does not change the words or their order. Where a line does not fit the game's text box or ending screen,
  only the line break is put in another place.
- `thcrap-stream.js`, `thcrap-repos.js` and `thcrap-bake.js`, which do this, are AnyToho's own code under this
  project's license.
- Older commits of this repository still contain copies of the Touhou 6 patch: the pictures up to `c7bb570`, the texts
  and configuration files up to `d7d55c0`. Whether to rewrite that history is the owner's decision.

No game files are included in this release.

## Site background picture (`bg.jpg`)

- Fan art of Touhou Project characters (Reimu Hakurei, Marisa Kirisame and Youmu Konpaku), made by AnyToho
  with the image generators PixAI and ChatGPT from AnyToho's own prompts. The generation model was not
  recorded.
- It is **not** covered by this repository's GPL license. Because it is AI-generated, it may not carry a
  copyright that AnyToho could license, and AnyToho makes no promise about reuse. It is used here only as the
  background of the site.
- The characters belong to ZUN / Team Shanghai Alice. This is unofficial fan content made under ZUN's guidelines
  (https://touhou-project.news/guidelines_en/).
- The use of the image is also subject to the terms of the services that produced it.

## Touhou Project
- Touhou Project and its games are by ZUN / Team Shanghai Alice. AnyTouhou is an unofficial fan
  project and is not affiliated with or endorsed by them.
- AnyTouhou does not contain the games. Players load their own copy, and it stays on their device.
