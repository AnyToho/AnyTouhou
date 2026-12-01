'use strict';

// Launcher for the Boxedwine 26R1 MultiThreaded web build.
// Wrapped in a function because boxedwine-shell.js defines many globals (select, files, execute…).
(() => {
  // Engine files sit next to index.html. Paths are relative, so project pages work too.
  const ENGINE_JS = 'boxedwine.js';
  const ENGINE_WASM = 'boxedwine.wasm';
  const SHELL_JS = 'boxedwine-shell.js'; // loaded by index.html
  const ROOT_ZIP = 'boxedwine.zip';      // name the engine sees
  const ROOT_ZIP_URL = 'https://huggingface.co/datasets/AnyToho/boxedwine-base/resolve/main/boxedwine.zip';
  const ROOT_ZIP_APPROX_BYTES = 37.2e6;  // used only if the server sends no length
  const CACHE_DB = 'danmaku-dock-cache';
  const CACHE_STORE = 'files';
  const LAYOUT_KEY = 'danmaku-dock-touch-layout';

  // One saved game. These names are also the IndexedDB database names Emscripten uses.
  const GAME_DRIVE = '/d_drive-game';
  const WINE_ROOT = '/root-game';
  const SAVED_KEY = 'saved-game';  // small record in CACHE_DB, readable before the engine loads
  const GAME_DIR = 'game';
  const MAIN_EXE = /^(th\d{2,3}|東方紅魔郷)\.exe$/i;
  const LOG_KEY = 'danmaku-dock-log';
  const LOG_MAX = 20000;        // lines kept for Copy and Download
  const LOG_SHOWN = 3000;       // lines shown on screen

  const SETTINGS_KEY = 'danmaku-dock-settings';
  const SAVED_FIELDS = ['resolution', 'sound', 'japanese', 'custom', 'show-touch'];
  const READY_TIMEOUT_MS = 5 * 60 * 1000;
  const MARKER = '/.dock-install.json';

  const $ = (id) => document.getElementById(id);

  let selection = null; // { type: 'zip', file } or { type: 'folder', files: [{ file, path }] }
  let started = false;  // the engine can only be started once per page load
  let engineLoaded = false;
  let savedGame;          // record of the cached game; null = none, undefined = unknown
  let exeList = [];
  let running = false;    // true once a program has been started
  let baseImage = null;   // Promise<Uint8Array> for boxedwine.zip

  // ---------- Log ----------
  // Collects everything this page can observe. Set up first so later code is covered.

  const entries = [];
  let unshown = false;
  let flushTimer = null;
  let storeTimer = null;

  function describe(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack || ''}`;
    if (typeof value === 'object' && value !== null) {
      try { return JSON.stringify(value); } catch { /* circular or unserialisable */ }
    }
    return String(value);
  }

  function log(message, category = 'app') {
    const now = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}.`
      + String(now.getMilliseconds()).padStart(3, '0');
    let text = describe(message);
    if (text.length > 4000) text = `${text.slice(0, 4000)} …(line shortened)`;
    const line = `${stamp} [${category}] ${text}`;
    entries.push(line);
    // Trimmed in batches: removing one old line at a time is slow.
    if (entries.length > LOG_MAX + 2000) entries.splice(0, entries.length - LOG_MAX);
    unshown = true;
    // Updates are batched: the engine can print thousands of lines quickly.
    flushTimer ||= setTimeout(flushLog, 200);
    storeTimer ||= setTimeout(storeLog, 2000);
  }

  function flushLog() {
    clearTimeout(flushTimer);
    flushTimer = null;
    const view = $('log-view');
    if (!view || !unshown) return;
    const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 30;
    unshown = false;
    view.value = entries.slice(-LOG_SHOWN).join('\n');
    if (atBottom) view.scrollTop = view.scrollHeight;
  }

  // The tail survives "Stop and reload" and most crashes (same tab only).
  function storeLog() {
    clearTimeout(storeTimer);
    storeTimer = null;
    try { sessionStorage.setItem(LOG_KEY, entries.slice(-1500).join('\n')); } catch { /* full or blocked */ }
  }

  function startLogging() {
    try {
      const previous = sessionStorage.getItem(LOG_KEY);
      if (previous) entries.push(...previous.split('\n'), '──────── page loaded again ────────');
    } catch { /* storage blocked */ }

    for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
      const original = console[level].bind(console);
      console[level] = (...args) => {
        original(...args);
        log(args.map(describe).join(' '), `console.${level}`);
      };
    }

    window.addEventListener('error', (e) => {
      if (e.target !== window && e.target?.tagName) {
        log(`Failed to load ${e.target.tagName} ${e.target.src || e.target.href || ''}`, 'error');
      } else {
        log(`${e.message} at ${e.filename}:${e.lineno}:${e.colno} ${e.error?.stack || ''}`, 'error');
      }
    }, true);
    window.addEventListener('unhandledrejection', (e) => log(`Unhandled rejection: ${describe(e.reason)}`, 'error'));
    document.addEventListener('securitypolicyviolation', (e) => log(`Blocked: ${e.violatedDirective} ${e.blockedURI}`, 'security'));

    // The engine's own output. boxedwine.js reads these when it loads.
    if (window.Module || typeof Module !== 'undefined') {
      Module.print = (...args) => log(args.join(' '), 'engine');
      Module.printErr = (...args) => log(args.join(' '), 'engine-err');
      const shellStatus = Module.setStatus;
      let last = '';
      Module.setStatus = function (text) {
        if (text && text !== last) log(text, 'engine-status');
        last = text;
        return shellStatus.call(this, text);
      };
      Module.onAbort = (reason) => log(`Engine aborted: ${describe(reason)}`, 'engine-err');
      Module.onExit = (code) => log(`Engine exited with code ${code}`, 'engine');
    }

    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      const label = `${options?.method || input?.method || 'GET'} ${input?.url || input}`;
      log(label, 'network');
      try {
        const response = await originalFetch(input, options);
        log(`${label} → HTTP ${response.status}, length ${response.headers.get('content-length') || 'unknown'}`, 'network');
        return response;
      } catch (error) {
        log(`${label} failed: ${error.message}`, 'network');
        throw error;
      }
    };
    try {
      new PerformanceObserver((list) => {
        for (const item of list.getEntries()) {
          log(`${item.initiatorType} ${item.name} (${Math.round(item.duration)} ms, ${item.transferSize ?? '?'} bytes transferred)`, 'resource');
        }
      }).observe({ type: 'resource', buffered: true });
    } catch { /* not supported */ }

    // What the person does. Pointer movement is left out: it would bury everything else.
    const nameOf = (el) => el?.id ? `#${el.id}` : (el?.tagName || String(el)).toLowerCase();
    for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
      window.addEventListener(type, (e) => log(`${type} ${e.pointerType} #${e.pointerId} on ${nameOf(e.target)} at ${Math.round(e.clientX)},${Math.round(e.clientY)}`, 'input'), true);
    }
    for (const type of ['keydown', 'keyup']) {
      window.addEventListener(type, (e) => {
        if (e.isTrusted && !e.repeat) log(`keyboard ${type} ${e.code}`, 'input');
      }, true);
    }
    document.addEventListener('click', (e) => {
      const el = e.target.closest?.('button, input, select, summary, a');
      if (el) log(`click ${nameOf(el)} ${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}`, 'ui');
    }, true);
    document.addEventListener('change', (e) => {
      const el = e.target;
      const value = el.type === 'checkbox' ? el.checked
        : el.type === 'file' ? Array.from(el.files, (f) => `${f.name} (${f.size} bytes)`).slice(0, 5).join(', ')
          : el.value;
      log(`change ${nameOf(el)} = ${value}`, 'ui');
    }, true);

    // Page and device events.
    for (const type of ['online', 'offline', 'pagehide', 'pageshow', 'orientationchange', 'focus', 'blur']) {
      window.addEventListener(type, () => log(type, 'page'));
    }
    window.addEventListener('pagehide', storeLog);
    window.addEventListener('resize', () => log(`resize ${innerWidth}x${innerHeight}`, 'page'));
    document.addEventListener('visibilitychange', () => log(`visibility ${document.visibilityState}`, 'page'));
    document.addEventListener('fullscreenchange', () => log(`fullscreen ${Boolean(document.fullscreenElement)}`, 'page'));
    for (const type of ['webglcontextlost', 'webglcontextrestored', 'webglcontextcreationerror']) {
      document.addEventListener(type, (e) => log(`${type} ${e.statusMessage || ''}`, 'graphics'), true);
    }
    navigator.serviceWorker?.addEventListener('controllerchange', () => log('Service worker changed', 'page'));

    log(`Browser: ${navigator.userAgent}`, 'env');
    log(`URL ${location.href}; screen ${innerWidth}x${innerHeight} @${devicePixelRatio}x; touch points ${navigator.maxTouchPoints}`, 'env');
    log(`crossOriginIsolated=${window.crossOriginIsolated}; SharedArrayBuffer=${typeof SharedArrayBuffer !== 'undefined'}; `
      + `service worker active=${Boolean(navigator.serviceWorker?.controller)}; cores=${navigator.hardwareConcurrency}`, 'env');
    navigator.storage?.estimate?.()
      .then((e) => log(`Storage used ${e.usage} of about ${e.quota} bytes`, 'env'))
      .catch((error) => log(`Storage estimate failed: ${error.message}`, 'env'));
  }

  function setupLogButtons() {
    $('log-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(entries.join('\n'));
        setStatus(`Copied ${entries.length} log lines.`);
      } catch {
        setStatus('The browser blocked copying. Use Download instead.', true);
      }
    });
    $('log-download').addEventListener('click', () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([entries.join('\n')], { type: 'text/plain' }));
      link.download = 'danmaku-dock-log.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    });
    $('log-clear').addEventListener('click', () => {
      entries.length = 0;
      unshown = false;
      $('log-view').value = '';
      storeLog();
    });
    flushLog();
  }

  // ---------- UI helpers ----------

  function setStatus(message, isError = false) {
    $('dock-status').textContent = message;
    $('dock-status').classList.toggle('error', isError);
    log(message, isError ? 'status-error' : 'status');
  }

  function lockSetup() {
    // These two can still be changed before pressing Run.
    const stayEnabled = ['stop', 'custom', 'show-touch'];
    for (const el of $('setup').elements) el.disabled = !stayEnabled.includes(el.id);
    $('stop').disabled = false;
  }

  // ---------- Settings (storage can be unavailable, so never depend on it) ----------

  function saveSettings() {
    const data = {};
    for (const id of SAVED_FIELDS) {
      const el = $(id);
      data[id] = el.type === 'checkbox' ? el.checked : el.value;
    }
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(data)); } catch { /* ignore */ }
  }

  function loadSettings() {
    try {
      const data = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
      for (const id of SAVED_FIELDS) {
        if (!(id in data)) continue;
        const el = $(id);
        if (el.type === 'checkbox') el.checked = data[id];
        else el.value = data[id];
      }
    } catch { /* ignore */ }
  }

  // ---------- File selection ----------

  function showSaved() {
    $('saved-name').textContent = savedGame
      ? `${savedGame.incomplete ? 'Unfinished install' : 'Saved game'}: ${savedGame.name}`
      : savedGame === null ? 'No saved game.' : 'Saved game: could not check.';
    $('clear-save').disabled = started || savedGame === null;
  }

  function choose(next) {
    selection = next;
    if (!next) {
      $('picked').textContent = '';
      return;
    }
    const detail = next.type === 'zip'
      ? `${(next.file.size / 1048576).toFixed(1)} MB` : `${next.files.length} files`;
    $('picked').textContent = `Selected: ${next.name} (${detail}). `
      + `${savedGame ? 'It will replace the saved game' : 'It will be saved'} when you press Launch.`;
    log(`Selected ${next.name} (${detail})`, 'files');
  }

  function onZip(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setStatus(`${file.name} is not a .zip file.`, true);
      return;
    }
    $('folder').value = '';
    choose({ type: 'zip', file, name: file.name });
  }

  function onFolder(fileList) {
    let folder = 'folder';
    const files = Array.from(fileList, (file) => {
      const parts = (file.webkitRelativePath || file.name).split('/');
      if (parts.length > 1) folder = parts.shift(); // drop the picked folder's own name
      return { file, path: parts.join('/') };
    });
    if (!files.length) return;
    $('zip').value = '';
    choose({ type: 'folder', files, name: `${folder} (folder)` });
  }

  // ---------- Zip reading ----------
  // The 26R1 loader does not unpack uploaded zips, so it is done here. Entries are
  // read one slice at a time to avoid also holding the whole archive in memory.

  const readBytes = async (blob, start, end) =>
    new Uint8Array(await blob.slice(start, end).arrayBuffer());
  const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Zips made on Japanese Windows often store Shift-JIS names without saying so.
  function decodeName(bytes, flaggedUtf8) {
    if (flaggedUtf8) return new TextDecoder('utf-8').decode(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder('shift_jis').decode(bytes);
    }
  }

  function safePath(name) {
    const parts = name.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
    if (parts.includes('..') || name.includes('\0')) throw new Error(`Unsafe path in zip: ${name}`);
    return parts.join('/');
  }

  async function listZip(file) {
    const tailStart = Math.max(0, file.size - 65557);
    const tail = await readBytes(file, tailStart, file.size);
    const tailView = viewOf(tail);
    let end = tail.length - 22;
    while (end >= 0 && tailView.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('This does not look like a zip file.');

    const count = tailView.getUint16(end + 10, true);
    const size = tailView.getUint32(end + 12, true);
    const offset = tailView.getUint32(end + 16, true);
    if (count === 0xffff || offset === 0xffffffff) throw new Error('ZIP64 archives are not supported.');

    const directory = await readBytes(file, offset, offset + size);
    const view = viewOf(directory);
    const entries = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
      if (at + 46 > directory.length || view.getUint32(at, true) !== 0x02014b50) {
        throw new Error('The zip file is damaged.');
      }
      const flags = view.getUint16(at + 8, true);
      const nameLength = view.getUint16(at + 28, true);
      const name = decodeName(directory.subarray(at + 46, at + 46 + nameLength), flags & 0x800);
      if (!/[\\/]$/.test(name) && !name.startsWith('__MACOSX/')) {
        entries.push({
          path: safePath(name),
          encrypted: flags & 1,
          method: view.getUint16(at + 10, true),
          packedSize: view.getUint32(at + 20, true),
          size: view.getUint32(at + 24, true),
          headerOffset: view.getUint32(at + 42, true),
        });
      }
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return entries;
  }

  async function readEntry(file, entry) {
    if (entry.encrypted) throw new Error('Password-protected zips are not supported.');
    const header = viewOf(await readBytes(file, entry.headerOffset, entry.headerOffset + 30));
    const start = entry.headerOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const packed = file.slice(start, start + entry.packedSize);

    let data;
    if (entry.method === 0) {
      data = new Uint8Array(await packed.arrayBuffer());
    } else if (entry.method === 8) {
      if (!window.DecompressionStream) throw new Error('This browser is too old to unzip files. Update it.');
      const stream = packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      try {
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch (error) {
        throw new Error(`Damaged file in zip: ${entry.path} (${error.message}).`);
      }
    } else {
      throw new Error(`Unsupported zip compression (method ${entry.method}). Re-zip with normal compression.`);
    }
    if (data.length !== entry.size) throw new Error(`Damaged file in zip: ${entry.path}`);
    return data;
  }

  // ---------- Base Wine image: download once, then reuse from IndexedDB ----------

  function openCache() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(CACHE_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(CACHE_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Cache is blocked by another tab.'));
    });
  }

  // Resolves only when the whole transaction has committed.
  async function cacheRequest(mode, operation) {
    const db = await openCache();
    log(`IndexedDB ${CACHE_DB}: ${mode} request`, 'storage');
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(CACHE_STORE, mode);
        const request = operation(transaction.objectStore(CACHE_STORE));
        transaction.oncomplete = () => {
          log(`IndexedDB ${CACHE_DB}: ${mode} complete`, 'storage');
          resolve(request.result);
        };
        transaction.onabort = () => reject(transaction.error || new Error('Cache write failed.'));
      });
    } finally {
      db.close();
    }
  }

  // A complete zip starts with a file header and ends with its directory record.
  function looksLikeZip(bytes) {
    if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
    const lowest = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= lowest; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 5 && bytes[i + 3] === 6) return true;
    }
    return false;
  }

  const megabytes = (n) => (n / 1e6).toFixed(1);

  let lastBaseStep = '';
  function showBase(fraction, message) {
    // Log every change of message, but download progress only once per 10%.
    const step = message.startsWith('Downloading ') ? `progress ${Math.floor(fraction * 10)}` : message;
    if (step !== lastBaseStep) log(message, 'base-image');
    lastBaseStep = step;
    $('base-progress').value = fraction;
    $('base-status').textContent = message;
  }

  async function downloadBase() {
    showBase(0, 'Downloading from Hugging Face…');
    // A plain GET with no custom headers or Range, so no CORS preflight is needed.
    const abort = new AbortController();
    let stall;
    const watch = () => {
      clearTimeout(stall);
      stall = setTimeout(() => abort.abort(), 45000);
    };
    try {
      watch();
      const response = await fetch(ROOT_ZIP_URL, { signal: abort.signal, credentials: 'omit' });
      if (!response.ok) throw new Error(`Hugging Face returned HTTP ${response.status}.`);

      const total = Number(response.headers.get('content-length')) || 0;
      const reader = response.body.getReader();
      const chunks = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        watch();
        chunks.push(value);
        received += value.length;
        showBase(Math.min(received / (total || ROOT_ZIP_APPROX_BYTES), 0.99),
          `Downloading ${megabytes(received)} of ${total ? '' : 'about '}${megabytes(total || ROOT_ZIP_APPROX_BYTES)} MB`);
      }

      const bytes = new Uint8Array(received);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      if (!looksLikeZip(bytes)) throw new Error('The download is incomplete or is not a zip file.');
      return bytes;
    } catch (error) {
      if (abort.signal.aborted) throw new Error('The download stalled.');
      throw error;
    } finally {
      clearTimeout(stall);
    }
  }

  async function getBaseImage(forceDownload) {
    if (!forceDownload) {
      try {
        const cached = await cacheRequest('readonly', (store) => store.get(ROOT_ZIP_URL));
        if (cached) {
          const bytes = new Uint8Array(cached);
          if (looksLikeZip(bytes)) {
            showBase(1, `Loaded from cache (${megabytes(bytes.length)} MB).`);
            return bytes;
          }
        }
      } catch (error) {
        log(`Cache unavailable: ${error.message}`);
      }
    }

    const bytes = await downloadBase();
    showBase(0.99, 'Saving to this browser…');
    try {
      await cacheRequest('readwrite', (store) => store.put(bytes.buffer, ROOT_ZIP_URL));
      navigator.storage?.persist?.().catch(() => {});
      showBase(1, `Downloaded and cached (${megabytes(bytes.length)} MB).`);
    } catch (error) {
      log(`Could not cache the base image: ${error.message}`);
      showBase(1, 'Downloaded, but this browser could not cache it. It will download again next visit.');
    }
    return bytes;
  }

  function startBaseImage(forceDownload = false) {
    $('base-reload').disabled = true;
    baseImage = getBaseImage(forceDownload);
    baseImage
      .catch((error) => {
        showBase(0, `Base image failed: ${error.message} Check your connection and the dataset link, then retry.`);
        baseImage = null;
      })
      .finally(() => { $('base-reload').disabled = started; });
  }

  // ---------- Starting Boxedwine ----------

  async function checkFiles() {
    if (!window.crossOriginIsolated) {
      throw new Error('Cross-origin isolation is off. Use HTTPS or localhost, check that '
        + 'coi-serviceworker.js is next to index.html, avoid private browsing, and reload.');
    }
    if (typeof initialSetup !== 'function') throw new Error(`${SHELL_JS} did not load.`);

    for (const path of [ENGINE_JS, ENGINE_WASM]) {
      const response = await fetch(path, { method: 'HEAD' });
      if (!response.ok) throw new Error(`Cannot load ${path} (HTTP ${response.status}). Names are case-sensitive.`);
    }
  }

  function configureShell(rootBytes) {
    // Config, ROOT, Module and setConfiguration come from boxedwine-shell.js.
    const query = [
      'auto=false', // wait, so the game files can be copied in first
      `resolution=${$('resolution').value}`,
      `sound=${$('sound').checked}`,
    ];
    Config.urlParams = query.join('&');

    // Hand the loader the cached base image instead of letting it fetch one.
    const originalLoadFile = window.loadFile;
    window.loadFile = (prefix, name, callback) => {
      if (name !== ROOT_ZIP) return originalLoadFile(prefix, name, callback);
      callback(rootBytes);
      rootBytes = null;
    };

    ROOT = WINE_ROOT;
    const originalSetConfiguration = window.setConfiguration;
    window.setConfiguration = () => {
      originalSetConfiguration();
      Config.rootZipFile = ROOT_ZIP;
      Config.d_drive = GAME_DRIVE;
    };

    Module.locateFile = (name) => name;
    Module.mainScriptUrlOrBlob = new URL(ENGINE_JS, location.href).href; // used by worker threads
    Module.canvas.width = 640;
    Module.canvas.height = 480;
  }

  function loadEngine() {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = ENGINE_JS;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Could not load ${ENGINE_JS}.`));
      document.body.append(script);
    });
  }

  // The loader reveals its (hidden) Start button once the filesystem is ready.
  function waitUntilReady() {
    const since = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setInterval(() => {
        const text = $('status').textContent;
        if ($('startbtn').style.display !== 'none') {
          clearInterval(timer);
          resolve();
        } else if (text.startsWith('Exception')) {
          clearInterval(timer);
          reject(new Error('Boxedwine hit an error. Check the browser console.'));
        } else if (Date.now() - since > READY_TIMEOUT_MS) {
          clearInterval(timer);
          reject(new Error('Boxedwine did not finish loading. Check the browser console.'));
        } else if (text) {
          $('dock-status').textContent = `Boxedwine: ${text}`;
        }
      }, 300);
    });
  }

  // ---------- Installing games ----------

  const driveRoot = () => Config.d_drive;
  const markerPath = () => driveRoot() + MARKER;

  function readInstall() {
    try {
      return JSON.parse(FS.readFile(markerPath(), { encoding: 'utf8' }));
    } catch {
      return null;
    }
  }

  const syncStorage = () => new Promise((resolve, reject) => {
    log('Writing the emulator drives to IndexedDB…', 'storage');
    FS.syncfs(false, (error) => {
      log(error ? `Drive save failed: ${error.message || error}` : 'Drives saved.', 'storage');
      if (error) reject(error);
      else resolve();
    });
  });

  function removeTree(path) {
    let stat;
    try { stat = FS.stat(path); } catch { return; } // nothing there
    if (FS.isDir(stat.mode)) {
      for (const name of FS.readdir(path)) {
        if (name !== '.' && name !== '..') removeTree(`${path}/${name}`);
      }
      FS.rmdir(path);
    } else {
      FS.unlink(path);
    }
  }

  async function rememberSaved(record) {
    savedGame = record;
    showSaved();
    try {
      await cacheRequest('readwrite', (store) => (record ? store.put(record, SAVED_KEY) : store.delete(SAVED_KEY)));
    } catch (error) {
      log(`Could not update the saved-game record: ${error.message}`, 'storage');
    }
  }

  // The old game is removed before the new one is copied, so that both are never
  // held in memory at once (that matters on an iPad). Anything wrong with the zip
  // that can be seen from its file list is rejected before anything is removed.
  async function installFiles(source) {
    let items;
    if (source.type === 'zip') {
      const list = await listZip(source.file);
      log(`Zip contains ${list.length} files`, 'files');
      if (list.some((entry) => entry.encrypted)) throw new Error('Password-protected zips are not supported.');
      const odd = list.find((entry) => entry.method !== 0 && entry.method !== 8);
      if (odd) throw new Error(`Unsupported zip compression (method ${odd.method}). Re-zip with normal compression.`);
      if (!window.DecompressionStream && list.some((entry) => entry.method === 8)) {
        throw new Error('This browser is too old to unzip files. Update it.');
      }
      items = list.map((entry) => ({ path: entry.path, read: () => readEntry(source.file, entry) }));
    } else {
      items = source.files.map(({ file, path }) => ({
        path: safePath(path), read: async () => new Uint8Array(await file.arrayBuffer()),
      }));
    }

    const programs = items.filter((item) => /\.(exe|bat)$/i.test(item.path));
    if (!programs.length) throw new Error('No .exe or .bat file was found.');

    const target = `${driveRoot()}/${GAME_DIR}`;
    const exeFiles = programs.map((item) => `/${GAME_DIR}/${item.path}`);
    const record = { name: source.name, savedAt: new Date().toISOString(), exeFiles };

    log(`Replacing the saved game with ${source.name}`, 'files');
    await rememberSaved({ name: source.name, incomplete: true });
    removeTree(markerPath()); // no marker means no usable install
    removeTree(target);
    await syncStorage().catch(() => {});

    try {
      for (const [index, item] of items.entries()) {
        $('dock-status').textContent = `Copying ${index + 1} of ${items.length}…`;
        const data = await item.read();
        const path = `${target}/${item.path}`;
        FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
        FS.writeFile(path, data);
        log(`${index + 1}/${items.length} ${item.path} (${data.length} bytes)`, 'files');
      }
    } catch (error) {
      removeTree(target);
      await syncStorage().catch(() => {});
      await rememberSaved(null);
      throw new Error(`Installing failed: ${error.message || error} Press "Stop and reload", then choose a working .zip.`);
    }

    FS.writeFile(markerPath(), JSON.stringify(record));
    try {
      await syncStorage();
      await rememberSaved(record);
      navigator.storage?.persist?.().catch(() => {});
      $('picked').textContent = `Installed ${source.name}.`;
    } catch (error) {
      log(`Storage error: ${error.message || error}`, 'storage');
      $('picked').textContent = 'Warning: the browser could not save this game. It may be incomplete after reload.';
    }
    return exeFiles;
  }

  function deleteDatabase(name) {
    return new Promise((resolve, reject) => {
      log(`Deleting IndexedDB ${name}`, 'storage');
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Close other tabs with this site, then reload and try again.'));
    });
  }

  // Only available before Launch, while the engine does not have the drives open.
  async function clearSavedGame() {
    if (started) return;
    const ok = window.confirm(`Delete the saved game${savedGame ? ` "${savedGame.name}"` : ''}, `
      + 'including its scores, replays and Wine settings?');
    if (!ok) return;
    $('clear-save').disabled = true;
    $('launch').disabled = true;
    try {
      await deleteDatabase(GAME_DRIVE);
      await deleteDatabase(WINE_ROOT);
      await rememberSaved(null);
      $('zip').value = '';
      $('folder').value = '';
      choose(null);
      setStatus('Saved game cleared. The base Wine image and button layout were kept.');
    } catch (error) {
      showSaved();
      setStatus(`Could not clear the saved game: ${error.message}`, true);
    } finally {
      $('launch').disabled = false;
    }
  }

  async function loadSavedRecord() {
    try {
      savedGame = (await cacheRequest('readonly', (store) => store.get(SAVED_KEY))) || null;
    } catch (error) {
      savedGame = undefined;
      log(`Could not read the saved-game record: ${error.message}`, 'storage');
    }
    log(`Saved game: ${savedGame ? savedGame.name : savedGame === null ? 'none' : 'unknown'}`, 'storage');
    showSaved();
    if (selection) choose(selection);
  }

  const baseName = (path) => path.split('/').pop().toLowerCase();
  const folderOf = (path) => path.slice(0, path.lastIndexOf('/'));

  // Preselects the game, or custom.exe from the same folder when the toggle is on.
  function selectProgram() {
    if (!exeList.length) return;
    // The game itself, preferring the least deeply nested copy.
    const main = exeList.filter((path) => MAIN_EXE.test(baseName(path)))
      .sort((a, b) => a.split('/').length - b.split('/').length)[0];
    const list = $('exe');
    $('run-exe').disabled = false;

    if ($('custom').checked) {
      const customs = exeList.filter((path) => baseName(path) === 'custom.exe');
      const custom = customs.find((path) => main && folderOf(path) === folderOf(main)) || customs[0];
      if (!custom) {
        $('run-exe').disabled = true;
        setStatus('custom.exe was not found. Turn the toggle off, or pick a program from the list.', true);
        return;
      }
      list.value = custom;
      setStatus('custom.exe selected. Press Run.');
    } else if (main) {
      list.value = main;
      setStatus('Ready. Check the program, then press Run.');
    } else {
      const other = exeList.find((path) => baseName(path) !== 'custom.exe');
      if (other) list.value = other;
      setStatus('Pick the game program from the list, then press Run.');
    }
  }

  function showPrograms(exeFiles) {
    exeList = exeFiles;
    log(`Programs found: ${exeFiles.join(', ')}`, 'files');
    $('exe').replaceChildren(...exeFiles.map((path) => new Option(path, path)));
    $('exe-picker').hidden = false;
    selectProgram();
  }

  // ---------- Virtual keyboard and mouse ----------
  // The engine's SDL layer listens for ordinary DOM events, so synthetic ones are used.

  const KEYS = {
    ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40],
    ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39],
    KeyZ: ['z', 90], KeyX: ['x', 88], KeyC: ['c', 67],
    ShiftLeft: ['Shift', 16, 1], Escape: ['Escape', 27],
  };
  const MIN_HOLD_MS = 60; // a very quick tap must still be seen by the game

  const holders = new Map(); // code -> Set of whatever is holding that key
  const downAt = new Map();  // codes the game currently sees as pressed
  const releases = new Map();

  function sendKey(type, code) {
    const [key, keyCode, location = 0] = KEYS[code];
    const event = new KeyboardEvent(type, {
      key, code, location, bubbles: true, cancelable: true,
      shiftKey: downAt.has('ShiftLeft'),
    });
    for (const name of ['keyCode', 'which']) Object.defineProperty(event, name, { get: () => keyCode });
    log(`sent ${type} ${code}`, 'input');
    $('canvas').dispatchEvent(event); // bubbles on to document and window
  }

  function keyUpNow(code) {
    clearTimeout(releases.get(code));
    releases.delete(code);
    if (!downAt.delete(code)) return;
    sendKey('keyup', code);
  }

  function press(code, source) {
    if (!holders.has(code)) holders.set(code, new Set());
    holders.get(code).add(source);
    clearTimeout(releases.get(code));
    releases.delete(code);
    if (!downAt.has(code)) {
      downAt.set(code, performance.now());
      sendKey('keydown', code);
    }
  }

  function release(code, source) {
    const set = holders.get(code);
    if (!set?.delete(source) || set.size || !downAt.has(code)) return;
    const wait = MIN_HOLD_MS - (performance.now() - downAt.get(code));
    if (wait > 0) releases.set(code, setTimeout(() => keyUpNow(code), wait));
    else keyUpNow(code);
  }

  // Taps are queued so one click finishes before the next one moves the pointer.
  let clickQueue = Promise.resolve();
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function sendMouse(type, clientX, clientY, buttons) {
    log(`sent ${type} at ${Math.round(clientX)},${Math.round(clientY)}`, 'input');
    $('canvas').dispatchEvent(new MouseEvent(type, {
      clientX, clientY, button: 0, buttons, bubbles: true, cancelable: true, view: window,
    }));
  }

  function tapCanvas(x, y) {
    const rect = $('canvas').getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return; // black bars
    log(`Tap at game pixel ${Math.floor((x - rect.left) * $('canvas').width / rect.width)}, `
      + `${Math.floor((y - rect.top) * $('canvas').height / rect.height)}`);
    clickQueue = clickQueue.then(async () => {
      // SDL takes the position from mouse movement only, and scales it to the game
      // itself. So send the on-screen point unscaled: move first, then click.
      sendMouse('mousemove', x, y, 0);
      await pause(50);
      sendMouse('mousedown', x, y, 1);
      await pause(80);
      sendMouse('mouseup', x, y, 0);
      await pause(30);
    });
  }

  // ---------- Touch overlay ----------

  // Every control registers how to let go. Toggles are kept apart: they are meant to
  // stay on after the finger lifts, so lost-finger cleanup must not touch them.
  const fingerResets = [];
  const toggleResets = [];
  let editing = false;

  function releaseFingers() {
    for (const reset of fingerResets) reset();
  }

  function releaseAll() {
    releaseFingers();
    for (const reset of toggleResets) reset();
    holders.clear();
    for (const code of [...downAt.keys()]) keyUpNow(code);
  }

  // Tracks each finger separately. The end of a touch is also watched on the window,
  // in case the control itself never hears about it.
  function onPointers(element, { down, move, up }) {
    const active = new Set();
    const end = (e) => { if (active.delete(e.pointerId)) up?.(e); };

    element.addEventListener('pointerdown', (e) => {
      if (editing || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      active.add(e.pointerId);
      try { element.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      down?.(e);
    });
    element.addEventListener('pointermove', (e) => {
      if (!active.has(e.pointerId)) return;
      // A mouse that moves with no button down has already been released.
      if (e.pointerType === 'mouse' && e.buttons === 0) end(e);
      else move?.(e);
    });
    element.addEventListener('lostpointercapture', end);
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, end, true);
    fingerResets.push(() => active.clear());
  }

  function setupJoystick() {
    const stick = $('joystick');
    // Eight 45-degree sectors, clockwise from "right".
    const SECTORS = [
      ['ArrowRight'], ['ArrowRight', 'ArrowDown'], ['ArrowDown'], ['ArrowDown', 'ArrowLeft'],
      ['ArrowLeft'], ['ArrowLeft', 'ArrowUp'], ['ArrowUp'], ['ArrowUp', 'ArrowRight'],
    ];
    const STEP = Math.PI / 4;
    let owner = null; // only one finger steers
    let sector = null;
    let held = [];

    function apply(next) {
      for (const code of held) if (!next.includes(code)) release(code, 'joystick');
      for (const code of next) if (!held.includes(code)) press(code, 'joystick');
      held = next;
    }

    function steer(e) {
      if (e.pointerId !== owner) return;
      const rect = stick.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width / 2);
      const dy = e.clientY - (rect.top + rect.height / 2);
      const radius = rect.width / 2;
      const distance = Math.hypot(dx, dy);
      const reach = radius * 0.6;
      const scale = distance > reach ? reach / distance : 1;
      $('knob').style.transform = `translate(calc(-50% + ${dx * scale}px), calc(-50% + ${dy * scale}px))`;

      if (distance < radius * 0.22) { // centre dead zone
        sector = null;
        apply([]);
        return;
      }
      const angle = Math.atan2(dy, dx);
      // Keep the current direction until the thumb is clearly past its edge (no flicker).
      const off = sector === null ? Infinity
        : Math.abs(Math.atan2(Math.sin(angle - sector * STEP), Math.cos(angle - sector * STEP)));
      if (off > STEP / 2 + 0.09) sector = (Math.round(angle / STEP) + 8) % 8;
      apply(SECTORS[sector]);
    }

    function reset() {
      owner = null;
      sector = null;
      apply([]);
      stick.classList.remove('held');
      $('knob').style.transform = '';
    }

    onPointers(stick, {
      down: (e) => {
        if (owner !== null) return;
        owner = e.pointerId;
        stick.classList.add('held');
        steer(e);
      },
      move: steer,
      up: (e) => { if (e.pointerId === owner) reset(); },
    });
    fingerResets.push(reset);
  }

  function setupButtons() {
    for (const button of document.querySelectorAll('#controls [data-key]')) {
      const code = button.dataset.key;
      const source = button.id;
      const fingers = new Set();
      let retrigger = null;

      const letGo = () => {
        clearTimeout(retrigger);
        fingers.clear();
        button.classList.remove('held');
        release(code, source);
      };

      onPointers(button, {
        down: (e) => {
          fingers.add(e.pointerId);
          button.classList.add('held');
          // With auto fire on, Z is already down: lift it briefly so this tap registers.
          if (code === 'KeyZ' && holders.get(code)?.has('auto-fire')) {
            holders.get(code).clear();
            keyUpNow(code);
            clearTimeout(retrigger);
            retrigger = setTimeout(() => {
              if ($('auto-fire').getAttribute('aria-pressed') === 'true') press(code, 'auto-fire');
              if (fingers.size) press(code, source);
            }, MIN_HOLD_MS);
          } else {
            press(code, source);
          }
        },
        up: (e) => {
          fingers.delete(e.pointerId);
          if (fingers.size) return;
          button.classList.remove('held');
          release(code, source);
        },
      });
      fingerResets.push(letGo);
    }

    for (const [id, code] of [['auto-fire', 'KeyZ'], ['focus-lock', 'ShiftLeft']]) {
      const toggle = $(id);
      onPointers(toggle, {
        down: () => {
          const on = toggle.getAttribute('aria-pressed') !== 'true';
          toggle.setAttribute('aria-pressed', String(on));
          if (on) press(code, id);
          else release(code, id);
        },
      });
      toggleResets.push(() => toggle.setAttribute('aria-pressed', 'false'));
    }
  }

  // Two safety nets against stuck buttons.
  function guardAgainstStuckFingers() {
    // 1. A new "primary" touch means no other finger is on the screen, so anything
    //    still held is left over. This runs before the control handles the new touch.
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' && e.isPrimary) releaseFingers();
    }, true);
    // 2. When the browser reports that no touches remain, let everything go.
    for (const type of ['touchend', 'touchcancel']) {
      window.addEventListener(type, (e) => {
        if (e.touches.length === 0) setTimeout(releaseFingers, 0); // after pointerup
      }, { capture: true, passive: true });
    }
  }

  // ---------- Touch layout editor ----------
  // Sizes are in "units" that scale with the game box. A default position is measured
  // from a corner; a moved control stores its centre as a fraction of the box.

  const DEFAULTS = {
    joystick: { w: 3.1, h: 3.1, left: 1.75, bottom: 1.75 },
    'key-z': { w: 1.35, h: 1.35, right: 0.9, bottom: 0.9 },
    'key-x': { w: 1.2, h: 1.2, right: 2.4, bottom: 0.9 },
    'key-shift': { w: 1.2, h: 1.2, right: 0.9, bottom: 2.4 },
    'key-c': { w: 1.2, h: 1.2, right: 2.4, bottom: 2.4 },
    'focus-lock': { w: 1.05, h: 1.05, right: 0.9, bottom: 3.75 },
    'auto-fire': { w: 1.05, h: 1.05, right: 2.4, bottom: 3.75 },
    esc: { w: 1.3, h: 0.85, right: 0.85, top: 0.65 },
  };

  let layout = {}; // id -> { x, y, scale }, only for controls the user changed
  let selected = null;
  let drag = null;

  function loadLayout() {
    try {
      const data = JSON.parse(localStorage.getItem(LAYOUT_KEY)) || {};
      for (const id of Object.keys(DEFAULTS)) {
        const item = data[id];
        if (!item || !Number.isFinite(item.scale)) continue;
        const placed = Number.isFinite(item.x) && Number.isFinite(item.y);
        layout[id] = { scale: Math.min(2, Math.max(0.5, item.scale)), ...(placed && { x: item.x, y: item.y }) };
      }
    } catch { /* use the defaults */ }
  }

  function saveLayout() {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* not saved */ }
  }

  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

  function placeControl(id) {
    const area = $('controls');
    const width = area.clientWidth;
    const height = area.clientHeight;
    if (!width || !height) return; // hidden; the ResizeObserver will call again

    const unit = clamp(Math.min(width, height) * 0.095, 34, 72);
    const base = DEFAULTS[id];
    const custom = layout[id] || {};
    const scale = custom.scale || 1;
    const w = base.w * unit * scale;
    const h = base.h * unit * scale;

    let cx;
    let cy;
    if (custom.x !== undefined) {
      cx = custom.x * width;
      cy = custom.y * height;
    } else {
      cx = base.left !== undefined ? base.left * unit : width - base.right * unit;
      cy = base.top !== undefined ? base.top * unit : height - base.bottom * unit;
    }

    const element = $(id);
    element.style.width = `${w}px`;
    element.style.height = `${h}px`;
    element.style.left = `${clamp(cx - w / 2, 0, width - w)}px`; // always fully on screen
    element.style.top = `${clamp(cy - h / 2, 0, height - h)}px`;
    element.style.fontSize = `${unit * scale * (element.classList.contains('toggle') ? 0.25 : 0.34)}px`;
  }

  function placeAll() {
    for (const id of Object.keys(DEFAULTS)) placeControl(id);
  }

  const centreOf = (element) => ({
    x: element.offsetLeft + element.offsetWidth / 2,
    y: element.offsetTop + element.offsetHeight / 2,
  });

  // Keeps the panel from covering the control being worked on.
  function placeEditor() {
    const nearTop = selected && centreOf($(selected)).y < $('controls').clientHeight * 0.45;
    $('editor').classList.toggle('low', Boolean(nearTop));
  }

  function selectControl(id) {
    if (selected) $(selected).classList.remove('selected');
    selected = id;
    const size = $('size');
    size.disabled = !id;
    if (id) {
      $(id).classList.add('selected');
      size.value = Math.round((layout[id]?.scale || 1) * 100);
      $('editor-label').textContent = `${$(id).dataset.name}: ${size.value}%`;
    } else {
      size.value = 100;
      $('editor-label').textContent = 'Tap a button to select it. Drag to move.';
    }
    placeEditor();
  }

  function setEditing(on) {
    if (on === editing) return;
    releaseAll();
    editing = on;
    drag = null;
    $('overlay').classList.toggle('editing', on);
    $('editor').hidden = !on;
    $('edit-controls').setAttribute('aria-pressed', String(on));
    selectControl(null);
    if (!on) saveLayout();
  }

  function setupEditor() {
    for (const id of Object.keys(DEFAULTS)) {
      const element = $(id);

      element.addEventListener('pointerdown', (e) => {
        if (!editing || drag) return; // one control moves at a time
        e.preventDefault();
        selectControl(id);
        try { element.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
        drag = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY, from: centreOf(element), moved: false };
      });

      element.addEventListener('pointermove', (e) => {
        if (!drag || drag.id !== id || drag.pointer !== e.pointerId) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 5) return; // a plain tap must not nudge it
        drag.moved = true;
        const width = $('controls').clientWidth;
        const height = $('controls').clientHeight;
        const halfW = element.offsetWidth / 2;
        const halfH = element.offsetHeight / 2;
        layout[id] = {
          scale: layout[id]?.scale || 1,
          x: clamp(drag.from.x + dx, halfW, width - halfW) / width,
          y: clamp(drag.from.y + dy, halfH, height - halfH) / height,
        };
        placeControl(id);
      });

      element.addEventListener('lostpointercapture', (e) => endDrag(e));
    }

    function endDrag(e) {
      if (!drag || drag.pointer !== e.pointerId) return;
      drag = null;
      placeEditor();
      saveLayout();
    }
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, endDrag, true);
    // Drop a drag whose end never arrived.
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' && e.isPrimary) drag = null;
    }, true);

    $('size').addEventListener('input', () => {
      if (!selected) return;
      layout[selected] = { ...layout[selected], scale: Number($('size').value) / 100 };
      placeControl(selected);
      $('editor-label').textContent = `${$(selected).dataset.name}: ${$('size').value}%`;
    });
    $('size').addEventListener('change', saveLayout);

    $('edit-controls').addEventListener('click', () => setEditing(!editing));
    $('done-editing').addEventListener('click', () => setEditing(false));
    $('reset-layout').addEventListener('click', () => {
      if (!window.confirm('Put every button back to its default place and size?')) return;
      layout = {};
      saveLayout();
      placeAll();
      selectControl(null);
    });

    new ResizeObserver(() => { placeAll(); placeEditor(); }).observe($('controls'));
  }

  // The controls are on screen whenever they are switched on, even before a game
  // runs, so they can be arranged first.
  function showOverlay() {
    releaseAll();
    const show = $('show-touch').checked;
    if (!show) setEditing(false);
    $('overlay').hidden = !show;
    $('placeholder').hidden = running;
  }

  function setExpanded(on) {
    releaseAll();
    $('game-container').classList.toggle('expanded', on);
    document.body.classList.toggle('locked', on);
    $('exit-expand').hidden = !on;
  }

  function setupTouch() {
    loadLayout();
    setupJoystick();
    setupButtons();
    setupEditor();
    guardAgainstStuckFingers();
    onPointers($('tap-layer'), { down: (e) => tapCanvas(e.clientX, e.clientY) });
    // While editing, tapping empty space is the one thing that clears the selection.
    $('tap-layer').addEventListener('pointerdown', (e) => {
      if (!editing) return;
      e.preventDefault();
      if (!drag) selectControl(null);
    });

    const container = $('game-container');
    // Stops Safari's zoom, scroll, magnifier and long-press gestures. Pointer events still
    // fire. The editor and corner buttons are left alone so the slider and taps work.
    for (const type of ['touchstart', 'touchmove', 'touchend', 'gesturestart', 'gesturechange',
      'dblclick', 'contextmenu', 'selectstart']) {
      container.addEventListener(type, (e) => {
        if (e.target.closest?.('#editor, #edit-controls, #exit-expand')) return;
        if (e.cancelable) e.preventDefault();
      }, { passive: false });
    }

    // Never leave a key stuck when the page loses focus or the screen turns.
    window.addEventListener('blur', releaseAll);
    window.addEventListener('pagehide', releaseAll);
    window.addEventListener('orientationchange', releaseAll);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      releaseAll();
      if (running) syncStorage().catch((error) => log(`Save error: ${error.message || error}`));
    });
    showOverlay();
  }

  // ---------- Launch, run, stop ----------

  async function launch(event) {
    event.preventDefault();
    if (started) return;
    if (!selection && (savedGame === null || savedGame?.incomplete)) {
      setStatus('There is no complete saved game. Choose a .zip first.', true);
      return;
    }
    if (!baseImage) startBaseImage(); // retry after an earlier failure

    saveSettings();
    started = true;
    lockSetup();
    showSaved();

    try {
      setStatus('Checking Boxedwine files…');
      await checkFiles();
      $('base-reload').disabled = true;
      setStatus('Waiting for the base Wine image…');
      const rootBytes = await baseImage;
      configureShell(rootBytes);
      baseImage = null; // the engine has its own reference now
      setStatus('Loading Boxedwine…');
      await loadEngine();
      engineLoaded = true;
      await waitUntilReady();
      $('stop').disabled = false;

      let exeFiles;
      if (selection) { // a newly chosen zip always replaces the saved game
        $('stop').disabled = true; // do not reload halfway through a copy
        exeFiles = await installFiles(selection);
        $('stop').disabled = false;
      } else {
        const saved = readInstall();
        if (!saved) {
          await rememberSaved(null);
          throw new Error('The saved game is missing. Press "Stop and reload", then choose a .zip.');
        }
        if (saved.name !== savedGame?.name) await rememberSaved(saved);
        log(`Using saved game ${saved.name}`, 'files');
        exeFiles = saved.exeFiles;
      }
      showPrograms(exeFiles);
    } catch (error) {
      if (!engineLoaded) $('base-reload').disabled = true;
      $('stop').disabled = false;
      setStatus(error.message || String(error), true);
    }
  }

  function runProgram() {
    try {
      // 26R1's own env parameter keeps literal quote marks, so set the value directly.
      if ($('japanese').checked) Config.envProp = 'LANG=ja_JP.UTF-8';
      $('placeholder').hidden = true;
      $('exe-picker').hidden = true;
      $('fullscreen').disabled = false;
      log(`Running ${$('exe').value}; resolution ${$('resolution').value}, sound ${$('sound').checked}, Japanese locale ${$('japanese').checked}`);
      execute($('exe').value);
      $('custom').disabled = true;
      running = true;
      showOverlay();
      $('canvas').focus();
      setStatus('Started.');
    } catch (error) {
      setStatus(`Could not start the program: ${error.message}. Press "Stop and reload".`, true);
    }
  }

  // A running engine cannot be unloaded, so stopping means saving and reloading.
  async function stop() {
    $('stop').disabled = true;
    releaseAll();
    if (engineLoaded && window.FS) {
      setStatus('Saving…');
      try {
        await Promise.race([
          syncStorage(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 10000)),
        ]);
      } catch (error) {
        const leave = window.confirm('Saving could not be confirmed. Reload anyway? Recent progress may be lost.');
        if (!leave) {
          $('stop').disabled = false;
          setStatus(`Not reloaded. Save error: ${error.message || error}`, true);
          return;
        }
      }
    }
    started = false; // skips the leave-page warning
    location.reload();
  }

  // ---------- Setup ----------

  function init() {
    setupLogButtons();
    $('zip').value = '';
    $('folder').value = '';
    $('clear-save').addEventListener('click', clearSavedGame);
    loadSavedRecord();
    // Default the overlay on for touch screens; a saved choice overrides this.
    $('show-touch').checked = navigator.maxTouchPoints > 0;
    loadSettings();
    setupTouch();
    startBaseImage();
    $('base-reload').addEventListener('click', () => startBaseImage(true));
    $('custom').addEventListener('change', selectProgram);
    $('show-touch').addEventListener('change', showOverlay);

    $('setup').addEventListener('submit', launch);
    $('setup').addEventListener('change', saveSettings);
    $('stop').addEventListener('click', stop);
    $('run-exe').addEventListener('click', runProgram);

    // iPad Safari: the file dialog must be opened directly from a tap.
    $('pick-zip').addEventListener('click', () => $('zip').click());
    $('zip').addEventListener('change', (e) => onZip(e.target.files[0]));
    $('folder').addEventListener('change', (e) => onFolder(e.target.files));

    const drop = $('drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      log(`Dropped: ${Array.from(e.dataTransfer.files, (f) => f.name).join(', ')}`, 'files');
      if (!started) onZip(e.dataTransfer.files[0]);
    });
    // A file dropped anywhere else should not navigate away from the page.
    for (const type of ['dragover', 'drop']) {
      window.addEventListener(type, (e) => e.preventDefault());
    }

    $('fullscreen').addEventListener('click', () => setExpanded(true));
    $('exit-expand').addEventListener('click', () => setExpanded(false));

    window.addEventListener('beforeunload', (e) => {
      if (started) e.preventDefault();
    });
  }

  startLogging();
  init();
})();
