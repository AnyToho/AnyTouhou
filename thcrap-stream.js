// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// ?patch=stream: gets the English patch from the Touhou Patch Center's own servers instead of from this site, the way
// thcrap does on a PC: files.js lists every file with its CRC-32, and a file is asked for with that CRC in its address,
// so the server's CDN gives the right version. This site then holds none of those files itself.
//
// Files are kept in this browser, so only changed ones are downloaded again. When the servers cannot be reached, the
// kept files are used; a text that is not kept comes from the older copy on this site.
// thcrap-repos.js decides which files are needed, thcrap-bake.js puts them into the game.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.Dock ||= {}).thcrapStream = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const BASE = 'thcrap/repos/'; // the addresses thcrap-repos.js asks for start with this
  const SERVERS = { // patch author -> where that author's patches are (from "servers" in their patch.js)
    thpatch: ['https://srv.thpatch.net/'],
    nmlgc: ['https://mirrors.thpatch.net/nmlgc/', 'https://thcrap.nmlgc.net/repos/nmlgc/'],
  };
  const TIMEOUT_MS = 10000;
  const MAX_BYTES = 16 * 1048576; // the biggest Touhou 6 file is far below 1 MB

  // The kept files: one record per game, { files: { address: { crc, bytes } } }.
  function browserStore() {
    const run = (mode, operation) => new Promise((resolve, reject) => {
      const open = indexedDB.open('anytouhou-patches', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('games');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction('games', mode);
        const request = operation(transaction.objectStore('games'));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error || new Error('write failed')); };
      };
    });
    return { get: (key) => run('readonly', (s) => s.get(key)), put: (key, value) => run('readwrite', (s) => s.put(value, key)) };
  }

  // create({ game, crc32, fetchLocal, log }) -> { fetchBytes(address, crc), finish() }
  //   fetchLocal(address) -> the same file from this site, or null
  async function create({ game, crc32, fetchLocal, log = () => {}, store = browserStore(), fetcher = (...a) => fetch(...a), timeoutMs = TIMEOUT_MS }) {
    let kept = {};
    try { kept = (await store.get(game))?.files || {}; } catch (error) { log(`Kept patch files could not be read (${error?.message || error}).`); }
    const used = {};
    const dead = new Set(); // servers that did not answer in this start
    const count = { downloaded: 0, bytes: 0, kept: 0, old: 0, site: 0, wrong: 0 };
    let changed = false;

    async function download(url, listed) {
      const server = new URL(url).origin;
      if (dead.has(server)) return null;
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), timeoutMs);
      try {
        // Without a CRC (patch.js, files.js) the browser asks the server whether its copy is still current. The servers
        // allow browsers to keep files for ten years, so without that an update would never be seen.
        const reply = await fetcher(url, { mode: 'cors', credentials: 'omit', cache: listed ? 'no-store' : 'no-cache', signal: stop.signal });
        if (!reply.ok) { if (reply.status >= 500 || reply.status === 429) dead.add(server); return null; }
        if (Number(reply.headers.get('content-length')) > MAX_BYTES) return null;
        const bytes = new Uint8Array(await reply.arrayBuffer());
        return bytes.length <= MAX_BYTES ? bytes : null;
      } catch (error) {
        if (!dead.has(server)) log(`${server} does not answer (${stop.signal.aborted ? `nothing within ${timeoutMs / 1000} s` : error?.message || error}).`);
        dead.add(server);
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    async function fetchBytes(address, crc) {
      const listed = crc !== undefined;
      const path = address.slice(BASE.length);
      const author = path.split('/')[0];
      const own = Object.prototype.hasOwnProperty.call(kept, path) ? kept[path] : null;
      if (listed && own && own.crc === crc) { used[path] = own; count.kept++; return own.bytes; }
      const query = listed ? `?crc32=${(crc >>> 0).toString(16).padStart(8, '0')}` : '';
      const rest = path.slice(author.length + 1).split('/').map(encodeURIComponent).join('/');
      for (const server of Object.prototype.hasOwnProperty.call(SERVERS, author) ? SERVERS[author] : []) {
        const bytes = await download(`${server}${rest}${query}`, listed);
        if (!bytes) continue;
        const is = crc32(bytes);
        if (listed && is !== crc) { count.wrong++; continue; } // thcrap does not take such a file either
        if (listed) { count.downloaded++; count.bytes += bytes.length; }
        if (!own || own.crc !== is) changed = true;
        used[path] = { crc: is, bytes };
        return bytes;
      }
      if (own) { used[path] = own; count.old++; return own.bytes; }
      if (listed && !/\.jdiff$/i.test(path)) return null; // this site has no pictures or layout files
      const local = await fetchLocal(address);
      if (local) count.site++;
      return local;
    }

    // Keeps this start's files for the next one, and drops those the patch no longer has.
    async function finish() {
      const mb = (n) => (n / 1e6).toFixed(2);
      log(`Patch Center files: ${count.downloaded} downloaded (${mb(count.bytes)} MB), ${count.kept} already here and current${count.old ? `, ${count.old} older ones used because the server did not give them` : ''}${count.site ? `, ${count.site} from this site's own copy` : ''}${count.wrong ? `, ${count.wrong} refused (wrong checksum)` : ''}.`);
      if (!changed && Object.keys(used).length === Object.keys(kept).length) return;
      if (dead.size) for (const [path, file] of Object.entries(kept)) used[path] ||= file; // do not forget anything while a server is away
      try { await store.put(game, { files: used }); } catch (error) { log(`Patch files could not be kept for the next start (${error?.message || error}).`); }
    }

    return { fetchBytes, finish, count };
  }

  return { create, SERVERS };
}));
