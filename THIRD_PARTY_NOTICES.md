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
  `thcrap-bake.js` and `thcrap-repos.js` here are AnyToho's own code, which read thcrap's patch format.

## Fingerprints of the game programs (`game-versions.js`, only loaded with `?games=many`)
- SHA-256 fingerprints, version numbers and short descriptions of known game programs, collected by the Touhou Patch
  Center community in `base_tsa/versions.js` of https://github.com/thpatch/thcrap-tsa (commit 1a4e2411). That
  repository names no license. The list holds facts about files and no part of any game.

## Translation data and patch files (`thcrap/repos/`, `patches/`)

These files are **not** AnyTouhou's own work and are **not** under the GPL. They do not all have the same
status, so they are listed by kind. "Status" is what could be confirmed on 2026-12-17; it is not a grant of
permission. A notice here does not give anyone the right to redistribute material whose license is unclear.

Origin of everything in this section: the Touhou Patch Center, https://www.thpatch.net/ (the thcrap
server https://srv.thpatch.net/lang_en/, which publishes the English patch for TH06), and the patch
repositories of nmlgc named in each `patch.js` (https://mirrors.thpatch.net/nmlgc/). The authors of each
translated line are shown in the page histories on thpatch.net (for example https://www.thpatch.net/wiki/Th06/).

### 1. English text (translations by the Touhou Patch Center community)

| Files | What they are | Status |
|---|---|---|
| `thcrap/repos/thpatch/lang_en/th06/spells.js`, `stages.js`, `musiccmt.js` | Spell card, stage and music comment names in English | thpatch.net says its translation pages are CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). The site footer, read on 2026-12-27, says "Content is available under Creative Commons Attribution-ShareAlike 4.0 International unless otherwise noted". **Not checked page by page** for such notes. |
| `thcrap/repos/thpatch/lang_en/th06/msg*.dat.jdiff` (dialogue), `end*.end.jdiff` (ending text), `patches/th06-en.json` (our JSON conversion of the same dialogue and ending text) | English story and ending scripts | **Uncertain.** The thpatch.net TH06 page is understood to say that no license is given for its scripts, so CC BY-SA 4.0 cannot simply be assumed for them. Ending text also falls under ZUN's rule below. To be confirmed with the Touhou Patch Center before release. |

Changes by AnyToho: none to the words or their order. Since 2026-12-28, 17 TH06 dialogue boxes have their line
break in another place so that no line is cut off; `thcrap-bake.js` does this when the game is loaded, the data files
are unchanged. `patches/th06-en.json` is a format conversion. If these texts are
confirmed as CC BY-SA 4.0, they stay under CC BY-SA 4.0 (attribution, same license) even inside this repository.

### 2. Pictures (25 PNG files and `th06logo.jpg` in `thcrap/repos/thpatch/lang_en/th06/`): REMOVED from this release

These are **edited copies of the game's own graphics** (title, menu, result and in-game screens, boss name
cards and the logo picture) with English lettering added. The underlying artwork, including the Japanese
lettering and logos that remain visible in them, is by ZUN / Team Shanghai Alice and is not licensed under
Creative Commons or any other open license. thpatch.net is understood to treat the pictures as implicitly
CC BY-SA, which at most covers the English lettering added by the community, not ZUN's art.
**Status: cannot be redistributed on the strength of CC BY-SA.** ZUN's guidelines for fan creators
(https://touhou-project.news/guidelines_en/) say fan content must never include anything extracted from the
official games. These files are therefore **not part of this release**. They are still in this repository's
older commits (up to `c7bb570`); whether to rewrite that history is the owner's decision.

### 3. Patch configuration and TH06 layout data from nmlgc (`thcrap/repos/nmlgc/`)

| Folder | What it holds here | Status |
|---|---|---|
| `base_tsa/` | `patch.js`, `files.js`, `th06/stringlocs.v1.02h.js` (small configuration files). The 10 `.anm` files for TH06 (binary sprite layout data in the game's own file format, modified game data) are **REMOVED from this release**. | **No license found** for any of it. Not covered by thcrap's Unlicense, which does not mention these patches. |
| `script_latin/`, `base_tasofro/`, `western_name_order/` | `patch.js` and `files.js` only | **No license found.** Small configuration files; no font or game data included. |
| `thcrap/repos/thpatch/lang_en/patch.js`, `files.js`, `th06.js` | configuration of the English patch | **No license found** (part of the thpatch.net patch). |

thcrap itself (https://github.com/thpatch/thcrap) is released into the public domain under the Unlicense; its
README gives that for thcrap and its modules, and says nothing about these patch repositories.

### 4. Loaded from the Touhou Patch Center's servers (`?patch=stream`, a test switch since 2026-12-28)

With this switch the player's own browser fetches the English patch for Touhou 6 (texts, pictures and layout files)
directly from the servers named in the patches' own `patch.js` files (`srv.thpatch.net`, `mirrors.thpatch.net`,
`thcrap.nmlgc.net`), as thcrap does on a PC, and keeps it in that browser. Those files are **not part of this
repository** and AnyTouhou does not claim any license for them. **License status: not verified yet**, in particular
for the pictures (which contain ZUN's artwork) and nmlgc's `.anm` files. The servers allow web pages to read the files;
that is a technical setting, not a license. All credit for the translation goes to the Touhou Patch Center community,
https://www.thpatch.net/. `thcrap-stream.js`, `thcrap-repos.js` and `thcrap-bake.js`, which fetch the data and
put it into the player's copy of the game, are AnyToho's own code under this project's license.

### Release status

This release is the "permission-free" build: it does **not** contain the edited game pictures, `th06logo.jpg`
or the base_tsa `.anm` files. The English text still applies; the TH06 menu and screen pictures stay in
Japanese. These files can be restored only after written permission from their owners (nmlgc, the Touhou
Patch Center, and ZUN for the game graphics); one permission does not cover the other groups. The remaining
configuration files in `thcrap/repos/` have no license found either, and the dialogue and ending scripts
(section 1) are still waiting for confirmation.

The data is applied in the browser to the player's own copy of the game. No game files are included in this release.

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
