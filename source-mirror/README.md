# source-mirror

`boxedwine-0fa70a84-build-sources.tar.xz` is an unmodified `git archive` of three paths of the Boxedwine
repository (https://github.com/danoon2/Boxedwine) at commit
`0fa70a84992fb5bf638f05eaf889e0b465282d90` (2026-11-24, "Release Wine 11 filesystems v48 with packed RGB565
transfers"):

- `tools/buildWine/` - Boxedwine's patches to Wine (`patches/`), the build scripts and the filesystem manifests
- `tools/fs_passthrough/` - source of the OpenGL / EGL stub libraries in the image
- `license.txt` - Boxedwine's license (GNU GPL version 2)

It is here so the source for the image does not depend on the upstream repository staying available. These
files are Boxedwine's and keep their own licenses; they are not AnyToho's work and are not relicensed.
It does not contain Wine itself: Wine 11.0 at commit `db11d0fe6a169c457e23d007e20404643d067aa8` is published
by WineHQ (https://www.winehq.org/). See `../SOURCE.md`.

To reproduce the archive: `git archive --format=tar --prefix=boxedwine-0fa70a84/ 0fa70a84 tools/buildWine
tools/fs_passthrough license.txt | xz -9`.

SHA-256 of the archive: see `SHA256SUMS` in this folder.
