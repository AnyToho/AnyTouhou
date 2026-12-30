// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// The local game library: IndexedDB on this device only. Nothing is sent anywhere.
//
//   installs  id -> manifest ({ state: 'staging' | 'ready', files, ... })
//   chunks    [id, fileIndex, chunkIndex] -> ArrayBuffer   (the installed files)
//   changes   [id, path] -> what the game changed since installing (saves etc.)
//   meta      'current' -> id of the install to launch
//
// Installed files are never edited. A new install only becomes current in one
// transaction, after it has been verified.
(() => {
  'use strict';
  const Dock = (globalThis.Dock ||= {});

  function createLibrary(name = 'anytouhou-library') {
    let opening = null;

    function open() {
      opening ||= new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('installs', { keyPath: 'id' });
          db.createObjectStore('chunks');
          db.createObjectStore('changes');
          db.createObjectStore('meta');
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); opening = null; };
          db.onclose = () => { opening = null; };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('The game library is blocked by another tab.'));
      }).catch((error) => { opening = null; throw error; });
      return opening;
    }

    // Runs work(stores, result) in one transaction; resolves only once committed.
    async function transact(stores, mode, work, retried = false) {
      const db = await open();
      let transaction;
      try {
        transaction = db.transaction(stores, mode, { durability: mode === 'readwrite' ? 'strict' : 'default' });
      } catch (error) {
        if (retried) throw error;
        opening = null; // browsers can drop the connection while in the background
        return transact(stores, mode, work, true);
      }
      return new Promise((resolve, reject) => {
        const result = { value: undefined, error: null };
        transaction.oncomplete = () => resolve(result.value);
        transaction.onabort = () => reject(result.error || transaction.error || new Error('The storage transaction was aborted.'));
        try {
          work(Object.fromEntries(stores.map((s) => [s, transaction.objectStore(s)])), result);
        } catch (error) {
          result.error = error;
          transaction.abort();
        }
      });
    }

    const get = (store, key) => transact([store], 'readonly', (s, result) => {
      const request = s[store].get(key);
      request.onsuccess = () => { result.value = request.result; };
    });

    // All keys [id, ...]: an empty array sorts after every string and number.
    const rangeOf = (id) => IDBKeyRange.bound([id], [id, []]);

    const library = {
      name,
      getInstall: (id) => get('installs', id),
      putInstall: (manifest) => transact(['installs'], 'readwrite', (s) => { s.installs.put(manifest); }),

      async current() {
        const id = await get('meta', 'current');
        if (!id) return null;
        const manifest = await get('installs', id);
        return manifest?.state === 'ready' ? manifest : null;
      },

      putChunk: (id, file, chunk, buffer) => transact(['chunks'], 'readwrite', (s) => { s.chunks.put(buffer, [id, file, chunk]); }),
      getChunk: (id, file, chunk) => get('chunks', [id, file, chunk]),

      // The one step that switches games. Resolves with the previous install's id.
      commit: (manifest) => transact(['installs', 'meta'], 'readwrite', (s, result) => {
        const request = s.meta.get('current');
        request.onsuccess = () => {
          result.value = request.result || null;
          s.installs.put({ ...manifest, state: 'ready' });
          s.meta.put(manifest.id, 'current');
        };
      }),

      remove: (id) => transact(['installs', 'chunks', 'changes'], 'readwrite', (s) => {
        s.chunks.delete(rangeOf(id));
        s.changes.delete(rangeOf(id));
        s.installs.delete(id);
      }),

      // Removes the files of a game but keeps its saves. One transaction, so an interruption leaves either the
      // whole game or all of its saves. changes: [[path, record]] to add, saves that so far were only in the files.
      // drop: paths among the saves that belong to the game after all.
      keepSavesOnly: (id, changes, drop = []) => transact(['installs', 'chunks', 'changes'], 'readwrite', (s, result) => {
        const request = s.installs.get(id);
        request.onsuccess = () => {
          if (!request.result) {
            result.error = new Error('This install was removed (another tab?).');
            s.installs.transaction.abort();
            return;
          }
          for (const [path, record] of changes) s.changes.put(record, [id, path]);
          for (const path of drop) s.changes.delete([id, path]);
          s.installs.put({ ...request.result, savesOnly: true });
          s.chunks.delete(rangeOf(id));
        };
      }),

      // Removes unfinished and replaced installs. Only call while holding the lock.
      async cleanup() {
        const keep = await get('meta', 'current');
        const ids = await transact(['installs'], 'readonly', (s, result) => {
          const request = s.installs.getAllKeys();
          request.onsuccess = () => { result.value = request.result; };
        });
        const stale = ids.filter((id) => id !== keep);
        for (const id of stale) await library.remove(id);
        return stale;
      },

      countChunks: (id) => transact(['chunks'], 'readonly', (s, result) => {
        const request = s.chunks.count(rangeOf(id));
        request.onsuccess = () => { result.value = request.result; };
      }),

      changePaths: (id) => transact(['changes'], 'readonly', (s, result) => {
        const request = s.changes.getAllKeys(rangeOf(id));
        request.onsuccess = () => { result.value = request.result.map((key) => key[1]); };
      }),
      getChange: (id, path) => get('changes', [id, path]),

      // changes: [[path, record]]. Fails if the install no longer exists.
      saveChanges: (id, changes) => transact(['installs', 'changes'], 'readwrite', (s, result) => {
        const request = s.installs.getKey(id);
        request.onsuccess = () => {
          if (request.result === undefined) {
            result.error = new Error('This install was removed (another tab?). The save was not stored.');
            s.changes.transaction.abort();
            return;
          }
          for (const [path, record] of changes) s.changes.put(record, [id, path]);
        };
      }),

      async destroy() {
        if (opening) (await opening).close();
        opening = null;
        await deleteDatabase(name);
      },
    };
    return library;
  }

  function deleteDatabase(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Close other tabs with this site, then try again.'));
    });
  }

  // ---------- Games saved by the previous version (inside the IDBFS game drive) ----------

  const LEGACY_DB = '/d_drive-game';
  const LEGACY_STORE = 'FILE_DATA';

  // Opens without creating. Resolves null if there is no such database.
  function openLegacy() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(LEGACY_DB);
      let missing = false;
      request.onupgradeneeded = () => { missing = true; request.transaction.abort(); };
      request.onsuccess = () => {
        if (request.result.objectStoreNames.contains(LEGACY_STORE)) resolve(request.result);
        else { request.result.close(); resolve(null); }
      };
      request.onerror = (event) => {
        event.preventDefault();
        if (missing) resolve(null);
        else reject(request.error);
      };
    });
  }

  function legacyGet(db, key) {
    return new Promise((resolve, reject) => {
      const request = db.transaction(LEGACY_STORE).objectStore(LEGACY_STORE).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // Presents the old save as an archive, so the normal installer can copy and verify
  // it. It includes the game's own save files, so those carry over.
  async function openLegacySave() {
    const db = await openLegacy();
    if (!db) return null;
    const marker = await legacyGet(db, `${LEGACY_DB}/.dock-install.json`);
    if (!marker?.contents) { db.close(); return null; }
    const { name } = JSON.parse(new TextDecoder().decode(marker.contents));
    const keys = await new Promise((resolve, reject) => {
      const request = db.transaction(LEGACY_STORE).objectStore(LEGACY_STORE).getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const prefix = `${LEGACY_DB}/game/`;
    const files = [];
    const dirs = [];
    for (const key of keys) {
      if (!String(key).startsWith(prefix)) continue;
      const record = await legacyGet(db, key); // one at a time; only the size is kept
      const path = key.slice(prefix.length);
      if (!record.contents) { dirs.push(path); continue; }
      files.push({
        path, size: record.contents.length, packedSize: record.contents.length, method: null, crc: null,
        async *chunks() {
          const bytes = (await legacyGet(db, key)).contents;
          for (let at = 0; at < bytes.length; at += 262144) yield bytes.subarray(at, at + 262144);
        },
      });
    }
    return {
      name,
      archive: { kind: 'migration', files, dirs, warnings: [], async validate() {} },
      close: () => db.close(),
    };
  }

  async function hasLegacySave() {
    const db = await openLegacy();
    if (!db) return null;
    try {
      const marker = await legacyGet(db, `${LEGACY_DB}/.dock-install.json`);
      return marker?.contents ? JSON.parse(new TextDecoder().decode(marker.contents)).name : null;
    } finally {
      db.close();
    }
  }

  Dock.storage = { createLibrary, deleteDatabase, openLegacySave, hasLegacySave, LEGACY_DB };
})();
