# Third-party notices

AnyTouhou is licensed under the GNU General Public License, version 2 or (at your option) any
later version. See `LICENSE`. Files written for this project carry an
`SPDX-License-Identifier: GPL-2.0-or-later` line and `Copyright (c) 2026 AnyToho`.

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

## coi-serviceworker
- File: `coi-serviceworker.js`, https://github.com/gzuidhof/coi-serviceworker, MIT License.

## thcrap
- The thcrap program and its code, https://github.com/thpatch/thcrap: Unlicense (public domain).
  `thcrap-bake.js` and `thcrap-repos.js` here are AnyToho's own code, which read thcrap's patch format.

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
| `thcrap/repos/thpatch/lang_en/th06/spells.js`, `stages.js`, `musiccmt.js` | Spell card, stage and music comment names in English | thpatch.net says its translation pages are CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). **Not re-confirmed per page**; the live pages could not be opened during the last check. |
| `thcrap/repos/thpatch/lang_en/th06/msg*.dat.jdiff` (dialogue), `end*.end.jdiff` (ending text), `patches/th06-en.json` (our JSON conversion of the same dialogue and ending text) | English story and ending scripts | **Uncertain.** The thpatch.net TH06 page is understood to say that no license is given for its scripts, so CC BY-SA 4.0 cannot simply be assumed for them. Ending text also falls under ZUN's rule below. To be confirmed with the Touhou Patch Center before release. |

Changes by AnyToho: none to the text. `patches/th06-en.json` is a format conversion. If these texts are
confirmed as CC BY-SA 4.0, they stay under CC BY-SA 4.0 (attribution, same license) even inside this repository.

### 2. Pictures (`thcrap/repos/thpatch/lang_en/th06/*.png`, `th06logo.jpg`: 25 PNG files and one JPEG)

These are **edited copies of the game's own graphics** (title, menu, result and in-game screens, boss name
cards and the logo picture) with English lettering added. The underlying artwork, including the Japanese
lettering and logos that remain visible in them, is by ZUN / Team Shanghai Alice and is not licensed under
Creative Commons or any other open license. thpatch.net is understood to treat the pictures as implicitly
CC BY-SA, which at most covers the English lettering added by the community, not ZUN's art.
**Status: cannot be redistributed on the strength of CC BY-SA.** ZUN's guidelines for fan creators
(https://touhou-project.news/guidelines_en/) say fan content must never include anything extracted from the
official games. Treat these files as a release blocker until the position is settled (see "Release status" below).

### 3. Patch configuration and TH06 layout data from nmlgc (`thcrap/repos/nmlgc/`)

| Folder | What it holds here | Status |
|---|---|---|
| `base_tsa/` | `patch.js`, `files.js` (small configuration files) and 10 `.anm` files for TH06 (`th06/*.anm`, binary sprite layout data in the game's own file format) | **No license found.** The `.anm` files are modified game data. Not covered by thcrap's Unlicense, which does not mention these patches. |
| `script_latin/`, `base_tasofro/`, `western_name_order/` | `patch.js` and `files.js` only | **No license found.** Small configuration files; no font or game data included. |
| `thcrap/repos/thpatch/lang_en/patch.js`, `files.js`, `th06.js` | configuration of the English patch | **No license found** (part of the thpatch.net patch). |

thcrap itself (https://github.com/thpatch/thcrap) is released into the public domain under the Unlicense; its
README gives that for thcrap and its modules, and says nothing about these patch repositories.

### Release status of section 2 and 3

Do not publish a release that contains the files in sections 2 and 3 until either (a) the owners (nmlgc, the
Touhou Patch Center, ZUN for the game graphics) have given written permission, or (b) the files are removed.
Without them the application still runs: the loader skips files that are not on the site and the English text
patch still applies, but the TH06 menu and screen pictures stay in Japanese. The optional patch
`0002-remove-files-without-clear-permission.patch` in the license pack removes exactly these files.

The data is applied in the browser to the player's own copy of the game. No complete game files are included.

## Touhou Project
- Touhou Project and its games are by ZUN / Team Shanghai Alice. AnyTouhou is an unofficial fan
  project and is not affiliated with or endorsed by them.
- AnyTouhou does not contain the games. Players load their own copy, and it stays on their device. The
  edited game pictures in `thcrap/repos/thpatch/lang_en/` and the `.anm` files in `thcrap/repos/nmlgc/base_tsa/`
  are the exception described in the translation section above.
