# AnyTouhou

Hello! Thanks for looking into this project.

AnyTouhou tries to run Touhou 6 and onward (my goal is to the till th20) on the web, with no app to install. Technically it's a Windows
emulator ([Boxedwine](https://github.com/danoon2/Boxedwine), a project that runs Wine in the browser), but i had to customize it
to run Touhou games efficiently. I'm pretty proud of it, as I can run Touhou 6 on my stock iPad and on my android without requiring winlator or anything.

It's supposed to be a universal emulator for touhou, but it's still in development. If you'd like to help me,
[open an issue](https://github.com/AnyToho/AnyTouhou/issues)!!

**Try it: https://anytoho.github.io/AnyTouhou/**

## How to play

You need to supply your own touhou game (personally, a clean, original japanese file, since the website has built in english translation. it’s for th06 for now though. (coming soon!))

1. Open the site and wait for the base Wine image to download (about 100 MB, then it sits in cache so no need to redownload).
2. Choose your game as a .zip, then press **Launch** to install it.
3. When the page reloads, press **Launch** again to play.

Phones and tablets get touch controls automatically. Your scores and replays are saved in your browser, so
clearing the site's data deletes them.

## What works

- Touhou 6 is the only game I've played on it personally. Later games are not tested yet (I need to beat th06 personally)
- Touhou 6 shows its dialogue, endings and menu pictures in English. The translation comes straight from the
  [Touhou Patch Center](https://www.thpatch.net/)'s servers. All credit for it goes to their translators.

## To do

**Steady 60 fps (Touhou 6 on the iPad 8th gen is at about 57 for now)**
- [x] Skip sounds that are only silence (Touhou 6 plays a silent sound the whole time, about a third of the sound work)
- [ ] Hand each picture to the browser once instead of sometimes twice
- [ ] Stop the page's own memory counter during play
- [x] Faster music and effects: do Wine's sound conversion in the engine itself, with the same sound
- [ ] Try the newer drawing layer on the iPad (`?d3d8wrap=rfuse`) and make it the default if it's faster and looks the same
- [ ] Jump between pieces of translated code faster (only an idea so far)
- [ ] Rest between frames instead of using the whole processor (battery, heat, stutter)

**Freezes**
- [ ] Shorter freezes when a stage loads (up to 3 seconds, mostly the game unpacking its files)
- [ ] Freezes of up to a second while the browser prepares the graphics
- [x] Start the sound when Run is pressed, not at the first touch in the game (froze for 0.9 seconds once)

**Memory**
- [x] Make the low-memory mode the default (works on the iPad; its new engine for Android and computers still needs a test on the S25 FE)
- [ ] Measure the real memory use on the iPad, for the site alone and in game (needs more research first; start with the iPad's own JetsamEvent reports, and never add memory until it crashes)

**Saves and start-up**
- [ ] Button to back up and restore scores and replays
- [ ] Ask the browser to keep the saves, and allow adding the site to the home screen
- [ ] Keep the engine's code cache on the device instead of loading it on every launch
- [ ] A code cache that also fits games after Touhou 6
- [ ] Ask only for translation files that exist, and load them together
- [ ] Start without an internet connection
- [ ] Faster Wine start-up

**Picture and sound**
- [x] Clearer sound: 44,100 Hz instead of 11,025
- [x] MIDI music
- [ ] Default screen size that fits a windowed game (640x480 squashes the picture a little; 800x600 does not)
- [ ] Find out why bullets jiggle by a pixel or two (the game itself or the emulator?)

**English patch**
- [ ] Spell card names, stage titles, boss names and music titles in Touhou 6
- [x] English menu pictures in Touhou 6, loaded from the Touhou Patch Center
- [x] English dialogue and menu pictures in Touhou 7 (tested on the iPad in stage 1; endings not seen yet)
- [ ] One Touhou 6 line still loses its question mark, because the text box is too narrow
- [ ] English patch for games after Touhou 7
- [x] Don't load Touhou 6's translation for programs the site doesn't recognise

**More games and devices**
- [ ] Test Touhou 8 and later with real copies (Touhou 6 and 7 have been played)
- [ ] When a .zip also holds mods and patches, find the original game in it (built; the original program was found in a real Touhou 7, a .zip with several mods still needs a test)
- [x] Any number of games, each with its own scores and replays; only the game played last takes up space (tested on the iPad)
- [ ] Add the spin-off games to the game list
- [ ] Gamepad support
- [ ] Pause when the tab is hidden
- [ ] Test Firefox, iPhone and Safari on Mac

**Project**
- [ ] Clear up the open questions in the [notices](THIRD_PARTY_NOTICES.md) (translated scripts and pictures)
- [ ] Keep copies of the source code of Wine, BusyBox and glibc
- [ ] Offer useful fixes to Boxedwine
- [ ] Show a message when `?engine=` in the address is misspelled

**Far plans**
- [ ] Touhou 1 to 5, with a separate PC-98 emulator (they are not Windows games)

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
  included; use copies you own. The English patch is not AnyTouhou's work, not GPL and not in this repository;
  see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for where it comes from and what is still unconfirmed.
