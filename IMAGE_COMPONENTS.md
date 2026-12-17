# Components of the base image

The page downloads `TinyCore15Wine11.0-web-ja.zip` (about 101 MB, 4,583 entries, filesystem revision 48,
hosted at https://huggingface.co/datasets/AnyToho/boxedwine-base). It is the Wine 11.0 web image
published with Boxedwine (Tiny Core Linux 15 userland and Wine 11.0) plus one addition by AnyToho:
`msgothic.ttc` and 24 `ja_JP` locale files (see `THIRD_PARTY_NOTICES.md`). AnyToho did not modify any
other file in it.

How this list was made (2026-12-17): the image was opened and its files were read. Each row has a **Status**:

- **Verified**: the license was read in the image itself (a font's embedded license record, a library's
  embedded license string) or in Boxedwine's build recipe and source, for this exact build.
- **Preliminary**: the version was read in the image (a program's version string or a library's file name),
  but the license is the one the upstream project publishes. It was **not** checked against this build's
  source. Library file-name versions are shared-object versions and can differ from the project's release number.
- **Unverified**: identified from strings in the binary only.

Where the image comes from: the Boxedwine commit `0fa70a84992fb5bf638f05eaf889e0b465282d90` (see
`SOURCE.md`; all 15 files with a hash in that commit's manifest were matched by SHA-256; every file of the image is listed with its SHA-256 in `provenance/base-image.sha256`).

## Core system

| Component | Version found | Where | License (upstream) | Source | Status |
|---|---|---|---|---|---|
| Tiny Core Linux | 15.0 (`etc/os-release`) | whole image | collection of the licenses below | http://tinycorelinux.net/15.x/x86/release/src/ | Preliminary |
| BusyBox | v1.36.1 (built 2024-01-28) | `bin/busybox` | GPL-2.0-only | Tiny Core 15.x `src/busybox/`; https://busybox.net/ | Preliminary |
| glibc | 2.38, compiled by GCC 13.2.0 | `lib/libc.so.6`, `lib/ld-linux.so.2`, `libm`, `libpthread`, `libdl`, `librt`, `libresolv`, `libnss_*` | LGPL-2.1-or-later | https://ftp.gnu.org/gnu/glibc/ | Preliminary |
| libstdc++ and libgcc_s | libstdc++ 6.0.32 (GCC 13) | `lib/` | GPL-3.0-or-later with the GCC Runtime Library Exception | https://ftp.gnu.org/gnu/gcc/ | Preliminary |
| Wine | 11.0 (`wineVersion.txt`), source commit `db11d0fe6a169c457e23d007e20404643d067aa8` | `opt/wine/` | LGPL-2.1-or-later | https://www.winehq.org/ and Boxedwine's `tools/buildWine` (its patches) | Source commit **Verified** (matches the Boxedwine manifest); license Preliminary |
| Wine's bundled fonts (6 TrueType and 50 bitmap `.fon` files) | as shipped with Wine 11.0 | `opt/wine/share/wine/fonts/` | LGPL-2.1-or-later according to the fonts' own records (see Fonts below) | Wine source | Mixed: see Fonts below |

## Libraries found in the image

| Library | Version found | License (upstream) | Status |
|---|---|---|---|
| GLib, GObject, GIO, GModule | 2.78.4 | LGPL-2.1-or-later | Preliminary |
| GStreamer (core, base, audio, video, tag, ...) | 1.16.2 | LGPL-2.1-or-later | Preliminary |
| FFmpeg libs: libavcodec, libavformat, libavfilter, libavutil, libswscale, libswresample | FFmpeg 4.4.6 (libavcodec 58.134.100, libavformat 58.76.100, libavfilter 7.110.100, libavutil 56.70.100, libswscale 5.9.100, libswresample 3.9.100) | **LGPL-2.1-or-later.** Checked in the image: each library reports "LGPL version 2.1 or later" and contains no GPL license string; its recorded configure line has no `--enable-gpl` and no `--enable-nonfree`. It is a minimal build (`--disable-everything`) with only the WMV/VC-1/WMA decoders, the VC-1 parser and the ASF demuxer. Recipe: `tools/buildWine/build_media_base.py` in the Boxedwine repository (FFmpeg 4.4.6 source, `COPYING.LGPLv2.1`). | **Verified** |
| libgmp, libgmpxx | 10.5.0 / 4.7.0 | LGPL-3.0-or-later or GPL-2.0-or-later | Preliminary |
| libnettle, libhogweed | 6.5 / 4.5 | LGPL-3.0-or-later or GPL-2.0-or-later | Preliminary |
| libgnutls, libgnutlsxx | 30.26.2 / 28.1.0 | LGPL-2.1-or-later | Preliminary |
| libtasn1, libp11-kit | 6.5.5 / 0.3.0 | LGPL-2.1-or-later / BSD-3-Clause | Preliminary |
| libidn2, libunistring | 0.3.3 / 0.1.2 | LGPL-3.0-or-later or GPL-2.0-or-later | Preliminary |
| liblzo2 | 2.0.0 | GPL-2.0-or-later | Preliminary |
| libmpg123, libout123, libsyn123 | 0.47.0 / 0.4.7 / 0.1.5 | LGPL-2.1 | Preliminary |
| libacl, libattr | 1.1.2253 / 1.1.2448 | LGPL-2.1-or-later | Preliminary |
| libcap | 2.25 | BSD-3-Clause or GPL-2.0 | Preliminary |
| libext2fs, libe2p, libcom_err, libblkid, libuuid | 2.4 / 2.3 / 2.1 / 1.1.0 / 1.3.0 | LGPL-2.0 or later for the libraries (GPL-2.0 for the e2fsprogs tools); libcom_err MIT; libuuid BSD-3-Clause | Preliminary |
| libsysfs | 2.0.1 | LGPL-2.1 | Preliminary |
| libudev, libgudev | 0.13.0 / 0.1.0 | LGPL-2.1-or-later | Preliminary |
| libX11, libXext, libXi, libXrandr, libXrender, libXcursor, libXinerama, libXxf86vm | 6.4.0 / 6.4.0 / 6.1.0 / 2.2.0 / 1.3.0 / 1.0.2 / 1.0.0 / 1 | MIT / X11 | Preliminary |
| libGL (`lib/libGL.so.1`), libGLESv2 (`lib/libGLESv2.so.2`, also `libGLESv1_CM`), libEGL (`lib/libEGL.so.1`) | built with Ubuntu GCC 13.3.0 | **Boxedwine's own small stub libraries**, not Mesa: they carry the strings "BoxedWine GL" and "boxedwine libEGL" and hand OpenGL calls to the emulator. Source: `tools/fs_passthrough/opengl/` (`gl.c`, `buildgl.sh`) and `tools/fs_passthrough/opengles/` (`gl.c`, `egl.c`, `buildgles.sh`) in the Boxedwine repository (license: GPL-2.0, its `license.txt`; these files carry no per-file header). | **Verified** (hash matches Boxedwine manifest; source in `source-mirror/`) |
| libGLU | 1.3.1, built with GCC 8.2.0 | GLU from the SGI sample implementation (as used by Mesa GLU): SGI Free Software License B / MIT-style. Identified from the library's own strings only; **not checked against its source.** | **Unverified** |
| libfreetype | 6.18.1 | FreeType License or GPL-2.0 | Preliminary |
| libfontconfig | 1.12.0 | MIT-style (HPND) | Preliminary |
| libpng16 | 16.40.0 (libpng 1.6.40) | libpng license | Preliminary |
| libjpeg, libturbojpeg | 62.4.0 / 0.3.0 | IJG / BSD-3-Clause / zlib | Preliminary |
| libtiff, libtiffxx | 5.7.0 | libtiff license (BSD-like) | Preliminary |
| liblcms2 | 2.0.8 | MIT | Preliminary |
| libxml2, libexslt, libxslt | 2.9.10 / 0.8.20 / 1.1.32 | MIT | Preliminary |
| libexpat, libffi, libpopt | 1.8.10 / 7.1.0 / 0.0.0 | MIT | Preliminary |
| libz, liblzma, libzstd | 1.3 / 5.4.5 / 1.5.5 | zlib / public domain (0BSD) / BSD-3-Clause or GPL-2.0 | Preliminary |
| libpcre2-8 | 0.11.2 | BSD-3-Clause | Preliminary |
| libogg, libvorbis, libvorbisenc, libvorbisfile, libtheora, libopus | 0.8.2 / 0.4.7 / 2.0.10 / 3.3.6 / 0.3.10 / 0.10.1 | BSD-3-Clause | Preliminary |
| libncursesw, libformw, libmenuw, libpanelw | 6.4 | MIT-style (ncurses) | Preliminary |

## Fonts in the image (checked file by file, 2026-12-17)

The embedded license records of every TrueType font were read; the bitmap fonts were checked for their
copyright strings.

| Font files | Where | What the files say about themselves | Status |
|---|---|---|---|
| `tahoma.ttf`, `tahomabd.ttf` (Wine's "Tahoma" replacement) | `opt/wine/share/wine/fonts/` | "(c) 2004 Larry Snyder, based on Bitstream Vera Sans (c) 2003 Bitstream, Inc.; font renamed in accordance with the former's license"; license record: GNU LGPL 2.1 or later. The Bitstream Vera license text itself is **not** in the image. | **Verified** record; the Vera notice should be added to these notices |
| `marlett.ttf`, `symbol.ttf`, `webdings.ttf`, `wingding.ttf` | same | Copyright TransGaming Technologies / Jon Parshall for CodeWeavers (2009) / Dmitry Timoshkov (2020, 2013); license record: LGPL 2.1 or later | **Verified** |
| 50 bitmap fonts `*.fon` (`coure.fon`, `vgasys.fon`, `jvgafix.fon`, ...) | same | copyright strings: Huw D M Davies, Dmitry Timoshkov (2004, 2006, 2013, and others); no license text inside the files; they are part of Wine (LGPL-2.1-or-later) | Preliminary |
| 12 Liberation fonts (Sans, Serif, Mono; regular, bold, italic, bold italic) | `usr/local/share/fonts/liberation/` | "Digitized data copyright (c) 2010 Google Corporation, (c) 2012 Red Hat, Inc."; license record: SIL Open Font License 1.1. No separate license file in the image. | **Verified** record |
| `fontawesome-webfont.ttf` | `usr/local/share/fonts/` | "Copyright Dave Gandy 2016"; the license record gives only the link http://fontawesome.io/license ; Font Awesome 4 fonts are published under the SIL OFL 1.1 | Preliminary |
| `msgothic.ttc` (AnyToho's addition, Noto Sans CJK JP) | `home/username/.wine/drive_c/windows/Fonts/` | "(c) 2014-2021 Adobe", Noto trademark of Google Inc.; SIL OFL 1.1; `NotoSansJP-license.txt` is in the image | **Verified** |

No Microsoft fonts were found in the image.

## Added by AnyToho

| Component | Where | License | Status |
|---|---|---|---|
| Noto Sans CJK JP (cut down to the Shift-JIS characters and renamed inside as MS Gothic / MS PGothic / MS UI Gothic), "(c) 2014-2021 Adobe" | `home/username/.wine/drive_c/windows/Fonts/msgothic.ttc`, with `NotoSansJP-license.txt` | SIL Open Font License 1.1 | **Verified** |
| Japanese locale files `ja_JP.UTF-8`, `ja_JP.utf8` (24 files), generated with glibc `localedef` | `usr/lib/locale/` | LGPL-2.1-or-later (glibc locale source) | Preliminary |

## Modified by AnyToho?

No file of the Tiny Core userland or of Wine was modified by AnyToho. Wine itself contains Boxedwine's
own patches (listed in Boxedwine's `tools/buildWine/patches/`); those are Boxedwine's changes.

## Source for the GPL and LGPL parts

See the written offer in `SOURCE.md`. If you need the source of one component above, open an issue on
this repository and name it.
