// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Game profiles and detection. Works on a plain list of { path, size }.
// To support another game, add a profile; nothing else needs to change.
(() => {
  'use strict';
  const Dock = (globalThis.Dock ||= {});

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
    // Later Windows games. These two-file rules have not been checked against
    // real copies of each game.
    ...[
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
    ].map(([id, title]) => ({
      id,
      title,
      variants: [{ label: `${id}.dat`, programs: [`${id}.exe`], data: [`${id}.dat`] }],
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

  Dock.games = { detect, describe, identify, SAVE_FILE, PROFILES };
})();
