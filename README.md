# AnyTouhou

Hello! Thanks for looking into this project.

AnyTouhou tries to run Touhou 6 and onward on the web, with no app to install. Technically it's a Windows
emulator ([Boxedwine](https://github.com/danoon2/Boxedwine), which runs Wine in the browser), but I modified it
to run Touhou games efficiently. I'm pretty proud of it, as I can run Touhou 6 on my iPad 8th gen, S25 FE etc.

It's supposed to be a universal emulator, but it's still in development. If you'd like to help me,
[open an issue](https://github.com/AnyToho/AnyTouhou/issues)!

**Try it: https://anytoho.github.io/AnyTouhou/**

## How to play

You need your own copy of the game. No game files are included here, and yours stay on your device.

1. Open the site and wait for the base Wine image to download (about 100 MB, only the first time).
2. Choose your game as a .zip or a folder, then press **Launch** to install it.
3. When the page reloads, press **Launch** again to play.

Phones and tablets get touch controls automatically. Your scores and replays are saved in your browser, so
clearing the site's data deletes them.

## What works

- Touhou 6 is the only game I've played on it so far. Later games are not tested yet.
- Touhou 6 shows its dialogue and endings in English, using the
  [Touhou Patch Center](https://www.thpatch.net/)'s translation. All credit for it goes to their translators.

## To do

**Saves and start-up**
- [ ] Button to back up and restore scores and replays
- [ ] Keep the engine's code cache on the device instead of loading it on every launch
- [ ] Ask only for translation files that exist, and load them together
- [ ] Start without an internet connection
- [ ] Faster Wine start-up

**Picture and sound**
- [ ] Default screen size that fits a windowed game (640x480 squashes the picture a little; 800x600 does not)
- [ ] 22,050 Hz sound by default (try it with `?audioFreq=22050`)
- [ ] MIDI music (silent for now)

**Speed and memory**
- [ ] Steady 60 fps in heavy scenes on the iPad 8th gen
- [ ] Find and remove the short freezes during play
- [ ] Make the low-memory mode the default once it is tested on the iPad (`?lean=1`)
- [ ] Rest between frames instead of using the whole processor (battery, heat, stutter)

**More games and devices**
- [ ] Test Touhou 7 and later with real copies (only Touhou 6 has been played so far)
- [ ] English patch for games after Touhou 6
- [ ] Add the spin-off games to the game list
- [ ] Gamepad support
- [ ] Pause when the tab is hidden
- [ ] Test Firefox, iPhone and Safari on Mac

## License

AnyTouhou is free software, licensed under the GNU General Public License, version 2
or (at your option) any later version. See [LICENSE](LICENSE).
Copyright (c) 2026 ToFo (GitHub: AnyToho).

- Three layers: AnyTouhou's own code (this license); upstream software it runs on (Boxedwine, Wine, Tiny Core
  and their libraries, each under its own license); and third-party content (translation data, fonts, and
  the games, which are never included). [SOURCE.md](SOURCE.md) describes each.
- Forks and changes are welcome. Keep the copyright notices and the license, say what
  you changed, and share your source under the same license.
- The name "AnyTouhou" and the site are the project's own. If you publish a modified
  version, please give it a different name.
- Engine source: see [SOURCE.md](SOURCE.md). Other people's code and data used here:
  see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Unofficial fan project. Touhou Project is by ZUN / Team Shanghai Alice. No game files are
  included; use copies you own. The English patch data under `thcrap/repos/` is not AnyTouhou's work and
  not GPL; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for what it is and what is still unconfirmed.
