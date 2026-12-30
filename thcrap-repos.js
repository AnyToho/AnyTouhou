// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Reads thcrap patches in thcrap's own layout (thcrap-stream.js gets the files):
//
//   thcrap/repos/<author>/<patch>/patch.js      name, dependencies
//   thcrap/repos/<author>/<patch>/files.js      every file of the patch with its CRC-32
//   thcrap/repos/<author>/<patch>/<game>/...    the files for one game (thXX); from Touhou 7 on, pictures
//                                               have the folder they have inside the game's sprite files
//
// Patches are stacked the way thcrap stacks them: a patch's dependencies first, the patch
// itself last, and a later patch wins when two patches have the same file.
//
// This file only finds and downloads the data. What the data means (text scripts, pictures)
// is decided by thcrap-bake.js, per game.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.Dock ||= {}).thcrapRepos = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const DEFAULT_PATCH = 'thpatch/lang_en';
  const BASE = 'thcrap/repos/';
  const MAX_PATCHES = 16;
  const PARALLEL = 8;

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
  function parseJson(bytes) {
    let text = decoder ? decoder.decode(bytes) : Buffer.from(bytes).toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  }

  // Runs `worker` over `items`, a few at a time.
  async function pool(items, worker) {
    let next = 0;
    const lanes = [];
    for (let i = 0; i < Math.min(PARALLEL, items.length); i++) {
      lanes.push((async () => {
        while (next < items.length) { const item = items[next++]; await worker(item); }
      })());
    }
    await Promise.all(lanes);
  }

  // load({ fetchBytes, game, patch, log })
  //   fetchBytes(url, crc) -> Uint8Array, or null when the file is not there; crc is what files.js says (none for
  //                   patch.js and files.js themselves)
  //   game            'th06'
  //   patch           'thpatch/lang_en' (the language patch; its dependencies are found from patch.js)
  // Returns null when the patch could not be fetched at all, otherwise
  //   { stack, patches, images, scripts, report }
  //   patches  { 'msg1.dat': <parsed jdiff>, ... }      (names without .jdiff)
  //   images   { 'front.png': Uint8Array, ... }          (pictures and .anm files, lower case, with their folder)
  //   scripts  names of .js data files that exist for the game but are not applied yet
  async function load({ fetchBytes, game, patch = DEFAULT_PATCH, log = () => {}, base = BASE }) {
    const started = Date.now();
    const meta = new Map(); // patch id -> parsed patch.js
    const order = [];
    const visiting = new Set();

    async function visit(id, owner) {
      if (!id.includes('/')) id = `${owner}/${id}`; // a bare name means "same author as the patch that asked"
      if (meta.has(id) || visiting.has(id)) return;
      if (order.length >= MAX_PATCHES) return;
      visiting.add(id);
      const raw = await fetchBytes(`${base}${id}/patch.js`);
      if (!raw) { meta.set(id, null); visiting.delete(id); return; }
      let info;
      try { info = parseJson(raw); } catch (error) { log(`Patch ${id}: patch.js is not valid JSON (${error.message}); skipped.`); meta.set(id, null); visiting.delete(id); return; }
      meta.set(id, info);
      for (const dep of Array.isArray(info.dependencies) ? info.dependencies : []) await visit(String(dep), id.split('/')[0]);
      order.push(id);
      visiting.delete(id);
    }

    await visit(patch, patch.split('/')[0]);
    if (!meta.get(patch)) return null;

    const missing = [...meta].filter(([, info]) => !info).map(([id]) => id);
    if (missing.length) log(`Could not be fetched, skipped: ${missing.join(', ')}.`);

    // The stack, lowest first. Each patch's files.js lists what it has.
    const chosen = new Map(); // 'name under the game folder' -> { patch, crc }
    const prefix = `${game}/`;
    const lists = await Promise.all(order.map((id) => fetchBytes(`${base}${id}/files.js`)));
    for (const [index, id] of order.entries()) {
      const raw = lists[index];
      if (!raw) { log(`Patch ${id} has no files.js, so its files cannot be listed; skipped.`); continue; }
      let list;
      try { list = parseJson(raw); } catch (error) { log(`Patch ${id}: files.js is not valid JSON (${error.message}); skipped.`); continue; }
      for (const [path, crc] of Object.entries(list)) {
        if (!path.startsWith(prefix)) continue;
        const name = path.slice(prefix.length);
        if (name.includes('/') && !/\.png$/i.test(name)) continue; // other files in folders are of no use here
        if (crc === null) { chosen.delete(name); continue; } // thcrap lists a deleted file as null
        chosen.set(name, { patch: id, crc });
      }
    }

    const patches = {};
    const images = {};
    const scripts = [];
    const bad = [];
    const crcDiffers = [];
    const jobs = [];
    for (const [name, entry] of chosen) {
      const lower = name.toLowerCase();
      if (/\.jdiff$/.test(lower) || /\.(png|jpg|jpeg|anm)$/.test(lower)) jobs.push({ name, lower, entry });
      else if (/\.js$/.test(lower)) scripts.push(name);
    }

    await pool(jobs, async ({ name, lower, entry }) => {
      const bytes = await fetchBytes(`${base}${entry.patch}/${game}/${name}`, entry.crc);
      if (!bytes) { bad.push(name); return; }
      if (crc32(bytes) !== entry.crc) crcDiffers.push(name);
      if (/\.jdiff$/.test(lower)) {
        try { patches[name.replace(/\.jdiff$/i, '')] = parseJson(bytes); } catch { bad.push(name); }
      } else {
        images[lower] = bytes;
      }
    });

    const report = {
      stack: order, files: Object.keys(patches).length + Object.keys(images).length,
      texts: Object.keys(patches).length, pictures: Object.keys(images).length,
      scripts: scripts.sort(), unreadable: bad.sort(), crcDiffers: crcDiffers.sort(),
      ms: Date.now() - started,
    };
    log(`thcrap patch stack for ${game}: ${order.join(' > ')}; ${report.texts} text files and ${report.pictures} picture files found (${report.ms} ms).`);
    if (bad.length) log(`Listed in files.js but missing or broken: ${report.unreadable.join(', ')}.`);
    if (crcDiffers.length) log(`Differs from the CRC in files.js (partly uploaded or edited?): ${report.crcDiffers.join(', ')}.`);
    if (scripts.length) log(`Script data not applied yet (needs thcrap's in-game hooks): ${report.scripts.join(', ')}.`);
    return { stack: order, patches, images, scripts: report.scripts, report };
  }

  return { load, crc32, DEFAULT_PATCH };
}));
