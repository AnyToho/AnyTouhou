// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
/* AnyTouhou perf probe + storage/JIT options (2026-12-10, v2).
 *
 * Load it BEFORE boxedwine.js (a plain <script> in the page head is enough).
 * It never changes the game files. Everything is opt-in through the page URL:
 *
 *   probe=1        log a "[probe]" summary line every 5 s:
 *                  - storage syncs (Emscripten IDBFS autoPersist): how many,
 *                    how long the synchronous part blocked the page, how many
 *                    files were walked/stored, which paths triggered them
 *                  - WebAssembly compiles done synchronously on the page thread
 *                    (live JIT translation) and their longest single compile
 *                  - JIT blocks written to IndexedDB during play
 *   persist=dirty  replace the "walk every file, then reconcile" sync with one
 *                  that stores only the paths that changed (same data ends up
 *                  in IndexedDB), batched at most every 2 s and flushed when
 *                  the tab is hidden
 *   jitidb=0       stop writing every newly translated JIT block to IndexedDB
 *                  during play (the engine clears that store at every start,
 *                  so those writes are never read back). Ignored with devjit.
 *   devjit=1       keep the blocks this device translated (Wine AND the game's
 *                  own code) for the next run, instead of the engine clearing
 *                  them at start; they skip translation next time
 *   devjit=2       same, and also compile up to 2000 of them in the background
 *                  right after start (devjitpre=N changes the number)
 *   devjitmb=N     size cap of the device cache in MB (default 48)
 *   probewin=MS    summary interval (default 5000), probelong=MS logs every
 *                  single synchronous compile at least that long
 *
 * All lines start with "[probe]".
 */
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var P = window.__perfProbe = {
    on: params.get('probe') === '1',
    dirty: params.get('persist') === 'dirty',
    noJitIdb: params.get('jitidb') === '0',
    devJit: params.get('devjit') === '1' || params.get('devjit') === '2',
    devJitPre: params.get('devjit') === '2',
    devJitPreMax: +params.get('devjitpre') || 2000,
    devJitMaxMB: +params.get('devjitmb') || 48,
    win: null,
    winMs: Math.max(1000, +params.get('probewin') || 5000),
    longMs: +params.get('probelong') || 0
  };
  if (!P.on && !P.dirty && !P.noJitIdb && !P.devJit) return;
  if (P.devJit && P.noJitIdb) P.noJitIdb = false; // the device cache needs those writes
  var now = function () { return performance.now(); };
  function log(s) { try { console.log('[probe] ' + s); } catch (e) {} }

  function newWin() {
    return {
      t0: now(), syncs: 0, syncMs: 0, syncMax: 0, walked: 0, stored: 0, storedBytes: 0, removed: 0,
      queue: 0, triggers: {}, compN: 0, compMs: 0, compMax: 0, compBytes: 0, instN: 0, instMs: 0, instMax: 0,
      acompN: 0, jitPuts: 0, jitPutsSkipped: 0, dirtyFlushes: 0, dirtyMs: 0, dirtyMax: 0
    };
  }
  P.win = newWin();
  P.lastPath = '';
  function trig(path) {
    if (!path) return;
    var k = String(path).replace(/[0-9]+/g, '#');
    if (k.length > 70) k = '...' + k.slice(-67);
    P.win.triggers[k] = (P.win.triggers[k] || 0) + 1;
  }

  /* ---------- WebAssembly compile timing ---------- */
  if (P.on && typeof WebAssembly !== 'undefined') {
    var RealModule = WebAssembly.Module, RealInstance = WebAssembly.Instance, realCompile = WebAssembly.compile;
    var M = function Module(bytes, opts) {
      var t = now();
      var m = opts === undefined ? new RealModule(bytes) : new RealModule(bytes, opts);
      var d = now() - t, w = P.win;
      if (P.longMs && d >= P.longMs) log('long compile ' + d.toFixed(1) + ' ms, ' + ((bytes.byteLength || 0) / 1024).toFixed(0) + ' KB');
      w.compN++; w.compMs += d; if (d > w.compMax) w.compMax = d;
      try { w.compBytes += bytes.byteLength || bytes.length || 0; } catch (e) {}
      return m;
    };
    M.prototype = RealModule.prototype;
    ['customSections', 'exports', 'imports'].forEach(function (k) { M[k] = RealModule[k]; });
    var I = function Instance(mod, imp) {
      var t = now();
      var i = new RealInstance(mod, imp);
      var d = now() - t, w = P.win;
      w.instN++; w.instMs += d; if (d > w.instMax) w.instMax = d;
      return i;
    };
    I.prototype = RealInstance.prototype;
    try {
      WebAssembly.Module = M;
      WebAssembly.Instance = I;
      WebAssembly.compile = function (b, o) { P.win.acompN++; return o === undefined ? realCompile.call(WebAssembly, b) : realCompile.call(WebAssembly, b, o); };
    } catch (e) { log('could not wrap WebAssembly: ' + e); }
  }

  /* ---------- IDBFS hooks (installed when boxedwine.js assigns IDBFS) ---------- */
  function patchIDBFS(IDBFS) {
    if (!IDBFS || IDBFS.__probed) return IDBFS;
    IDBFS.__probed = true;
    var realGetLocalSet = IDBFS.getLocalSet;
    var realQueuePersist = IDBFS.queuePersist;
    var realSyncfs = IDBFS.syncfs;
    var realReconcile = IDBFS.reconcile;
    var realStoreRemote = IDBFS.storeRemoteEntry;
    var realRemoveRemote = IDBFS.removeRemoteEntry;

    IDBFS.queuePersist = function (mount) {
      P.win.queue++;
      trig(P.lastPath);
      if (P.dirty) return dirtyQueue(mount);
      return realQueuePersist.apply(this, arguments);
    };
    IDBFS.syncfs = function (mount, populate, callback) {
      if (populate) return realSyncfs.apply(this, arguments); // startup load: untouched
      var t = now();
      var res = realSyncfs.call(this, mount, populate, function (err) {
        callback && callback(err);
      });
      // getLocalSet (the full tree walk) runs synchronously inside syncfs
      var d = now() - t, w = P.win;
      w.syncs++; w.syncMs += d; if (d > w.syncMax) w.syncMax = d;
      return res;
    };
    IDBFS.getLocalSet = function (mount, cb) {
      return realGetLocalSet.call(this, mount, function (err, local) {
        if (!err && local && local.entries) P.win.walked += Object.keys(local.entries).length;
        cb(err, local);
      });
    };
    IDBFS.reconcile = function (src, dst, cb) {
      // the part after the IndexedDB key scan: reads changed files and puts them (synchronous copies)
      var t = now();
      var r = realReconcile.call(this, src, dst, cb);
      var d = now() - t, w = P.win;
      w.syncMs += d; if (d > w.syncMax) w.syncMax = d;
      return r;
    };
    IDBFS.storeRemoteEntry = function (store, path, entry, cb) {
      P.win.stored++;
      try { if (entry && entry.contents) P.win.storedBytes += entry.contents.byteLength || entry.contents.length || 0; } catch (e) {}
      return realStoreRemote.apply(this, arguments);
    };
    IDBFS.removeRemoteEntry = function () { P.win.removed++; return realRemoveRemote.apply(this, arguments); };
    log('storage hooks installed' + (P.dirty ? ' (persist=dirty)' : ''));
    return IDBFS;
  }

  /* ---------- persist=dirty: store only what changed ---------- */
  var dirty = new Map();       // mount -> Map(path -> true)
  var dirtyTimer = 0, dirtyBusy = false, dirtyAgain = false;
  function markDirty(path, deep) {
    if (!P.dirty || !path || typeof FS === 'undefined') return;
    var lookup;
    try { lookup = FS.lookupPath(path, { parent: false, follow: false }); } catch (e) { lookup = null; }
    var mount = null;
    if (lookup && lookup.node) mount = lookup.node.mount;
    else {
      try { mount = FS.lookupPath(PATH.dirname(path), { follow: true }).node.mount; } catch (e) { mount = null; }
    }
    if (!mount || !mount.opts || !mount.opts.autoPersist) return;
    var set = dirty.get(mount);
    if (!set) { set = new Map(); dirty.set(mount, set); }
    var key = PATH.normalize(path);
    set.set(key, !!(deep || set.get(key)));
  }
  function dirtyQueue(mount) {
    if (!dirtyTimer) dirtyTimer = setTimeout(flushDirty, 2000);
  }
  function flushDirty(cb) {
    dirtyTimer = 0;
    if (dirtyBusy) { dirtyAgain = true; if (cb) cb(); return; }
    var jobs = [];
    dirty.forEach(function (set, mount) { if (set.size) jobs.push([mount, set]); });
    dirty = new Map();
    if (!jobs.length) { if (cb) cb(); return; }
    dirtyBusy = true;
    var pending = jobs.length;
    var t = now();
    var finish = function () {
      if (--pending) return;
      dirtyBusy = false;
      if (dirtyAgain) { dirtyAgain = false; dirtyQueue(); }
      if (cb) cb();
    };
    jobs.forEach(function (job) { persistPaths(job[0], job[1], finish); });
    var d = now() - t, w = P.win;
    w.dirtyFlushes++; w.dirtyMs += d; if (d > w.dirtyMax) w.dirtyMax = d;
  }
  P.flushDirty = flushDirty;
  // Write the current state of each changed path (and, for a directory that
  // was renamed or removed, everything under it) to the mount's IndexedDB.
  function persistPaths(mount, set, done) {
    var paths = Array.from(set.keys());
    IDBFS.getDB(mount.mountpoint, function (err, db) {
      if (err) { log('dirty persist: db error ' + err); return done(); }
      var tx;
      try { tx = db.transaction([IDBFS.DB_STORE_NAME], 'readwrite'); } catch (e) { log('dirty persist: ' + e); return done(); }
      var store = tx.objectStore(IDBFS.DB_STORE_NAME);
      tx.oncomplete = function () { done(); };
      tx.onerror = tx.onabort = function (e) { log('dirty persist failed: ' + (e.target && e.target.error)); if (e.preventDefault) e.preventDefault(); done(); };
      var root = mount.mountpoint;
      var w = P.win;
      paths.sort();
      paths.forEach(function (path) {
        if (path.indexOf(root + '/') !== 0) return; // the mount root itself is never stored
        var exists = false, stat = null;
        try { stat = FS.lstat(path); exists = true; } catch (e) {}
        if (!exists) {
          // removed (or renamed away): delete it and anything stored below it
          store.delete(path); w.removed++;
          var range = IDBKeyRange.bound(path + '/', path + '/￿');
          store.delete(range);
          return;
        }
        var list = [path];
        if (FS.isDir(stat.mode) && set.get(path)) {
          // a renamed directory: store its whole subtree under the new name
          for (var i = 0; i < list.length; i++) {
            var p = list[i], st;
            try { st = FS.lstat(p); } catch (e) { continue; }
            if (!FS.isDir(st.mode)) continue;
            FS.readdir(p).forEach(function (n) { if (n !== '.' && n !== '..') list.push(PATH.join2(p, n)); });
          }
        }
        list.forEach(function (p) {
          IDBFS.loadLocalEntry(p, function (e, entry) {
            if (e) return;
            store.put(entry, p);
            w.stored++;
            if (entry.contents) w.storedBytes += entry.contents.byteLength || 0;
          });
        });
      });
    });
  }
  function hookFS(FSo) {
    if (!FSo || FSo.__probed) return FSo;
    FSo.__probed = true;
    var wrap = function (name, pathOf) {
      var real = FSo[name];
      if (typeof real !== 'function') return;
      FSo[name] = function () {
        var paths = pathOf.apply(null, arguments);
        P.lastPath = paths[0] || P.lastPath;
        var r = real.apply(this, arguments);
        if (P.dirty) paths.forEach(function (p, i) {
          if (!p) return;
          markDirty(p, name === 'rename' && i === 1);
          // the parent directory's time changes when an entry is added or removed
          if (name !== 'close' && name !== 'chmod' && name !== 'utime' && name !== 'truncate') markDirty(PATH.dirname(PATH.normalize(p)));
        });
        return r;
      };
    };
    // every call that can make IDBFS autoPersist queue a sync
    wrap('close', function (s) { return [s && s.path]; });
    wrap('mknod', function (p) { return [p]; });
    wrap('mkdir', function (p) { return [p]; });
    wrap('symlink', function (o, n) { return [n]; });
    wrap('unlink', function (p) { return [p]; });
    wrap('rmdir', function (p) { return [p]; });
    wrap('rename', function (o, n) { return [o, n]; });
    // changes that autoPersist itself ignores, kept for completeness of persist=dirty
    wrap('chmod', function (p) { return [typeof p === 'string' ? p : '']; });
    wrap('utime', function (p) { return [p]; });
    wrap('truncate', function (p) { return [typeof p === 'string' ? p : '']; });
    return FSo;
  }

  /* Catch the moment boxedwine.js assigns its globals. */
  function trap(name, patch) {
    var val;
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        get: function () { return val; },
        set: function (v) { val = patch(v); }
      });
    } catch (e) { log('could not watch ' + name + ': ' + e); }
  }
  trap('IDBFS', patchIDBFS);
  trap('FS', hookFS);

  if (P.dirty) {
    var flushNow = function () { if (dirty.size) flushDirty(); };
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushNow(); });
    window.addEventListener('pagehide', flushNow);
  }

  /* ---------- jitidb=0 ---------- */
  if (P.noJitIdb) {
    var tries = 0;
    var iv = setInterval(function () {
      var M = window.Module;
      if (++tries > 6000) clearInterval(iv);
      if (!M || !M.wasmJitDb || M.__probeJitDb) return;
      if (!window.runtimeInitialized) return; // startup clear/import still needs the db
      var db = M.wasmJitDb;
      var realTx = db.transaction.bind(db);
      // keep the db for anything else (Save JIT Cache reads the in-memory map)
      M.__probeJitDb = true;
      db.transaction = function (stores, mode) {
        if (mode === 'readwrite' && (stores === 'blocks' || (stores && stores[0] === 'blocks'))) {
          P.win.jitPutsSkipped++;
          return { objectStore: function () { return { put: function () {}, clear: function () {}, delete: function () {} }; } };
        }
        return realTx(stores, mode);
      };
      clearInterval(iv);
      log('JIT blocks are no longer written to IndexedDB during play');
    }, 50);
  } else if (P.on) {
    var tries2 = 0;
    var iv2 = setInterval(function () {
      var M = window.Module;
      if (++tries2 > 6000) clearInterval(iv2);
      if (!M || !M.wasmJitDb || M.__probeJitDb) return;
      var db = M.wasmJitDb, realTx = db.transaction.bind(db);
      M.__probeJitDb = true;
      db.transaction = function (stores, mode) {
        if (mode === 'readwrite' && (stores === 'blocks' || (stores && stores[0] === 'blocks')) && window.runtimeInitialized) P.win.jitPuts++;
        return realTx(stores, mode);
      };
      clearInterval(iv2);
    }, 50);
  }

  /* ---------- devjit=1: keep this device's translated blocks between runs ----------
   * The engine saves every block it translates during play into IndexedDB
   * ("boxedwine-wasm-jit" / "blocks") and clears that store at the next start.
   * Here the store is read BEFORE the engine clears it (IndexedDB runs our
   * earlier transaction first), the blocks are handed back to the engine as
   * lazily compiled flat blocks once it has started, and written back so they
   * survive the next start too. Covers the game's own code, which the shipped
   * cache cannot contain. Capped by size (devjitmb, default 48 MB). */
  if (P.devJit) {
    P.dev = { loaded: 0, bytes: 0, added: 0, skipped: 0, ms: 0, state: 'reading' };
    var devBlocks = null, devMeta = null, DEV_META = 'anytouhou-devjit-meta';
    try {
      var t0 = now();
      var oreq = indexedDB.open('boxedwine-wasm-jit', 1);
      oreq.onupgradeneeded = function (e) { e.target.result.createObjectStore('blocks'); };
      oreq.onsuccess = function (e) {
        var db = e.target.result;
        var keys = [], vals = [];
        try {
          var tx = db.transaction('blocks', 'readonly'), st = tx.objectStore('blocks');
          var kr = st.getAllKeys(), vr = st.getAll();
          kr.onsuccess = function () { keys = kr.result || []; };
          vr.onsuccess = function () { vals = vr.result || []; };
          tx.oncomplete = function () {
            db.close();
            devBlocks = [];
            var budget = P.devJitMaxMB * 1048576, total = 0;
            // newest first is unknown, so keep store order (sorted by key) under the cap
            for (var i = 0; i < keys.length && i < vals.length; i++) {
              var k = keys[i], v = vals[i];
              if (k === DEV_META) { devMeta = v; continue; }
              if (typeof k !== 'string' || k.indexOf('v6-') !== 0 || !v || !v.byteLength) continue;
              if (total + v.byteLength > budget) { P.dev.skipped++; continue; }
              total += v.byteLength;
              devBlocks.push([k, v instanceof Uint8Array ? v : new Uint8Array(v)]);
            }
            P.dev.loaded = devBlocks.length; P.dev.bytes = total; P.dev.ms = now() - t0; P.dev.state = 'read';
            log('device JIT cache: read ' + devBlocks.length + ' blocks (' + (total / 1048576).toFixed(1) + ' MB) in ' + P.dev.ms.toFixed(0) + ' ms' + (P.dev.skipped ? ', ' + P.dev.skipped + ' over the cap' : ''));
          };
          tx.onerror = function () { db.close(); devBlocks = []; P.dev.state = 'error'; };
        } catch (ex) { db.close(); devBlocks = []; P.dev.state = 'error'; log('device JIT cache: ' + ex); }
      };
      oreq.onerror = function () { devBlocks = []; P.dev.state = 'error'; };
    } catch (ex) { devBlocks = []; log('device JIT cache unavailable: ' + ex); }

    var devTries = 0;
    // Blocks embed engine-internal offsets. Wait until the engine has published
    // them (after its first own block) and compare with the fingerprint saved
    // with the blocks; any difference = different engine, so start over. The
    // engine clears the store at every start, so a fingerprint can only be there
    // if the previous session wrote it, i.e. every block in it matches it.
    var devIv = setInterval(function () {
      var M = window.Module;
      if (++devTries > 30000) { clearInterval(devIv); log('device JIT cache: engine never published its offsets, not used'); return; }
      if (!devBlocks || !M || !window.runtimeInitialized || !M.wasmJitCache || !M.wasmJitRuntimeConstants) return;
      clearInterval(devIv);
      var fp = JSON.stringify({ c: M.wasmJitRuntimeConstants, w: String(window.wasmBinaryFile || ''), v: 1 });
      var same = devMeta && devMeta.fp === fp;
      if (!same && devBlocks.length) log('device JIT cache: ' + (devMeta ? 'engine changed' : 'no fingerprint (made by a page without devjit)') + ', ' + devBlocks.length + ' stored blocks not used');
      if (!same) devBlocks = [];
      if (!M.wasmJitCacheEips) M.wasmJitCacheEips = new Set();
      if (!M.wasmJitCacheEipHashes) M.wasmJitCacheEipHashes = new Map();
      var groups = M.wasmJitGroupEntryMap || new Map();
      var added = [];
      devBlocks.forEach(function (kv) {
        var key = kv[0];
        if (M.wasmJitCache.has(key) || groups.has(key)) return;
        var parts = key.split('-'); // v6-<eip>-<hash>
        if (parts.length !== 3) return;
        M.wasmJitCache.set(key, kv[1]); // bytes only: compiled on its first use
        var eipKey = parts[1], hashKey = parts[2];
        var hashes = M.wasmJitCacheEipHashes.get(eipKey);
        if (!hashes) { hashes = []; M.wasmJitCacheEipHashes.set(eipKey, hashes); }
        if (hashes.length < 4 && hashes.indexOf(hashKey) < 0) hashes.push(hashKey);
        M.wasmJitCacheEips.add(eipKey);
        added.push(kv);
      });
      P.dev.added = added.length; P.dev.state = 'in use';
      devBlocks = null;
      // write the fingerprint and the blocks back (the engine cleared the store at start)
      if (M.wasmJitDb) {
        try {
          var tx = M.wasmJitDb.transaction('blocks', 'readwrite'), st = tx.objectStore('blocks');
          st.put({ fp: fp, at: Date.now() }, DEV_META);
          added.forEach(function (kv) { st.put(kv[1], kv[0]); });
        } catch (ex) { log('device JIT cache: write-back failed ' + ex); }
      }
      log('device JIT cache: gave ' + added.length + ' blocks to the engine');
      // devjit=2: compile them in the background (off the page thread) so the
      // first use only has to instantiate; small batches, capped (devjitpre)
      if (P.devJitPre && added.length) {
        var list = added.slice(0, P.devJitPreMax), pos = 0, done = 0, tPre = now();
        var realCompile = WebAssembly.compile;
        var step = function () {
          var batch = list.slice(pos, pos + 32); pos += batch.length;
          if (!batch.length) { log('device JIT cache: precompiled ' + done + ' blocks in ' + ((now() - tPre) / 1000).toFixed(1) + ' s'); return; }
          Promise.all(batch.map(function (kv) {
            if (!M.wasmJitCache.has(kv[0]) || (M.wasmJitCompiledCache && M.wasmJitCompiledCache.has(kv[0]))) return null;
            return realCompile.call(WebAssembly, kv[1]).then(function (mod) {
              if (!M.wasmJitCompiledCache) M.wasmJitCompiledCache = new Map();
              if (!M.wasmJitCompiledCache.has(kv[0])) { M.wasmJitCompiledCache.set(kv[0], mod); done++; }
            }, function () {});
          })).then(function () { setTimeout(step, 0); });
        };
        step();
      }
    }, 20);
  }

  /* ---------- 5 s summary ---------- */
  if (P.on) {
    setInterval(function () {
      var w = P.win; P.win = newWin();
      var secs = (now() - w.t0) / 1000;
      var tr = Object.keys(w.triggers).sort(function (a, b) { return w.triggers[b] - w.triggers[a]; }).slice(0, 4)
        .map(function (k) { return k + ' x' + w.triggers[k]; }).join(', ');
      var parts = [];
      if (w.queue || w.syncs || w.dirtyFlushes) {
        parts.push('storage: queued=' + w.queue + ' fullSyncs=' + w.syncs + ' blockedMs=' + w.syncMs.toFixed(1) + ' max=' + w.syncMax.toFixed(1) +
          ' walked=' + w.walked + ' stored=' + w.stored + ' (' + (w.storedBytes / 1024).toFixed(0) + ' KB) removed=' + w.removed +
          (w.dirtyFlushes ? ' dirtyFlushes=' + w.dirtyFlushes + ' dirtyMs=' + w.dirtyMs.toFixed(1) + ' max=' + w.dirtyMax.toFixed(1) : '') +
          (tr ? ' from: ' + tr : ''));
      }
      if (w.compN || w.instN || w.acompN) {
        parts.push('wasm: syncCompiles=' + w.compN + ' ms=' + w.compMs.toFixed(1) + ' max=' + w.compMax.toFixed(1) + ' (' + (w.compBytes / 1024).toFixed(0) +
          ' KB) instances=' + w.instN + ' ms=' + w.instMs.toFixed(1) + ' max=' + w.instMax.toFixed(1) + ' asyncCompiles=' + w.acompN);
      }
      var st = window.Module && Module.wasmJitStats;
      if (st) {
        var prev = P.prevStats || { hits: 0, misses: 0, saved: 0 };
        parts.push('jit: hits=' + (st.hits - prev.hits) + ' misses=' + (st.misses - prev.misses) + ' saved=' + (st.saved - prev.saved));
        P.prevStats = { hits: st.hits, misses: st.misses, saved: st.saved };
      }
      // Sound: the engine's own worklet counters (cumulative, so print the change per window).
      try {
        var A = window.Module && Module.boxedwineAudio;
        var snap = A && A.snapshot && A.snapshot();
        var dev = snap && snap.devices && snap.devices[0];
        if (dev) {
          var pa = P.prevAudio || { frames: 0, eps: 0 };
          var dFrames = dev.starvedFrames - pa.frames, dEps = dev.starvationEpisodes - pa.eps;
          P.prevAudio = { frames: dev.starvedFrames, eps: dev.starvationEpisodes };
          parts.push('audio: ' + snap.state + ' underruns=' + dEps + ' (' + (dFrames * 1000 / (snap.sampleRate || 48000)).toFixed(0) + ' ms silent) queued=' +
            dev.queuedMs.toFixed(0) + ' ms maxEver=' + dev.maxQueuedMs.toFixed(0) + ' ms target=' + dev.targetQueueMs.toFixed(0) + ' ms queueFull=' + dev.queueFailures);
        }
      } catch (e) {}
      if (w.jitPuts || w.jitPutsSkipped) parts.push('jitIdbPuts=' + w.jitPuts + (w.jitPutsSkipped ? ' skipped=' + w.jitPutsSkipped : ''));
      log('window ' + secs.toFixed(1) + 's ' + (parts.length ? parts.join(' | ') : 'quiet'));
    }, P.winMs);
    log('perf probe on' + (P.dirty ? ', persist=dirty' : '') + (P.noJitIdb ? ', jitidb=0' : ''));
  }
})();
