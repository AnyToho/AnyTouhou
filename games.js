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
    ...[7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map((n) => {
      const id = `th${String(n).padStart(2, '0')}`;
      return {
        id,
        title: `Touhou ${n}`,
        variants: [{ label: `${id}.dat`, programs: [`${id}.exe`], data: [`${id}.dat`] }],
      };
    }),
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

  Dock.games = { detect, describe, PROFILES };
})();
