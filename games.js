// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Game profiles and detection. Works on a plain list of { path, size }.
// To support another game, add a profile; nothing else needs to change.
(() => {
  'use strict';
  const Dock = (globalThis.Dock ||= {});

  // The test switch ?games=many (see MANY_GAMES in app.js). Without it this file works exactly as before.
  const MANY_GAMES = /[?&]games=many(&|$)/.test(globalThis.location?.search || '');
  const LATER_GAMES = [
    ['th07', 'Touhou 7: Perfect Cherry Blossom'],
    ['th08', 'Touhou 8: Imperishable Night'],
    ['th09', 'Touhou 9: Phantasmagoria of Flower View'],
    ['th095', 'Touhou 9.5: Shoot the Bullet'],
    ['th10', 'Touhou 10: Mountain of Faith'],
    ['th11', 'Touhou 11: Subterranean Animism'],
    ['th12', 'Touhou 12: Undefined Fantastic Object'],
    ['th125', 'Touhou 12.5: Double Spoiler'],
    ['th128', 'Touhou 12.8: Great Fairy Wars'],
    ['th13', 'Touhou 13: Ten Desires'],
    ['th14', 'Touhou 14: Double Dealing Character'],
    ['th143', 'Touhou 14.3: Impossible Spell Card'],
    ['th15', 'Touhou 15: Legacy of Lunatic Kingdom'],
    ['th16', 'Touhou 16: Hidden Star in Four Seasons'],
    ['th165', 'Touhou 16.5: Violet Detector'],
    ['th17', 'Touhou 17: Wily Beast and Weakest Creature'],
    ['th18', 'Touhou 18: Unconnected Marketeers'],
    ['th185', 'Touhou 18.5: 100th Black Market'],
    ['th19', 'Touhou 19: Unfinished Dream of All Living Ghost'],
    ['th20', 'Touhou 20: Fossilized Wonders'],
  ];

  // A "variant" is one legitimate distribution: its programs (best first) and the
  // data files that must sit in the same folder.
  const TH06_PARTS = ['CM', 'ED', 'IN', 'MD', 'ST', 'TL'];
  const PROFILES = [
    {
      id: 'th06',
      title: 'Touhou 6: Embodiment of Scarlet Devil',
      variants: [
        {
          label: 'Japanese data files (original, also used by thcrap)',
          programs: ['東方紅魔郷.exe', 'th06.exe'],
          data: TH06_PARTS.map((part) => `紅魔郷${part}.DAT`),
        },
        {
          label: 'static English patch data files',
          programs: ['th06e.exe', 'th06.exe', '東方紅魔郷.exe'],
          translated: true,
          data: TH06_PARTS.map((part) => `th06e_${part}.DAT`),
        },
      ],
      // Data files whose Japanese prefix was mangled by a wrong filename decoding.
      garbledData: (names) => {
        const prefixes = new Map();
        for (const name of names) {
          const match = /^(.+?)(CM|ED|IN|MD|ST|TL)\.DAT$/i.exec(name);
          if (!match) continue;
          if (!prefixes.has(match[1])) prefixes.set(match[1], new Set());
          prefixes.get(match[1]).add(match[2].toUpperCase());
        }
        return [...prefixes].find(([prefix, parts]) => parts.size === 6 && /[^\x00-\x7f]/.test(prefix))?.[0];
      },
    },
    // Later Windows games. These rules have not been checked against real copies of each game.
    ...(MANY_GAMES ? LATER_GAMES : LATER_GAMES.filter(([id]) => /^th(0[789]|1[0-9]|20)$/.test(id)).map(([id]) => [id, `Touhou ${Number(id.slice(2))}`]))
      .map(([id, title]) => ({
        id,
        title,
        variants: [
          { label: `${id}.dat`, programs: [`${id}.exe`], data: [`${id}.dat`] },
          // The old static English patches put their own program and data file beside the originals.
          ...(MANY_GAMES ? [{ label: 'static English patch data file', programs: [`${id}e.exe`], data: [`${id}e.dat`], translated: true }] : []),
        ],
      })),
  ];

  const fold = (name) => name.normalize('NFC').toLowerCase();
  const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
  const depthOf = (folder) => (folder ? folder.split('/').length : 0);
  const RANK = { complete: 3, garbled: 2, incomplete: 1 };

  function examine(profile, folder, contents) {
    const found = [];
    for (const variant of profile.variants) {
      const program = variant.programs.map(fold).find((name) => contents.has(name));
      const present = variant.data.filter((name) => contents.get(fold(name))?.size > 0);
      if (!present.length) continue; // a program name alone does not identify a game
      const missing = variant.data.filter((name) => !present.includes(name));
      if (!program) missing.push(`the game program (${variant.programs.join(' or ')})`);
      found.push({
        status: missing.length ? 'incomplete' : 'complete',
        variant: variant.label,
        program: program ? contents.get(program).path : null,
        matched: present.length + (program ? 1 : 0),
        missing,
      });
    }
    if (profile.garbledData && !found.some((f) => f.status === 'complete')) {
      const known = new Set(profile.variants.flatMap((v) => v.data).map(fold));
      const prefix = profile.garbledData([...contents.values()]
        .filter((f) => f.size > 0 && !known.has(fold(nameOf(f.path))))
        .map((f) => nameOf(f.path)));
      const program = [...contents.values()].find((f) => /\.exe$/i.test(f.path) && !/custom/i.test(f.path));
      if (prefix && program) {
        found.push({ status: 'garbled', variant: `data files named "${prefix}…"`, program: program.path, matched: 6, missing: [] });
      }
    }
    return found.map((f) => ({ ...f, profileId: profile.id, title: profile.title, root: folder }));
  }

  // Looks at every folder, so extra parent folders make no difference.
  function detect(files, profiles = PROFILES) {
    const folders = new Map();
    for (const file of files) {
      const folder = folderOf(file.path);
      if (!folders.has(folder)) folders.set(folder, new Map());
      folders.get(folder).set(fold(nameOf(file.path)), file);
    }
    const candidates = [];
    for (const [folder, contents] of folders) {
      for (const profile of profiles) candidates.push(...examine(profile, folder, contents));
    }
    candidates.sort((a, b) => RANK[b.status] - RANK[a.status]
      || b.matched - a.matched
      || depthOf(a.root) - depthOf(b.root)
      || a.root.localeCompare(b.root));

    const best = candidates[0] || null;
    const notes = [];
    if (best) {
      const others = new Set(candidates.filter((c) => c.status === best.status && c.root !== best.root).map((c) => c.root));
      if (others.size) notes.push(`Other game folders were also found: ${[...others].join(', ')}. Check the program before pressing Run.`);
    }
    if (files.some((f) => fold(nameOf(f.path)) === 'thcrap_loader.exe')) {
      notes.push('thcrap was found. This launcher cannot yet pass thcrap its launch settings.');
    }
    return { best, candidates, notes };
  }

  // What a game writes while it is played: scores, replays, best shots, settings.
  const SAVE_FILE = /(^|\/)(score[^/]*\.dat|[^/]+\.rpy|[^/]+\.cfg|(bestshot|replay)\/[^/]+)$/i;

  // Says which game a list of files is, so that every copy of a game finds the same saves. roots says in which
  // folder each game sits. Files with several complete games are a set of their own (th06+th07): treated as one
  // of the two, it would be replaced, together with the other game, when that one is installed alone.
  // A program this site does not know is told apart by the names and sizes of all its files. The .exe is not
  // enough: games made with the same tool often come with the very same Game.exe.
  function identify(files) {
    const { best, candidates } = detect(files);
    if (best) {
      const found = [best, ...candidates.filter((c) => c.status === 'complete')];
      const roots = {};
      const titles = {};
      for (const c of found) if (!(c.profileId in roots)) { roots[c.profileId] = c.root; titles[c.profileId] = c.title; }
      const ids = Object.keys(roots).sort();
      return { id: ids.join('+'), title: ids.map((id) => titles[id]).join(' and '), roots, known: true };
    }
    const text = files.filter((f) => !SAVE_FILE.test(f.path) && !/\.(txt|log|ini|sav)$/i.test(f.path))
      .map((f) => `${fold(nameOf(f.path))}:${f.size}`).sort().join('|');
    let hash = 0xcbf29ce484222325n; // FNV-1a, 64 bits
    for (const byte of new TextEncoder().encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    return { id: `other-${hash.toString(16).padStart(16, '0')}`, title: null, roots: {}, known: false };
  }

  // ---------- Which copy is the original? (?games=many) ----------

  // People often pack a whole folder: the original game, a program changed by a patch, a second copy in English,
  // loaders and picture mods. Names cannot tell them apart, so the programs are compared with the known fingerprints
  // (game-versions.js), and the game gets to see a clean folder: the original program under its usual name, without
  // the DLLs of mods. That happens in the emulator's drive only. What is stored stays exactly as it was given.

  const PROGRAM = /\.exe(\.(bak|backup|old|org|orig|original))?$/i;
  const NOT_THE_GAME = /^(custom|vpatch|thprac|unins|setup|install|config|thcrap|update)/i;
  const LARGEST_PROGRAM = 6 * 1048576; // every known one is below 2.4 MB
  // DLLs that Windows brings itself. Beside a game they are always an addition (ENB, ReShade, cheats, translations).
  // Measured 2026-12-29: the emulator's Wine really takes d3d8, d3d9, dxgi and ddraw from the game's folder, and then
  // the site's own fast d3d8.dll is not used. It ignores the others there.
  const GRAPHICS_DLL = /^(d3d8|d3d9|dxgi|ddraw)\.dll$/i;
  const MOD_DLL = /^(d3d(8|9|10|10_1|10core|11|12)|dxgi|ddraw|dinput8?|dsound|opengl32|winmm|version|xinput\w*|d3dimm)\.dll$/i;
  const OTHER_COPY = /(^|[^a-z])(eng?|english|translated|translation|patched|patch|mod|modded|thcrap|backup|old|cheat|hack)([^a-z]|$)/i;

  function kindOf(variety) {
    if (/Steam release/.test(variety) && !/unpacked|Steamless/.test(variety)) return 'steam';
    if (/^\(original/.test(variety)) return 'original';
    if (/(English|Russian|Korean|Chinese) patch/.test(variety)) return 'translated';
    return 'modified';
  }

  // read(file) gives the bytes of one of the files. Returns path -> { game, version, variety, kind } for known programs.
  async function fingerprint(files, read) {
    const known = new Map();
    for (const [game, list] of Object.entries(Dock.gameVersions || {})) {
      for (const [hash, [version, variety]] of Object.entries(list)) known.set(hash, { game, version, variety, kind: kindOf(variety) });
    }
    const prints = new Map();
    if (!known.size || !globalThis.crypto?.subtle) return prints;
    const programs = files.filter((f) => PROGRAM.test(f.path) && f.size > 65536 && f.size <= LARGEST_PROGRAM)
      .sort((a, b) => depthOf(folderOf(a.path)) - depthOf(folderOf(b.path))).slice(0, 60);
    for (const file of programs) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await read(file)));
      const print = known.get([...digest].map((n) => n.toString(16).padStart(2, '0')).join(''));
      if (print) prints.set(file.path, print);
    }
    return prints;
  }

  // Finds the best way to play each game in these files. roots, if given, fixes the folder of a game: an installed
  // copy keeps the folder its scores are in. Returns one entry per game, the best first:
  // { profileId, title, root, run, source, kind, version, variety, variant, translatedData, hide }.
  // source is the stored program and run the path the game gets it at; they differ when the original has another name.
  const QUALITY = { original: 6, elsewhere: 5, unknown: 3, modified: 3, translated: 2, steam: 1, mismatch: 0.5 };
  function choose(files, prints, roots = null) {
    const folders = new Map();
    for (const file of files) {
      const folder = folderOf(file.path);
      if (!folders.has(folder)) folders.set(folder, new Map());
      folders.get(folder).set(fold(nameOf(file.path)), file);
    }
    const edition = (version) => version.replace(/p$/, ''); // v1.00bp is Playism's v1.00b
    const isTrial = (print) => /^v0/.test(print.version);
    const options = [];
    for (const profile of PROFILES) {
      const newest = Object.values(Dock.gameVersions?.[profile.id] || {}).filter(([, variety]) => kindOf(variety) === 'original')
        .map(([version]) => edition(version)).sort().at(-1);
      const originals = [...prints].filter(([, p]) => p.game === profile.id && p.kind === 'original' && !isTrial(p));
      for (const [folder, contents] of folders) {
        if (roots && profile.id in roots && roots[profile.id] !== folder) continue;
        for (const variant of profile.variants) {
          if (!variant.data.every((name) => contents.get(fold(name))?.size > 0)) continue;
          const names = variant.programs.map(fold);
          // The name a program is given when its own is not the game's: the one in use here, or the plain one.
          const usual = variant.programs.find((name) => contents.has(fold(name)));
          const standard = usual ? nameOf(contents.get(fold(usual)).path) : variant.programs.at(-1);
          const add = (path, kind, print) => {
            // Only an original is put under the game's name; anything else runs as it is.
            const own = print?.kind !== 'original' || (folderOf(path) === folder && names.includes(fold(nameOf(path))));
            if (own && !/\.exe$/i.test(path)) return;
            options.push({
              profileId: profile.id, title: profile.title, root: folder, source: path,
              run: own ? path : [folder, standard].filter(Boolean).join('/'),
              kind: kind === 'elsewhere' || kind === 'mismatch' ? 'original' : kind, version: print?.version || null, variety: print?.variety || null,
              variant: variant.label, translatedData: Boolean(variant.translated),
              quality: QUALITY[kind] - (variant.translated ? 1.5 : 0),
              named: names.includes(fold(nameOf(path))) ? names.indexOf(fold(nameOf(path))) : 99,
            });
          };
          // The games refuse data of another version. The program in use tells the version of the data; if it is not a
          // known one, the last version is the likely one. An original of another version is only the last resort.
          const inUse = usual && contents.get(fold(usual));
          const fits = (print) => !inUse || edition(print.version) === edition(prints.get(inUse.path)?.version || newest);
          let here = false; // a fitting original in this very folder
          for (const [name, file] of contents) {
            if (!PROGRAM.test(name) || NOT_THE_GAME.test(name)) continue;
            const print = prints.get(file.path);
            if (print) {
              // An original program does not read the data file of a translation, and a trial is another game.
              if (print.game !== profile.id || isTrial(print) || (variant.translated && print.kind === 'original')) continue;
              const good = names.includes(name) || fits(print);
              here ||= print.kind === 'original' && good;
              add(file.path, print.kind === 'original' && !good ? 'mismatch' : print.kind, print);
            } else if (names.includes(name)) add(file.path, 'unknown', null);
          }
          if (!here && !variant.translated) {
            for (const [path, print] of originals) if (folderOf(path) !== folder) add(path, fits(print) ? 'elsewhere' : 'mismatch', print);
          }
        }
      }
    }
    options.sort((a, b) => b.quality - a.quality
      || String(b.version || '').localeCompare(String(a.version || ''))
      || OTHER_COPY.test(a.root) - OTHER_COPY.test(b.root)
      || a.named - b.named
      || depthOf(a.root) - depthOf(b.root)
      || a.root.localeCompare(b.root)
      || a.source.localeCompare(b.source));
    const views = [];
    for (const { quality, named, ...option } of options) {
      if (views.some((view) => view.profileId === option.profileId)) continue;
      // A changed program may need its DLLs, so only an original loses them.
      const mods = [...folders.get(option.root).values()].map((f) => f.path).filter((path) => MOD_DLL.test(nameOf(path)))
        .sort((a, b) => fold(a).localeCompare(fold(b)));
      option.hide = option.kind === 'original' ? mods : [];
      option.graphics = option.kind === 'original' ? [] : mods.filter((path) => GRAPHICS_DLL.test(nameOf(path)));
      views.push(option);
    }
    return views;
  }

  // One or two sentences for the page.
  function explain(view) {
    const program = nameOf(view.source);
    const list = (paths) => paths.map(nameOf).join(', ');
    const where = view.source === view.run ? '' : `, stored as "${view.source}"`;
    const hidden = view.hide.length ? ` Left out: ${list(view.hide)} (added by a mod).` : '';
    const replaced = view.graphics.length ? ` It comes with ${list(view.graphics)}, which replaces this site's own graphics part, so it may be slow or not start.` : '';
    if (view.kind === 'original') return `Original version ${view.version} found${where}.${hidden}`;
    if (view.kind === 'steam') return `This is the Steam version ${view.version}. Its copy protection needs Steam, so it will probably not start here.${replaced}`;
    if (view.kind === 'translated' || view.translatedData) return `Only a patched ${program} was found${view.variety ? ` (${view.variety.replace(/ \(not recommended\)/, '')})` : ''}, not the original.${replaced}`;
    if (view.kind === 'modified') return `Only a changed ${program} was found (${view.variety}), not the original.${replaced}`;
    return `${program} is not a version this site knows. It may have been changed by a patch.${replaced}`;
  }

  function describe(result) {
    const best = result.best;
    if (!best) return 'No known game was recognised. It will be installed as a general Windows program.';
    const where = best.root ? `in "${best.root}"` : 'at the top level';
    if (best.status === 'complete') return `${best.title} found ${where}, with ${best.variant}.`;
    if (best.status === 'garbled') {
      return `${best.title} found ${where}, but its Japanese filenames are garbled (${best.variant}). `
        + 'The game will probably not start. Extract or re-zip it with Japanese filenames intact.';
    }
    return `${best.title} ${where} looks incomplete. Missing: ${best.missing.join(', ')}.`;
  }

  Dock.games = { detect, describe, identify, fingerprint, choose, explain, SAVE_FILE, PROFILES, MANY_GAMES };
})();
