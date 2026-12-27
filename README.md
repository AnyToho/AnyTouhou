Hello!
thanks for looking into this project. this project is a project that tries to run touhou06 and onward on web! while technically this is a windows emulator, I modified it to make it run touhou games efficiently. I’m pretty proud of this project as i can run touhou06 on my iPad 8th gen, s25fe etc.
AnyTouhou project is supposed to be a universal emulator, but it’s still in development. if you’d like to help me, notify me!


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
