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
        + 'Free up space, or use Clear Saved Game first, then try again.');
      better.name = error.name;
      return better;
    }
    return error;
  }

  // ---------- Install ----------

  // options: library, archive, name, signal, onProgress(state), onMessage(text),
  //          confirm(question) -> boolean, trusted (migration of an existing save)
  async function install({ library, archive: openArchive, name, signal, onProgress, onMessage = () => {}, confirm, trusted = false }) {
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
      const summary = Dock.games.describe(detection);
      onMessage(summary);
      for (const note of detection.notes) onMessage(note);
      const best = detection.best;
      if (!trusted && best && best.status !== 'complete' && !(await confirm(`${summary}\n\nInstall it anyway?`))) {
        throw new DOMException('Cancelled.', 'AbortError');
      }

      // Browsers only estimate storage, so a shortfall asks instead of refusing.
      const estimate = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
      if (estimate?.quota) {
        const free = estimate.quota - (estimate.usage || 0);
        onMessage(`Browser storage estimate: ${free} bytes free; this install needs about ${totalBytes}.`);
        if (free < totalBytes && !(await confirm('The browser estimates there is not enough storage for this game '
            + '(the old one is kept until the new one is verified).\n\nTry anyway?'))) {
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
          const copy = buffer.buffer.slice(0, used);
          await library.putChunk(id, index, chunks, copy);
          release(copy); // IndexedDB took its own copy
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
          const stored = await library.getChunk(id, index, c);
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
      };
      const previous = await library.commit(manifest); // from here on the new game is current
      tracker.finish('done');
      journal.clear();
      if (previous && previous !== id) {
        await library.remove(previous).catch((error) => onMessage(`The old game will be removed later: ${error.message}`));
      }
      return { manifest: { ...manifest, state: 'ready' }, report: tracker.report };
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

  // ---------- Loading into the emulator's drive ----------
  // BoxedWine reads this drive with ordinary file calls, so every file must be in
  // the Emscripten filesystem (in memory) while the game runs.

  async function loadIntoDrive({ library, manifest, FS, root, onProgress }) {
    const tracker = createTracker('load', manifest.name, onProgress);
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

    for (const [index, file] of manifest.files.entries()) {
      tracker.update({ index: index + 1, file: file.path, size: file.size, fileBytes: 0 }, true);
      const flags = changes.get(file.path);
      if (flags?.deleted || flags?.dir) continue;
      if (flags) {
        place(file.path, new Uint8Array((await library.getChange(manifest.id, file.path)).data));
      } else {
        const bytes = new Uint8Array(file.size);
        let at = 0;
        for (let c = 0; c < file.chunks; c++) {
          const stored = await library.getChunk(manifest.id, index, c);
          if (!stored || at + stored.byteLength > file.size) {
            throw new Error(`The stored game is damaged at ${file.path}. Install the zip again.`);
          }
          const length = stored.byteLength;
          bytes.set(new Uint8Array(stored), at);
          release(stored);
          at += length;
          tracker.update({ fileBytes: at, bytesDone: tracker.state.bytesDone + length });
        }
        if (at !== file.size || Dock.archive.crc32(bytes) !== file.crc) {
          throw new Error(`The stored game is damaged at ${file.path}. Install the zip again.`);
        }
        place(file.path, bytes);
      }
      await breathe();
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

  Dock.installer = { install, loadIntoDrive, createSaveSync, createTracker, journal, PHASES, CHUNK };
})();
