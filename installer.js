// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Coordinates installing, loading into the emulator drive, and saving the game's
// changes back. Needs archive.js, games.js and storage.js. No page elements here.
(() => {
  'use strict';
  const Dock = (globalThis.Dock ||= {});

  const CHUNK = 4 * 1024 * 1024; // the most of one file held while installing
  const JOURNAL_KEY = 'anytouhou-install-journal';

  const PHASES = {
    reading: 'Reading the archive',
    validating: 'Validating its contents',
    extracting: 'Extracting files',
    writing: 'Writing to storage',
    verifying: 'Verifying the stored copy',
    finalizing: 'Finalizing the installation',
    loading: 'Loading the game into the emulator',
    starting: 'Starting the emulator',
  };

  const now = () => performance.now();
  const checkAbort = (signal) => {
    if (signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');
  };

  // Frees a temporary buffer at once where the browser supports it, instead of
  // waiting for garbage collection. Only for a view that covers its whole buffer,
  // which nothing else may use afterwards.
  function release(bytes) {
    const buffer = bytes?.buffer ?? bytes;
    if (typeof buffer?.transfer !== 'function') return;
    if (bytes !== buffer && (bytes.byteOffset !== 0 || bytes.byteLength !== buffer.byteLength)) return;
    try { buffer.transfer(0); } catch { /* not detachable */ }
  }

  // Lets the browser breathe (and collect garbage) between files.
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

  // ---------- Journal ----------
  // localStorage writes are immediate, so after a tab crash the journal says what
  // was happening. It cannot say why the tab stopped.

  const journal = {
    write(data) {
      try { localStorage.setItem(JOURNAL_KEY, JSON.stringify({ ...data, updatedAt: new Date().toISOString() })); } catch { /* ignore */ }
    },
    read() {
      try { return JSON.parse(localStorage.getItem(JOURNAL_KEY)); } catch { return null; }
    },
    clear() {
      try { localStorage.removeItem(JOURNAL_KEY); } catch { /* ignore */ }
    },
  };

  // Keeps the current state for the screen, the journal and the final report.
  function createTracker(kind, sourceName, onProgress) {
    const state = {
      kind, source: sourceName, state: 'running', phase: 'reading', index: 0, total: 0, file: null,
      packedSize: null, size: null, method: null, fileBytes: 0, bytesDone: 0, totalBytes: 0,
      startedAt: new Date().toISOString(),
    };
    const report = { ...state, userAgent: globalThis.navigator?.userAgent, phaseMs: {}, files: [], error: null };
    let phaseStarted = now();
    let lastWrite = 0;
    return {
      state,
      report,
      update(changes, force = false) {
        if (changes.phase && changes.phase !== state.phase) {
          report.phaseMs[state.phase] = Math.round((report.phaseMs[state.phase] || 0) + now() - phaseStarted);
          phaseStarted = now();
          force = true;
        }
        Object.assign(state, changes);
        // Always written before a file starts; otherwise at most 4 times a second.
        if (force || now() - lastWrite > 250) {
          journal.write(state);
          lastWrite = now();
        }
        onProgress?.(state);
      },
      finish(outcome, error) {
        report.phaseMs[state.phase] = Math.round((report.phaseMs[state.phase] || 0) + now() - phaseStarted);
        Object.assign(report, state, { state: outcome, finishedAt: new Date().toISOString(), phaseMs: report.phaseMs });
        if (error) {
          report.error = { name: error.name, message: error.message, phase: state.phase, stage: error.stage || null, file: error.entry || state.file };
        }
      },
    };
  }

  // Quota errors have no useful message of their own.
  function explain(error) {
    if (error?.name === 'QuotaExceededError') {
      const better = new Error('The browser refused to store more data (storage quota reached). '
        + 'Free up some space on this device, then try again.');
      better.name = error.name;
      return better;
    }
    return error;
  }

  // ---------- Another copy of an installed game ----------

  const { SAVE_FILE } = Dock.games;
  const PROGRAM_FILE = /\.(exe|dll|bat)$/i;

  // True when the installed copy holds exactly these files and none of its stored pieces is missing.
  async function isSameCopy(library, manifest, archive, signal) {
    if (manifest.files.length !== archive.files.length) return false;
    const installed = new Map(manifest.files.map((file) => [file.path, file]));
    if (!archive.files.every((entry) => installed.get(entry.path)?.size === entry.size)) return false;
    const pieces = manifest.files.reduce((sum, file) => sum + file.chunks, 0);
    if (await library.countChunks(manifest.id) !== pieces) return false;
    for (const entry of archive.files) {
      let crc = entry.crc;
      if (crc === null) { // files from a folder carry no checksum
        crc = 0;
        for await (const piece of entry.chunks({ signal, timing: {} })) crc = Dock.archive.crc32(piece, crc);
      }
      if (crc !== installed.get(entry.path).crc) return false;
    }
    return true;
  }

  // Copies what the game saved in `from` to the new, not yet current install `to`, and reads it back.
  // Throws if anything cannot be copied, so the old copy is never removed with saves still in it.
  async function carrySaves(library, from, to, onMessage) {
    // The folder a game was really played in: the chosen one, if there was a choice (see choose in games.js).
    const rootsOf = (install) => ({
      ...Dock.games.identify(install.files).roots,
      ...Object.fromEntries((install.game?.views || []).map((view) => [view.profileId, view.root])),
    });
    const newRoots = rootsOf(to);
    const pairs = Object.entries(rootsOf(from)) // [old folder, new folder] of each game
      .filter(([game]) => game in newRoots).map(([game, root]) => [root, newRoots[game]])
      .sort((a, b) => b[0].length - a[0].length);
    const move = (path) => { // the two copies may sit in differently named folders
      const pair = pairs.find(([oldRoot]) => !oldRoot || path === oldRoot || path.startsWith(`${oldRoot}/`));
      if (!pair) return path;
      const rest = pair[0] ? path.slice(pair[0].length + 1) : path;
      return [pair[1], rest].filter(Boolean).join('/');
    };
    const sameName = new Map([...to.files.map((file) => file.path), ...to.dirs].map((path) => [path.toLowerCase(), path]));
    const target = (path) => { const moved = move(path); return sameName.get(moved.toLowerCase()) || moved; };
    const inNew = new Set(to.files.map((file) => file.path));
    const changed = new Set(await library.changePaths(from.id));
    let count = 0;
    let instead = 0;
    const put = async (path, record) => {
      await library.saveChanges(to.id, [[path, record]]);
      if (record.data) {
        const back = await library.getChange(to.id, path);
        const a = new Uint8Array(record.data);
        const b = new Uint8Array(back?.data || new ArrayBuffer(0));
        if (a.length !== b.length || Dock.archive.crc32(a) !== Dock.archive.crc32(b)) throw new Error(`The saved file ${path} could not be copied.`);
        if (SAVE_FILE.test(path)) {
          count++;
          if (inNew.has(path)) instead++;
        }
      }
    };
    for (const path of changed) {
      if (PROGRAM_FILE.test(path)) continue; // programs come from the new copy
      const record = await library.getChange(from.id, path);
      if (!record || (record.deleted && !SAVE_FILE.test(path))) continue;
      await put(target(path), record);
    }
    // Saves that came with the old copy and were not changed since are progress too.
    for (const [index, file] of from.files.entries()) {
      if (changed.has(file.path) || !SAVE_FILE.test(file.path)) continue;
      const parts = [];
      for (let c = 0; c < file.chunks; c++) {
        const stored = await library.getChunk(from.id, index, c);
        if (stored) parts.push(stored);
      }
      if (parts.length !== file.chunks) { // already lost, so there is nothing to keep; it must not block the repair
        onMessage(`Storage had lost part of ${file.path}, so the one in the new files is used.`);
        continue;
      }
      await put(target(file.path), { data: await new Blob(parts).arrayBuffer() });
    }
    onMessage(`Kept ${count} score, replay and settings file(s) from the installed copy`
      + (instead ? `; ${instead} of them instead of the ones in the new files.` : '.'));
    return { count, instead };
  }

  // Removes a game's files from this device and keeps its saves (see ONE GAME in app.js). moveTo: put the saves in
  // that empty library instead of leaving them where they are. dropEmpty: forget a game that has no saves at all.
  // Resolves with 'saves', or 'nothing' if it was forgotten.
  // Only call while holding the lock. The manifest stays, because it says which game the saves belong to.
  async function freeGame({ library, manifest, moveTo = null, dropEmpty = false, onMessage = () => {} }) {
    const stored = await library.changePaths(manifest.id);
    const changed = new Set(stored);
    // Not the program: Touhou 6 is run from a copy that ends up here too. carrySaves leaves programs out as well.
    const programs = stored.filter((path) => PROGRAM_FILE.test(path));
    const paths = stored.filter((path) => !PROGRAM_FILE.test(path));
    const shipped = []; // saves that came in the zip and were not changed since are progress too
    for (const [index, file] of manifest.files.entries()) {
      if (changed.has(file.path) || !SAVE_FILE.test(file.path)) continue;
      const parts = [];
      for (let c = 0; c < file.chunks; c++) {
        const stored = await library.getChunk(manifest.id, index, c);
        if (stored) parts.push(stored);
      }
      const data = await new Blob(parts).arrayBuffer();
      if (Dock.archive.crc32(new Uint8Array(data)) !== file.crc) { onMessage(`Storage had lost part of ${file.path}.`); continue; }
      shipped.push([file.path, { data }]);
    }
    if (dropEmpty && !paths.length && !shipped.length) {
      await library.remove(manifest.id);
      return 'nothing';
    }
    if (!moveTo) {
      await library.keepSavesOnly(manifest.id, shipped, programs);
      return 'saves';
    }
    await moveTo.putInstall({ ...manifest, state: 'staging', savesOnly: true });
    await moveTo.saveChanges(manifest.id, shipped);
    for (const path of paths) await moveTo.saveChanges(manifest.id, [[path, await library.getChange(manifest.id, path)]]);
    const copied = new Set(await moveTo.changePaths(manifest.id));
    for (const path of [...paths, ...shipped.map(([path]) => path)]) {
      const from = changed.has(path) ? await library.getChange(manifest.id, path) : shipped.find(([p]) => p === path)[1];
      const to = copied.has(path) ? await moveTo.getChange(manifest.id, path) : null;
      const same = to && Boolean(from.data) === Boolean(to.data) && Boolean(from.deleted) === Boolean(to.deleted)
        && (!from.data || (from.data.byteLength === to.data.byteLength
          && Dock.archive.crc32(new Uint8Array(from.data)) === Dock.archive.crc32(new Uint8Array(to.data))));
      if (!same) throw new Error(`The saved file ${path} could not be copied.`);
    }
    await moveTo.commit({ ...manifest, savesOnly: true });
    await library.remove(manifest.id);
    return 'saves';
  }

  // The bytes of one file of an installed game.
  async function readStored(library, manifest, file) {
    const index = manifest.files.findIndex((f) => f.path === file.path);
    const bytes = new Uint8Array(file.size);
    let at = 0;
    for (let c = 0; c < manifest.files[index].chunks; c++) {
      let stored = await library.getChunk(manifest.id, index, c);
      if (stored instanceof Blob) stored = await stored.arrayBuffer();
      if (!stored || at + stored.byteLength > file.size) break;
      bytes.set(new Uint8Array(stored), at);
      at += stored.byteLength;
    }
    if (at !== file.size || Dock.archive.crc32(bytes) !== manifest.files[index].crc) {
      throw Object.assign(new Error(`The stored game is damaged at ${file.path}. Install the zip again.`), { damaged: true });
    }
    return bytes;
  }

  async function readEntry(entry, signal) {
    const bytes = new Uint8Array(entry.size);
    let at = 0;
    for await (const piece of entry.chunks({ signal, timing: {} })) { bytes.set(piece, at); at += piece.length; }
    return bytes;
  }

  // How to play what is in an archive that is about to be installed, or in an installed copy. A copy installed
  // before this existed keeps the folder it was played in.
  const viewsOfArchive = async (archive, signal) => Dock.games.choose(archive.files,
    await Dock.games.fingerprint(archive.files, (entry) => readEntry(entry, signal)));
  const viewsOfInstall = async (library, manifest) => manifest.game?.views || Dock.games.choose(manifest.files,
    await Dock.games.fingerprint(manifest.files, (file) => readStored(library, manifest, file)), Dock.games.identify(manifest.files).roots);

  // ---------- Install ----------

  // filesOnDisk: { minSize }: big files are stored the way loadIntoDrive needs them (see blobsOf), so that the first
  // launch does not have to write them all again while the emulator fills the memory.
  // options: library, archive, name, signal, onProgress(state), onMessage(text),
  //          confirm(question) -> boolean, trusted (migration of an existing save)
  //          chooseLibrary(files) -> { library, existing, repair }: where this game belongs, and the copy already
  //          installed there. The same copy is not installed again; another copy takes over its saves.
  async function install({ library, archive: openArchive, name, signal, onProgress, onMessage = () => {}, confirm, trusted = false, chooseLibrary = null, findOriginal = false, filesOnDisk = null, canMakeRoom = null }) {
    const tracker = createTracker('install', name, onProgress);
    let id = null;
    try {
      tracker.update({ phase: 'reading' }, true);
      const archive = await openArchive();
      checkAbort(signal);

      tracker.update({ phase: 'validating', total: archive.files.length }, true);
      await archive.validate({
        signal,
        onProgress: (index, total, file) => tracker.update({ index: index + 1, total, file }),
      });
      for (const warning of archive.warnings) onMessage(warning);
      const totalBytes = archive.files.reduce((sum, f) => sum + f.size, 0);
      tracker.update({ totalBytes, index: 0, file: null }, true);
      onMessage(`${archive.files.length} files, ${totalBytes} bytes when unpacked`
        + (archive.nameEncoding ? `; unmarked filenames read as ${archive.nameEncoding}` : '')
        + (archive.zip64 ? '; ZIP64' : ''));

      const programs = archive.files.filter((f) => /\.(exe|bat)$/i.test(f.path));
      if (!programs.length) throw new Error('No .exe or .bat file was found.');

      const detection = Dock.games.detect(archive.files);
      let summary = Dock.games.describe(detection);
      onMessage(summary);
      for (const note of detection.notes) onMessage(note);
      let best = detection.best;
      let views = [];
      if (findOriginal) {
        views = await viewsOfArchive(archive, signal);
        if (views.length) {
          best = { ...views[0], status: 'complete', program: views[0].run };
          summary = `${best.title}. ${Dock.games.explain(best)}`;
          for (const view of views) onMessage(`${view.title}: ${view.run}. ${Dock.games.explain(view)}`);
        }
      }
      let existing = null;
      if (chooseLibrary) {
        const place = await chooseLibrary(archive.files);
        library = place.library;
        existing = place.existing;
        if (existing && !existing.savesOnly && !place.repair && await isSameCopy(library, existing, archive, signal)) {
          onMessage('This copy is already installed; its saves are used.');
          tracker.finish('done');
          journal.clear();
          return { manifest: existing, report: tracker.report, already: true };
        }
        if (existing && !existing.savesOnly && views.length && views[0].kind !== 'original') {
          const now = (await viewsOfInstall(library, existing)).find((view) => view.profileId === views[0].profileId);
          if (now?.kind === 'original' && !(await confirm(`The original ${now.title} is already on this device. The new files have no original program. ${Dock.games.explain(views[0])}\n\nReplace the original with them? Your scores are kept either way.`))) {
            throw new DOMException('Cancelled.', 'AbortError');
          }
        }
        if (existing?.game?.status === 'complete' && best?.status !== 'complete') {
          throw new Error(existing.savesOnly
            ? `${summary} Your scores and replays of this game are kept. Choose a complete .zip of it to play.`
            : `${summary} The complete copy that is already installed was kept. Press Launch without choosing files to play it.`);
        }
      }
      if (!trusted && best && best.status !== 'complete' && !(await confirm(`${summary}\n\nInstall it anyway?`))) {
        throw new DOMException('Cancelled.', 'AbortError');
      }

      // Browsers only estimate storage, so a shortfall asks instead of refusing.
      const estimate = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
      if (estimate?.quota) {
        const free = estimate.quota - (estimate.usage || 0);
        onMessage(`Browser storage estimate: ${free} bytes free; this install needs about ${totalBytes}.`);
        if (free < totalBytes && (await canMakeRoom?.())) throw new DOMException('Not enough free storage.', 'QuotaExceededError');
        if (free < totalBytes && !(await confirm('The browser estimates there is not enough storage for this game'
            + `${canMakeRoom ? '' : ' (the old one is kept until the new one is verified)'}.\n\nTry anyway?`))) {
          throw new DOMException('Cancelled.', 'AbortError');
        }
      }
      // Ask the browser not to evict the library. It may say no; don't wait long.
      globalThis.navigator?.storage?.persist?.()
        .then((ok) => onMessage(`Persistent storage ${ok ? 'granted' : 'not granted'}.`)).catch(() => {});

      id = `install-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const manifest = {
        id, name, state: 'staging', createdAt: new Date().toISOString(), totalBytes,
        chunkSize: CHUNK, dirs: archive.dirs, files: [], game: null,
        programs: programs.map((f) => f.path),
      };
      await library.putInstall(manifest);

      let buffer = new Uint8Array(CHUNK);
      let asBlobs = Boolean(filesOnDisk && supportsSyncBlob());
      for (const [index, entry] of archive.files.entries()) {
        checkAbort(signal);
        const record = {
          index: index + 1, name: entry.path, compressedSize: entry.packedSize, size: entry.size,
          method: entry.method, completed: false, ms: {},
        };
        tracker.report.files.push(record);
        tracker.update({
          phase: 'extracting', index: index + 1, file: entry.path,
          packedSize: entry.packedSize, size: entry.size, method: entry.method, fileBytes: 0,
        }, true);

        const timing = {};
        let used = 0;
        let chunks = 0;
        let written = 0;
        let crc = 0;
        const flush = async () => {
          if (!used) return;
          tracker.update({ phase: 'writing' });
          const started = now();
          // slice() copies exactly what is used; storing a view would store all 4 MB.
          if (asBlobs && isLazyCandidate(entry, filesOnDisk)) {
            try {
              await library.putChunk(id, index, chunks, new Blob([buffer.subarray(0, used)]));
            } catch (error) {
              if (error?.name === 'QuotaExceededError') throw error;
              asBlobs = false; // this browser cannot store Blobs: store it the plain way
              onMessage(`Big files are stored the plain way (${error?.message || error}).`);
            }
          }
          if (!asBlobs || !isLazyCandidate(entry, filesOnDisk)) {
            const copy = buffer.buffer.slice(0, used);
            await library.putChunk(id, index, chunks, copy);
            release(copy); // IndexedDB took its own copy
          }
          timing.write = (timing.write || 0) + now() - started;
          chunks++;
          used = 0;
          tracker.update({ phase: 'extracting' });
        };
        try {
          for await (const piece of entry.chunks({ signal, timing })) {
            if (entry.crc === null) crc = Dock.archive.crc32(piece, crc);
            for (let at = 0; at < piece.length;) {
              const take = Math.min(CHUNK - used, piece.length - at);
              buffer.set(piece.subarray(at, at + take), used);
              used += take;
              at += take;
              if (used === CHUNK) await flush();
            }
            const length = piece.length;
            written += length;
            release(piece);
            tracker.update({ fileBytes: written, bytesDone: tracker.state.bytesDone + length });
          }
          await flush();
          if (written !== entry.size) throw new Error(`The file changed size while being copied: ${entry.path}`);
        } catch (error) {
          error.entry ||= entry.path;
          throw error;
        } finally {
          for (const [key, value] of Object.entries(timing)) record.ms[key] = Math.round(value);
        }
        record.completed = true;
        await breathe();
        manifest.files.push({ path: entry.path, size: entry.size, crc: entry.crc ?? crc, chunks });
      }
      buffer = null;

      // Read everything back before trusting it.
      tracker.update({ phase: 'verifying', bytesDone: 0 }, true);
      const mainProgram = best?.program || null;
      for (const [index, file] of manifest.files.entries()) {
        tracker.update({ index: index + 1, file: file.path, size: file.size, fileBytes: 0 }, true);
        const started = now();
        let size = 0;
        let crc = 0;
        for (let c = 0; c < file.chunks; c++) {
          checkAbort(signal);
          let stored = await library.getChunk(id, index, c);
          if (stored instanceof Blob) stored = await stored.arrayBuffer();
          if (!stored) throw Object.assign(new Error(`Storage lost part of ${file.path}.`), { entry: file.path });
          const bytes = new Uint8Array(stored);
          if (c === 0 && file.path === mainProgram && !(bytes[0] === 0x4d && bytes[1] === 0x5a)) {
            throw Object.assign(new Error(`${file.path} is not a Windows program.`), { entry: file.path });
          }
          crc = Dock.archive.crc32(bytes, crc);
          const length = bytes.length;
          size += length;
          release(bytes);
          tracker.update({ fileBytes: size, bytesDone: tracker.state.bytesDone + length });
        }
        if (size !== file.size || crc !== file.crc) {
          throw Object.assign(new Error(`The stored copy of ${file.path} does not match. Storage may be failing.`), { entry: file.path });
        }
        tracker.report.files[index].ms.verify = Math.round(now() - started);
      }

      checkAbort(signal);
      tracker.update({ phase: 'finalizing', file: null }, true);
      manifest.game = best && {
        profileId: best.profileId, title: best.title, status: best.status,
        root: best.root, program: best.program, variant: best.variant,
        ...(views.length ? { views } : {}),
      };
      const kept = existing ? await carrySaves(library, existing, manifest, onMessage) : null;
      const previous = await library.commit(manifest); // from here on the new game is current
      tracker.finish('done');
      journal.clear();
      if (previous && previous !== id) {
        await library.remove(previous).catch((error) => onMessage(`The old game will be removed later: ${error.message}`));
      }
      return { manifest: { ...manifest, state: 'ready' }, report: tracker.report, kept };
    } catch (raw) {
      const error = explain(raw);
      const cancelled = error.name === 'AbortError';
      tracker.finish(cancelled ? 'cancelled' : 'failed', cancelled ? null : error);
      if (id) await library.remove(id).catch((e) => onMessage(`Cleanup will be retried on the next visit: ${e.message}`));
      journal.clear();
      error.report = tracker.report;
      error.phase = tracker.state.phase;
      throw error;
    }
  }

  // ---------- Lazy files ----------
  // The game's big files (for Touhou 6 the music is 300 MB) do not have to sit in memory. A lazy
  // file looks like a normal file to the emulator, but its bytes stay in browser storage as Blobs
  // and are read back in blocks when the game asks for them. A synchronous request on a small
  // piece of a stored Blob is fast (well under a millisecond per 64 KB on an iPad), so the game
  // never has to wait on anything slower than that, and the last few blocks are kept in a small
  // cache. Programs (.exe, .dll and so on) are always loaded normally.
  const LAZY_BLOCK = 512 * 1024; // must divide CHUNK
  const NEVER_LAZY = /\.(exe|dll|sys|drv|ocx|cpl|so|bat|cmd|msi|ini|cfg|reg)$/i;

  // Reads a piece of a Blob at once. This is what makes lazy files possible.
  function syncSlice(blob, start, end) {
    const url = URL.createObjectURL(blob.slice(start, end));
    try {
      const request = new XMLHttpRequest();
      request.open('GET', url, false);
      request.overrideMimeType('text/plain; charset=x-user-defined'); // one character per byte
      request.send();
      const text = request.responseText;
      if (text.length !== end - start) throw new Error(`short read (${text.length} of ${end - start})`);
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 255;
      return out;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function supportsSyncBlob() {
    try {
      const out = syncSlice(new Blob([new Uint8Array([1, 2, 3, 4])]), 1, 3);
      return out.length === 2 && out[0] === 2 && out[1] === 3;
    } catch {
      return false;
    }
  }

  const isLazyCandidate = (file, lazy) => file.size >= (lazy.minSize || LAZY_BLOCK) && !NEVER_LAZY.test(file.path);

  // Chunks were first stored as plain buffers. A buffer read back from storage is in memory, but a
  // stored Blob stays on disk, so each chunk of a lazy file is stored once more as a Blob.
  async function blobsOf(library, manifest, index, file, onConverted) {
    const blobs = [];
    for (let c = 0; c < file.chunks; c++) {
      let stored = await library.getChunk(manifest.id, index, c);
      if (!stored) throw Object.assign(new Error(`The stored game is damaged at ${file.path}. Install the zip again.`), { damaged: true });
      if (!(stored instanceof Blob)) {
        await library.putChunk(manifest.id, index, c, new Blob([stored]));
        release(stored);
        stored = await library.getChunk(manifest.id, index, c); // the stored copy, not the one made in memory
        onConverted();
        await breathe();
      }
      blobs.push(stored);
    }
    return blobs;
  }

  // The same for a game that was installed before the install did this. Run before the emulator is loaded, while there
  // is memory to spare. Goes on where it stopped if the page was closed in the middle.
  async function storeOnDisk({ library, manifest, filesOnDisk, onProgress }) {
    if (!supportsSyncBlob()) return 0;
    const todo = [];
    for (const [index, file] of manifest.files.entries()) {
      if (!isLazyCandidate(file, filesOnDisk)) continue;
      if (!(await library.getChunk(manifest.id, index, file.chunks - 1) instanceof Blob)) todo.push([index, file]); // done front to back
    }
    const total = todo.reduce((sum, [, file]) => sum + file.size, 0);
    let done = 0;
    for (const [index, file] of todo) {
      for (let c = 0; c < file.chunks; c++) {
        const stored = await library.getChunk(manifest.id, index, c);
        if (!stored) throw Object.assign(new Error(`The stored game is damaged at ${file.path}. Install the zip again.`), { damaged: true });
        const length = stored.size ?? stored.byteLength;
        if (!(stored instanceof Blob)) {
          await library.putChunk(manifest.id, index, c, new Blob([stored]));
          release(stored);
          await breathe();
        }
        done += length;
        onProgress(done, total);
      }
    }
    return total;
  }

  function createLazyFiles({ FS, manifest, cacheBytes = 32 * 1024 * 1024, log = () => {} }) {
    const chunkSize = manifest.chunkSize || CHUNK;
    const cache = new Map(); // "file:block" -> bytes, oldest first
    let cached = 0;
    let nextId = 1;
    const stats = {
      files: 0, totalBytes: 0, residentBytes: 0, reads: 0, hits: 0, blocks: 0, ahead: 0, predicted: 0, headHits: 0, readMs: 0, slowest: 0, failures: 0,
    };

    // Reading ahead. A block that is not cached costs a synchronous read, and while the emulator
    // is busy (JIT compiling on all cores) one such read can take hundreds of milliseconds, which
    // stops the game. Music and other streamed files are read front to back, so as soon as a file
    // is being read in order the next blocks are fetched in the background, which does not stop
    // anything, and by the time the game asks for them they are already in memory.
    const AHEAD = 2; // blocks (1 MB) fetched in advance inside a file being read in order
    const pending = new Set();
    // The first blocks of the files the game is likely to open next are pinned, so streaming the
    // current file does not push them out. Pins are few and small (HEAD_BLOCKS per file, at most
    // MAX_PINNED blocks), and count towards the same memory budget as everything else.
    const HEAD_BLOCKS = 2; // 1 MB at the start of a predicted file
    const NEXT_FILES = 2; // how many files ahead
    const MAX_PINNED = 6;
    const pinned = new Set();
    const remember = (key, data) => {
      if (cache.has(key)) return;
      cache.set(key, data);
      cached += data.length;
      for (const oldest of cache.keys()) {
        if (cached <= cacheBytes || cache.size <= 1) break;
        if (pinned.has(oldest) || oldest === key) continue;
        cached -= cache.get(oldest).length;
        cache.delete(oldest);
      }
      stats.residentBytes = cached;
    };
    const pin = (key) => {
      pinned.delete(key);
      pinned.add(key);
      while (pinned.size > MAX_PINNED) pinned.delete(pinned.values().next().value);
    };
    function fetchBlock(state, n, thenPin) {
      const start = n * LAZY_BLOCK;
      if (start >= state.size) return;
      const key = `${state.id}:${n}`;
      if (cache.has(key)) { if (thenPin) pin(key); return; }
      if (pending.has(key)) return;
      const c = Math.floor(start / chunkSize);
      const inside = start - c * chunkSize;
      const blob = state.blobs[c];
      pending.add(key);
      blob.slice(inside, Math.min(inside + LAZY_BLOCK, blob.size)).arrayBuffer().then((buffer) => {
        pending.delete(key);
        remember(key, new Uint8Array(buffer));
        if (thenPin) pin(key);
        stats.ahead++;
      }, () => { pending.delete(key); });
    }

    // Which files come next. The order in which the game opened its files last time is remembered
    // (per game, in this browser) and tried first; before that is known, the next files by name
    // in the same folder are used, which suits numbered music and data files.
    const byName = [];
    const files = new Map(); // full path -> state
    let sorted = false;
    let lastOpened = null;
    const seqKey = `dock-lazy-order:${manifest.id}`;
    let follows = {};
    try { follows = JSON.parse(localStorage.getItem(seqKey) || '{}') || {}; } catch { follows = {}; }
    let saveTimer = 0;
    function learn(from, to) {
      if (!from || from === to) return;
      const list = (follows[from] = (follows[from] || []).filter((x) => x !== to));
      list.unshift(to);
      list.length = Math.min(list.length, 3);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { try { localStorage.setItem(seqKey, JSON.stringify(follows)); } catch { /* full or blocked */ } }, 2000);
    }
    function predict(state) {
      if (!sorted) { byName.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })); sorted = true; }
      const out = [];
      for (const name of follows[state.full] || []) if (files.has(name) && name !== state.full && out.length < NEXT_FILES) out.push(name);
      const folder = state.full.slice(0, state.full.lastIndexOf('/') + 1);
      let at = byName.indexOf(state.full);
      for (let i = at + 1; i < byName.length && out.length < NEXT_FILES; i++) {
        if (byName[i].startsWith(folder) && !byName[i].slice(folder.length).includes('/') && !out.includes(byName[i])) out.push(byName[i]);
      }
      return out;
    }
    function opened(state) {
      if (lastOpened === state.full) return;
      learn(lastOpened, state.full);
      lastOpened = state.full;
      for (let n = 0; n < HEAD_BLOCKS; n++) fetchBlock(state, n, true); // this file's own start, in case it is not cached yet
      for (const name of predict(state)) {
        const next = files.get(name);
        stats.predicted++;
        for (let n = 0; n < HEAD_BLOCKS; n++) fetchBlock(next, n, true);
      }
    }

    function readAhead(state, b) {
      const last = state.last;
      state.last = b;
      if (!(b === 0 || last === b - 1 || last === b)) return; // random access, nothing to guess
      for (let n = b + 1; n <= b + AHEAD; n++) fetchBlock(state, n, false);
    }

    function block(state, b) {
      const key = `${state.id}:${b}`;
      let data = cache.get(key);
      if (data) {
        cache.delete(key);
        cache.set(key, data);
        stats.hits++;
        if (pinned.has(key)) stats.headHits++;
        readAhead(state, b);
        return data;
      }
      const start = b * LAZY_BLOCK;
      const c = Math.floor(start / chunkSize);
      const inside = start - c * chunkSize;
      const blob = state.blobs[c];
      const t0 = performance.now();
      data = syncSlice(blob, inside, Math.min(inside + LAZY_BLOCK, blob.size));
      const took = performance.now() - t0;
      stats.blocks++;
      stats.readMs += took;
      stats.slowest = Math.max(stats.slowest, took);
      remember(key, data);
      readAhead(state, b);
      return data;
    }

    function add(full, file, blobs) {
      FS.writeFile(full, new Uint8Array(0));
      const node = FS.lookupPath(full).node;
      node.usedBytes = file.size; // stat and seeking see the real size
      const state = { id: nextId++, blobs, full, size: file.size, last: -2 };
      stats.files++;
      stats.totalBytes += file.size;
      files.set(full, state);
      byName.push(full);
      sorted = false;
      const base = node.stream_ops;
      node.stream_ops = {
        ...base,
        open(stream) { base.open?.(stream); opened(state); },
        read(stream, buffer, offset, length, position) {
          if (position >= file.size) return 0;
          const size = Math.min(file.size - position, length);
          stats.reads++;
          try {
            let done = 0;
            while (done < size) {
              const at = position + done;
              const b = Math.floor(at / LAZY_BLOCK);
              const data = block(state, b);
              const inside = at - b * LAZY_BLOCK;
              const take = Math.min(size - done, data.length - inside);
              buffer.set(data.subarray(inside, inside + take), offset + done);
              done += take;
            }
          } catch (error) {
            stats.failures++;
            if (stats.failures <= 3) log(`A lazy file could not be read (${state.full.split('/').pop()} at ${(position / 1048576).toFixed(1)} MB): ${error.message || error}`);
            throw new FS.ErrnoError(29); // EIO
          }
          return size;
        },
        write() { throw new FS.ErrnoError(63); },
        mmap() { throw new FS.ErrnoError(43); },
      };
    }

    return { add, stats, update() { stats.residentBytes = cached; } };
  }

  // ---------- A big file that stays in browser storage (?lean=1) ----------
  // The 96 MB Wine image is read while Wine starts and almost never afterwards. The blocks that the last start
  // needed are loaded in advance, so the start does not wait; blocks that nobody has read for a while are
  // forgotten and read again from storage in the rare case that they are needed later. Such a read makes the game wait
  // (up to 24 ms on a Galaxy S25 FE, more than one frame), so a block that was needed late once is kept from then on,
  // up to LEAN_KEEP, and is loaded in advance and kept at every later start too.
  const LEAN_BLOCK = 256 * 1024;
  const LEAN_IDLE = 20000; // ms without a read before a block is forgotten
  const LEAN_KEEP = 10 * 1048576; // at most this much is kept although nobody reads it

  function createLeanFile({ FS, path, blob, listKey, log = () => {} }) {
    const node = FS.lookupPath(path).node;
    const size = blob.size;
    const count = Math.ceil(size / LEAN_BLOCK);
    const blocks = new Map(); // block number -> { data, used }
    const touched = new Set();
    const late = new Set(); // blocks needed again during play; the least recently used one makes room
    let lateChanged = false;
    let startedAt = 0;
    const keepLate = (n) => {
      if (late.has(n)) return;
      if ((late.size + 1) * LEAN_BLOCK > LEAN_KEEP) {
        let oldest = -1;
        for (const k of late) if (oldest < 0 || (blocks.get(k)?.used || 0) < (blocks.get(oldest)?.used || 0)) oldest = k;
        late.delete(oldest);
      }
      late.add(n);
      lateChanged = true;
    };
    const stats = { size, residentBytes: 0, peakBytes: 0, get keptBytes() { return late.size * LEAN_BLOCK; }, waits: 0, waitMs: 0, slowest: 0, preloaded: 0, failures: 0 };
    const keep = (n, data) => {
      blocks.set(n, { data, used: performance.now() });
      stats.residentBytes += data.length;
      stats.peakBytes = Math.max(stats.peakBytes, stats.residentBytes);
      return data;
    };
    const range = (n) => [n * LEAN_BLOCK, Math.min(size, (n + 1) * LEAN_BLOCK)];
    const get = (n) => {
      const have = blocks.get(n);
      if (have) { have.used = performance.now(); return have.data; }
      const t0 = performance.now();
      let data;
      try { data = syncSlice(blob, ...range(n)); } catch { data = syncSlice(blob, ...range(n)); } // one more try, then the error counts
      const took = performance.now() - t0;
      stats.waits++;
      stats.waitMs += took;
      stats.slowest = Math.max(stats.slowest, took);
      keep(n, data);
      if (startedAt && performance.now() - startedAt > LEAN_IDLE) keepLate(n); // start-up is over: this one is worth keeping
      return data;
    };

    // The list from the last start, for exactly this image. Without one, everything is loaded once, as before.
    let list = null;
    try {
      const saved = JSON.parse(localStorage.getItem(listKey) || 'null');
      if (saved && saved.size === size && saved.block === LEAN_BLOCK && Array.isArray(saved.blocks)) {
        const valid = (n) => Number.isInteger(n) && n >= 0 && n < count;
        list = saved.blocks.filter(valid);
        if (Array.isArray(saved.late)) for (const n of saved.late.filter(valid).slice(0, LEAN_KEEP / LEAN_BLOCK)) late.add(n);
      }
    } catch { /* no list */ }
    if (!list || !list.length) list = Array.from({ length: count }, (_, n) => n);
    async function preload() {
      const wanted = [...new Set([...list, ...late])].sort((a, b) => a - b);
      for (let i = 0; i < wanted.length;) { // neighbours in one read, at most 4 MB
        let j = i + 1;
        while (j < wanted.length && wanted[j] === wanted[j - 1] + 1 && j - i < 16) j++;
        const [start] = range(wanted[i]);
        const [, end] = range(wanted[j - 1]);
        const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
        if (bytes.length !== end - start) throw new Error('The Wine image in browser storage could not be read.');
        for (let k = i; k < j; k++) {
          if (blocks.has(wanted[k])) continue;
          const [from, to] = range(wanted[k]);
          keep(wanted[k], bytes.slice(from - start, to - start));
          stats.preloaded++;
        }
        i = j;
      }
    }

    const saveList = () => {
      try { localStorage.setItem(listKey, JSON.stringify({ size, block: LEAN_BLOCK, blocks: [...touched].sort((a, b) => a - b), late: [...late] })); } catch { /* full or blocked */ }
    };
    let savedCount = 0;
    let timer = 0;
    function start() { // called when a program is started; before that nothing is forgotten
      if (timer) return;
      const now = performance.now();
      startedAt = now;
      for (const b of blocks.values()) b.used = now;
      timer = setInterval(() => {
        const old = performance.now() - LEAN_IDLE;
        for (const [n, b] of blocks) if (b.used < old && !late.has(n)) { blocks.delete(n); stats.residentBytes -= b.data.length; }
        if (touched.size !== savedCount || lateChanged) { savedCount = touched.size; lateChanged = false; saveList(); }
      }, 5000);
    }

    node.contents = new Uint8Array(0);
    node.usedBytes = size; // stat and seeking see the real size
    node.stream_ops = {
      ...node.stream_ops,
      read(stream, buffer, offset, length, position) {
        if (position >= size) return 0;
        const total = Math.min(size - position, length);
        try {
          for (let done = 0; done < total;) {
            const at = position + done;
            const n = Math.floor(at / LEAN_BLOCK);
            const data = get(n);
            touched.add(n);
            const inside = at - n * LEAN_BLOCK;
            const take = Math.min(total - done, data.length - inside);
            buffer.set(data.subarray(inside, inside + take), offset + done);
            done += take;
          }
        } catch (error) {
          stats.failures++;
          if (stats.failures <= 3) log(`The Wine image could not be read at ${(position / 1048576).toFixed(1)} MB: ${error.message || error}`);
          throw new FS.ErrnoError(29); // EIO
        }
        return total;
      },
      write() { throw new FS.ErrnoError(63); },
      mmap() { throw new FS.ErrnoError(43); },
    };
    return { preload, start, stats };
  }

  // ---------- Loading into the emulator's drive ----------
  // BoxedWine reads this drive with ordinary file calls, so every file must be in
  // the Emscripten filesystem (in memory) while the game runs.

  const BIG_ARCHIVE = 8 * 1048576; // Touhou 6's archives are smaller and stay in memory

  async function loadIntoDrive({ library, manifest, FS, root, onProgress, lazy = null, english = null, views = [] }) {
    const tracker = createTracker('load', manifest.name, onProgress);
    // english = { patches, log }: the stored game stays untouched; the English text patch is applied
    // to the copy that goes into the emulator drive (see thcrap-bake.js).
    const bake = globalThis.AnyTouhouEnglish;
    const englishOn = Boolean(english && english.patches && bake);
    const englishLog = (text) => { try { english.log?.(text); } catch { /* logging must never break loading */ } };
    const englishFound = new Set();
    const imagesFound = new Set();
    const imagesSkipped = new Set();
    const imagesWanted = englishOn && english.images ? Object.keys(english.images).map((name) => name.toLowerCase()).filter((name) => !/_a\.png$/.test(name)) : [];
    const englishSummary = { archives: 0, patchedArchives: 0, patchedFiles: 0, failed: 0, imageEntries: 0, imageFailed: 0, imageMs: 0 };
    // Only the game's own archives, told by their first bytes: Touhou 7's music is a .dat of 444 MB, and loading that
    // into memory to look for text would be the end of the tab on an iPad.
    const isEnglishArchive = async (index, file) => {
      if (!englishOn || !bake.archiveName(english.game).test(file.path)) return false;
      const first = await library.getChunk(manifest.id, index, 0);
      const head = new Uint8Array(first instanceof Blob ? await first.slice(0, 4).arrayBuffer() : first?.slice(0, 4) || 0);
      return bake.isArchive(head);
    };
    const applyEnglishTo = (path, bytes) => {
      englishSummary.archives++;
      try {
        const started = performance.now();
        const result = bake.applyEnglish({ [path]: bytes }, english.patches, englishLog, english.images);
        englishSummary.imageMs += Math.round(performance.now() - started);
        for (const item of result.report.patched) englishFound.add(String(item.file).toLowerCase());
        for (const name of result.report.imagesUsed || []) imagesFound.add(name);
        for (const name of result.report.imagesSkipped || []) imagesSkipped.add(name);
        englishSummary.imageEntries += (result.report.images || []).length;
        englishSummary.imageFailed += (result.report.imagesFailed || []).length;
        const rebuilt = result.files[path];
        if (rebuilt) {
          englishSummary.patchedArchives++;
          englishSummary.patchedFiles += result.report.patched.length;
          return rebuilt;
        }
        if (result.report.archives[0]?.selfCheck === 'failed') englishSummary.failed++;
      } catch (error) {
        englishSummary.failed++;
        englishLog(`English patch failed on ${path}: ${error && error.message ? error.message : error}`);
      }
      return bytes;
    };
    const changed = new Map();
    for (const path of await library.changePaths(manifest.id)) changed.set(path, true);
    const installed = new Set(manifest.files.map((f) => f.path));
    const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
    const exists = (path) => { try { FS.stat(path); return true; } catch { return false; } };

    const place = (path, bytes) => {
      const full = `${root}/${path}`;
      FS.mkdirTree(parentOf(full));
      FS.writeFile(full, bytes, { canOwn: true }); // the drive keeps this buffer, no copy
      if (FS.stat(full).size !== bytes.length) throw new Error(`${path} did not reach the emulator drive intact.`);
    };

    tracker.update({ phase: 'loading', total: manifest.files.length, totalBytes: manifest.totalBytes }, true);
    FS.mkdirTree(root);
    // lazy = { minSize, cacheBytes, log }: big files are not copied into memory, see createLazyFiles.
    if (lazy && !supportsSyncBlob()) {
      lazy.log?.('This browser cannot read stored files on demand, so all game files are loaded into memory.');
      lazy = null;
    }
    const lazyFiles = lazy ? createLazyFiles({ FS, manifest, cacheBytes: lazy.cacheBytes, log: lazy.log }) : null;
    if (lazyFiles) Dock.installer.lazy = lazyFiles;
    let converted = 0;
    const changes = new Map(); // only the small flags are kept
    const lateFiles = [];
    for (const path of changed.keys()) {
      const record = await library.getChange(manifest.id, path);
      changes.set(path, { deleted: Boolean(record.deleted), dir: Boolean(record.dir) });
      if (!record.deleted && !record.dir && !installed.has(path)) lateFiles.push(path);
    }
    for (const dir of manifest.dirs) {
      if (!changes.get(dir)?.deleted) FS.mkdirTree(`${root}/${dir}`);
    }
    for (const [path, flags] of changes) {
      if (flags.dir && !flags.deleted) FS.mkdirTree(`${root}/${path}`);
    }

    // See choose in games.js: DLLs of mods stay out, and the original program goes where the game expects it.
    const hidden = new Set(views.flatMap((view) => view.hide));
    for (const [index, file] of manifest.files.entries()) {
      tracker.update({ index: index + 1, file: file.path, size: file.size, fileBytes: 0 }, true);
      const flags = changes.get(file.path);
      if (flags?.deleted || flags?.dir || hidden.has(file.path)) continue;
      if (flags) {
        place(file.path, new Uint8Array((await library.getChange(manifest.id, file.path)).data));
      } else if (lazyFiles && isLazyCandidate(file, lazy) && !(await isEnglishArchive(index, file))) {
        const full = `${root}/${file.path}`;
        FS.mkdirTree(parentOf(full));
        const blobs = await blobsOf(library, manifest, index, file, () => {
          converted++;
          if (converted === 1) lazy.log?.('Preparing the stored game for reading on demand (one time, a few seconds)…');
        });
        lazyFiles.add(full, file, blobs);
        tracker.update({ bytesDone: tracker.state.bytesDone + file.size });
      } else {
        const bytes = new Uint8Array(file.size);
        let at = 0;
        for (let c = 0; c < file.chunks; c++) {
          let stored = await library.getChunk(manifest.id, index, c);
          if (stored instanceof Blob) stored = await stored.arrayBuffer();
          if (!stored || at + stored.byteLength > file.size) {
            throw Object.assign(new Error(`The stored game is damaged at ${file.path}. Install the zip again.`), { damaged: true });
          }
          const length = stored.byteLength;
          bytes.set(new Uint8Array(stored), at);
          release(stored);
          at += length;
          tracker.update({ fileBytes: at, bytesDone: tracker.state.bytesDone + length });
        }
        if (at !== file.size || Dock.archive.crc32(bytes) !== file.crc) {
          throw Object.assign(new Error(`The stored game is damaged at ${file.path}. Install the zip again.`), { damaged: true });
        }
        const ready = await isEnglishArchive(index, file) ? applyEnglishTo(file.path, bytes) : bytes;
        if (lazyFiles && ready.length >= BIG_ARCHIVE && isLazyCandidate(file, lazy)) { // Touhou 7's: not kept in memory either
          const full = `${root}/${file.path}`;
          FS.mkdirTree(parentOf(full));
          const blobs = [];
          for (let from = 0; from < ready.length; from += manifest.chunkSize || CHUNK) blobs.push(new Blob([ready.subarray(from, from + (manifest.chunkSize || CHUNK))]));
          lazyFiles.add(full, { ...file, size: ready.length }, blobs);
        } else place(file.path, ready);
      }
      await breathe();
    }
    for (const view of views) {
      if (view.source === view.run) continue;
      const same = [...installed].find((path) => path.toLowerCase() === view.run.toLowerCase()); // Windows ignores case
      place(same || view.run, await readStored(library, manifest, manifest.files.find((f) => f.path === view.source)));
    }
    for (const path of lateFiles) {
      place(path, new Uint8Array((await library.getChange(manifest.id, path)).data));
    }
    // A folder the game deleted must not come back because it was in the archive.
    for (const [path, flags] of [...changes].sort((a, b) => b[0].length - a[0].length)) {
      if (flags.deleted && exists(`${root}/${path}`)) {
        try { FS.rmdir(`${root}/${path}`); } catch { /* not an empty folder */ }
      }
    }
    if (englishOn) {
      const wanted = Object.keys(english.patches).map((name) => name.toLowerCase());
      const missing = wanted.filter((name) => !englishFound.has(name));
      tracker.report.english = { ...englishSummary, wanted: wanted.length, found: englishFound.size, missing };
      englishLog(`English patch: ${englishFound.size} of ${wanted.length} text files patched in ${englishSummary.patchedArchives} of ${englishSummary.archives} archive(s)${englishSummary.failed ? `, ${englishSummary.failed} failed` : ''}${missing.length ? `. Not found in the game files: ${missing.join(', ')}` : ''}.`);
      if (imagesWanted.length) {
        const skipped = imagesWanted.filter((name) => imagesSkipped.has(name));
        const missingImages = imagesWanted.filter((name) => !imagesFound.has(name) && !imagesSkipped.has(name));
        const wantedNow = imagesWanted.length - skipped.length;
        tracker.report.english.images = { wanted: wantedNow, found: imagesFound.size, entries: englishSummary.imageEntries, failed: englishSummary.imageFailed, missing: missingImages, skipped };
        englishLog(`English images: ${imagesFound.size} of ${wantedNow} picture/layout files placed (${englishSummary.imageEntries} game files changed${englishSummary.imageFailed ? `, ${englishSummary.imageFailed} failed` : ''}) in ${englishSummary.imageMs} ms with the text patch${missingImages.length ? `. Not found in the game files: ${missingImages.join(', ')}` : ''}${skipped.length ? `. Left as the game has them (need thcrap's in-game hooks): ${skipped.join(', ')}` : ''}.`);
      }
    }
    tracker.finish('done');
    return tracker.report;
  }

  // ---------- Saving the game's changes ----------

  function listDrive(FS, root) {
    const found = new Map();
    const walk = (relative) => {
      const full = relative ? `${root}/${relative}` : root;
      for (const name of FS.readdir(full)) {
        if (name === '.' || name === '..') continue;
        const path = relative ? `${relative}/${name}` : name;
        const stat = FS.stat(`${root}/${path}`);
        if (FS.isDir(stat.mode)) {
          found.set(path, { dir: true, signature: 'dir' });
          walk(path);
        } else {
          found.set(path, { dir: false, signature: `${stat.size}:${stat.mtime.getTime()}:${stat.ctime?.getTime()}` });
        }
      }
    };
    walk(''); // throws if the drive itself is gone, so nothing is marked deleted
    return found;
  }

  // Create it right after loadIntoDrive, before the game starts.
  function createSaveSync({ library, installId, FS, root, onSaved = () => {} }) {
    const stored = new Map([...listDrive(FS, root)].map(([path, item]) => [path, item.signature]));
    const seen = new Map();
    let queue = Promise.resolve(0);

    // A file is saved once it has looked the same on two checks, so that a file
    // still being written is not stored. force = true saves immediately.
    async function pass(force) {
      const drive = listDrive(FS, root);
      let count = 0;
      for (const [path, item] of drive) {
        if (stored.get(path) === item.signature) continue;
        const stable = seen.get(path) === item.signature;
        seen.set(path, item.signature);
        if (!force && !stable) continue;
        // One file per transaction keeps only one copy in memory at a time.
        const record = item.dir ? { dir: true } : { data: FS.readFile(`${root}/${path}`).slice().buffer };
        await library.saveChanges(installId, [[path, record]]);
        stored.set(path, item.signature);
        count++;
        onSaved(path, 'saved');
      }
      for (const path of [...stored.keys()]) {
        if (drive.has(path)) continue;
        await library.saveChanges(installId, [[path, { deleted: true }]]);
        stored.delete(path);
        seen.delete(path);
        count++;
        onSaved(path, 'deleted');
      }
      return count;
    }

    return {
      flush(force = false) {
        queue = queue.catch(() => 0).then(() => pass(force));
        return queue;
      },
    };
  }

  Dock.installer = { install, freeGame, viewsOfArchive, viewsOfInstall, storeOnDisk, loadIntoDrive, createLeanFile, supportsSyncBlob, createSaveSync, createTracker, journal, PHASES, CHUNK };
})();
