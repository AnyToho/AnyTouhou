// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
'use strict';

// Some engine builds keep their memory in a private variable. Remember it when the engine's
// WebAssembly module is created so the memory reporter can still see how big it is.
(() => {
  const keep = (result) => {
    try {
      const instance = result && (result.instance || result);
      const memory = instance && instance.exports && instance.exports.memory;
      if (memory instanceof WebAssembly.Memory) window.__dockEngineMemory = memory;
    } catch { /* not the engine */ }
    return result;
  };
  for (const name of ['instantiate', 'instantiateStreaming']) {
    const original = WebAssembly[name];
    if (typeof original !== 'function') continue;
    WebAssembly[name] = function (...args) { return original.apply(this, args).then(keep); };
  }
})();

// Launcher for the Boxedwine 26R2 multiThreadedJit web build (Direct3D 9 and below through WebGL).
// Needs archive.js, games.js, storage.js and installer.js to be loaded first.
// Wrapped in a function because boxedwine-shell.js defines many globals (select, files, execute…).
(() => {
  // Engine files sit next to index.html. Paths are relative, so project pages work too.
  // Test switches, all optional, set in the page address (for example ?engine=jit&glthread=0):
  //   engine=jit (default) | multiThreadedJit | multiThreaded | release | jitLegacy | jitLegacyNoTail | releaseLegacy | jitLegacyNoTailO3 | jitLegacyNoTailProf | jitLegacyNoTailLean | jitLean   which engine build to run.
  //                   jitLegacyNoTailO3 is jitLegacyNoTail with the engine's own code compiled harder (-O3); it uses the same JIT cache.
  //                   jitLegacyNoTailLean is jitLegacyNoTail with smaller JIT code (engine-patches/0002), jitLean is jit with the same change; ?lean=1 picks them.
  //                   jitLegacyNoTailProf is jitLegacyNoTail with the engine's timing counters on: it logs a long "[WASM JIT profile]" line every 5 seconds and runs without the JIT cache (the cache does not fit it), so expect a slow start.
  //                   jitLegacy is picked automatically in browsers without the newer exception format (Safari before 18.4).
  //   jitkeep=1       with the merged JIT cache, keep the engine's copies of blocks it translates during play (memory + storage), as before 20261216c
  //   lean=1          test switch: use less memory (see LEAN below); added 2026-12-25
  //   jitshare=1      engines jit and jitLegacy also use the merged JIT cache recorded on jitLegacyNoTail (default before 20261216d; off now because it gave rougher frame pacing on Android)
  //   track=1         full tracker: measures every part of every picture and makes one file at Stop (anytouhou-tracker.js); track=times: only picture lengths
  //   games=many      play any number of games in turn: only the last one is kept whole, the scores and replays of every game stay (see MANY_GAMES below)
  //   original=0      with games=many: do not look for the original program and do not leave out DLLs of mods
  //   watch=off       switch off the page's own diagnostics (stall watch, [jit] lines, memory report), to see whether they cost any speed
  //   glthread=0      draw Direct3D on the main thread instead of the engine's GL thread
  //   autopilot=1     hide the picture and play by itself (menus, then shooting and moving about) for autominutes=N minutes (default 4) after autowait=N seconds (default 45); for recording the JIT cache without watching
  //   record=1        record the JIT cache; a button then saves a Wine-only copy (see saveJitCache)
  //   lazy=1          keep the game's big files (music and so on) in browser storage and read them when the game asks, not in memory (see createLazyFiles); lazybgm=1 means the same
  //   english=0       turn the install-time English text patch (TH06 dialogue and endings) off
  //   patch=stream    test switch: get the English patch from the Touhou Patch Center's servers (thcrap-stream.js). Added 2026-12-28
  //   images=0        keep the English text patch but leave the menu and picture translations off (TH06)
  //   hold=N          touch controls: a key stays down at least N ms (default 30; 110 was the old value)
  //   lazycache=N     with lazy: MB of recently read blocks kept in memory (default 16)
  //   lazymin=N       with lazy: only files of at least N KB are lazy (default 4096)
  //   glstats=1       count WebGL calls, frame copies and emulated instructions per frame; "[gl]" lines every 5 s (see installGlStats)
  //   reg=sound       test switch: overlay reg-sound.zip = the near-empty registry Wine builds itself + the MMDeviceEnumerator class, so sound works
  //   reg=minimal     test switch: hide the base image's registry so Wine builds a near-empty one (the state before build j; no sound)
  //   d3d8wrap=off     start without the Direct3D 8 wrapper (radapt0 is the default since build 20261224b, merge was from 20261210c)
  //   d3d8wrap=merge|adaptive|drop|skip4|rprof|rhold|rprof2|rlog|rstats|rsplit|radapt|radapt0|rfuse|off   the Direct3D 8 wrapper in front of the emulator's d3d8.dll (radapt0 is the default, d3d8wrap=merge gives the previous one; the game's own files stay untouched).
  //                   drop (test switch, same wrapper build as merge, d3d8wrap.cfg says mode=drop): every draw call returns at once, so the
  //                   picture is broken but the game and sound run; shows what a frame costs without drawing ("[d3d8wrap] ... dropped=N" counts them);
  //                   skip4 (test switch, same build, d3d8wrap.cfg says mode=skip n=4): only every 4th frame is drawn (draws, Clear and Present are dropped
  //                   in between), the game stays visible but choppy; the 3 of 4 frames without drawing show what the game itself costs;
  //                   rprof, rhold, rprof2, rlog (test switches, wrapper build r, d3d8wrap/build-r/): the same merging, plus a "[d3d8wrap] prof ms/frame:" line every 5 s that
  //                   says where a frame's time goes (present / render, with the part inside Wine's Direct3D / post = game logic and its frame limiter);
  //                   rprof = merge + timing; rhold = merge + hold=1 (fewer Direct3D state calls around each merged batch) + timing; rprof2 = hold=1 + the finer timing
  //                   (merged draw calls vs state calls vs the wrapper's own work); rlog = no merging, timing only (the baseline); rstats = rhold + stats=1 (also reports which render states and
  //                   stage changes cut a merged run, so the report lines for "run-breaks" and "changes" are filled in); rsplit = rhold with maxbatch=4 (test only: a merged batch is flushed after 4 draws,
  //                   so the same scene gets extra flushes; shows what one flush costs, build s, d3d8wrap/build-s/); radapt = rstats + the adaptive reordering layer on top (d3d8adaptive/build-b/, fixed so 2D sprites no longer
  //                   end merged batches); compare its flushes per frame and fps with rhold on the same scene. Build q (merge) is unchanged.
  //                   radapt0 = the same files as radapt, only d3d8wrap.cfg differs (no stopwatch, no statistics: prof and stats off, as in merge), so the run has no measuring cost; its log has the fps lines but no timing split (added 2026-12-24; the default since build 20261224b).
  //                   rfuse = radapt0 with a new layer and merge DLL (d3d8adaptive/build-d/, d3d8wrap/build-t/) that work each 3D sprite out once instead of twice; same picture, same settings (test switch, added 2026-12-24).
  //                   Other values are ignored and the log says so. The older test zips (log, skip2, skip3, merge0, merge2d) were removed on 2026-12-17.
  //                   Notes on what the wrapper does:
  //                   merge: join consecutive same-state draws into one triangle list: DrawPrimitiveUP sprites, and DrawPrimitive from small
  //                   vertex buffers with WORLD/TEXTURE0 baked into the vertices (TH06's bullets); a changing texture factor is moved into
  //                   per-vertex colour when that is exact (see d3d8wrap.c); merge0: without moving the factor into vertices; merge2d: without the 3D part
  //   skipFrameFPS=N  the engine's own frame-skip option (0 to 50)
  //   audioFreq=22050 sound mix rate in Hz (the shell accepts 11025 or 22050; with ?sound=new also 44100, which is the default there)
  //   sound=old       the sound and engine from before 2026-12-29 (add lean=1 for old sound with less memory). sound=new is the default (see SOUND below); sound=dll: only the new dsound.dll, on the engine without the helper
  //   cpu=p2|p3       report an older Pentium II or III instead of the default CPU
  //   wasmModuleBroker=0   turn off the engine's JIT module broker
  //   safe-memory=true     the engine's slower, safer memory mode
  //   disableWasmJitForWrittenCode=true   do not JIT code a program writes itself
  // The log also gets a "[memory]" line whenever the memory use changes by 8 MB or more (see startMemoryReporter).
  const PAGE_PARAMS = new URLSearchParams(location.search);
  const ENGINE_VARIANTS = ['multiThreadedJit', 'multiThreaded', 'jit', 'release', 'jitLegacy', 'jitLegacyNoTail', 'releaseLegacy', 'jitLegacyNoTailO3', 'jitLegacyNoTailProf', 'jitLegacyNoTailLean', 'jitLean', 'jitLegacyNoTailTrack', 'jitLegacyNoTailSnd', 'jitSnd'];
  const LEGACY_VARIANTS = ['jitLegacy', 'jitLegacyNoTail', 'releaseLegacy', 'jitLegacyNoTailO3', 'jitLegacyNoTailProf', 'jitLegacyNoTailLean', 'jitLegacyNoTailTrack', 'jitLegacyNoTailSnd']; // made with the older exception format
  // Which WebAssembly exception format this browser understands. These are two tiny modules that
  // only validate where the format is known: one returns an exnref value (Chrome/Edge 137+, Firefox
  // 131+, Safari 18.4+), the other uses the older try block (Chrome 95+, Firefox 100+, Safari 15.2+).
  const wasmValid = (bytes) => { try { return WebAssembly.validate(new Uint8Array(bytes)); } catch (error) { return false; } };
  const HEAD = [0, 97, 115, 109, 1, 0, 0, 0];
  const SUPPORTS_NEW_EH = wasmValid([...HEAD, 1, 5, 1, 96, 0, 1, 105]);
  const SUPPORTS_OLD_EH = wasmValid([...HEAD, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 7, 1, 5, 0, 6, 64, 11, 11]);
  // Browsers without the newer format get the single-thread JIT build made with the older one.
  // Safari/WebKit before 18.4 (every iPhone and iPad browser too) accepts wasm tail calls but runs them wrongly (the first JIT block crashes Wine), so they never get the tail-call build.
  const IS_WEBKIT_ENGINE = /AppleWebKit/.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(navigator.userAgent);
  const SUPPORTS_TAIL_CALLS = wasmValid([...HEAD, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 0x12, 0, 11]); // return_call
  let VARIANT = ENGINE_VARIANTS.includes(PAGE_PARAMS.get('engine')) ? PAGE_PARAMS.get('engine') : 'jit';
  if (!SUPPORTS_NEW_EH && !LEGACY_VARIANTS.includes(VARIANT)) VARIANT = (SUPPORTS_TAIL_CALLS && !IS_WEBKIT_ENGINE) ? 'jitLegacy' : 'jitLegacyNoTail'; // old Safari/WebKit or no tail calls: the build without them
  // ?lean=1: test switch, use less memory. The Wine image and the big game files (music) stay in browser storage, the page
  // makes the browser drop unused memory (tidyMemory), and the engine is replaced by a build that makes smaller JIT code
  // (engine-patches/0002, with its own merged cache). Added 2026-12-25; the music, tidying and the smaller engine for
  // Android and computers (jitLean) 2026-12-27.
  // ?track=1 or ?track=times: the full tracker (anytouhou-tracker.js). It has its own engine build, which is the iPad's lean one
  // plus measuring points, so it always comes with ?lean=1. The log then keeps every line. Added 2026-12-28.
  const TRACK = !!window.AnyTouhouTracker;
  // ?sound=new: Wine's dsound.dll with AnyTouhou's changes (dsound-fix.zip: silent sounds are not converted, and the engine
  // does the rest), an engine build that can do it in native code (engine-patches/0004), 44,100 Hz instead of 11,025, and
  // the browser's sound output is started by the tap on Run instead of the first touch in the game. The engine build is
  // the lean one plus that patch, so it comes with ?lean=1. Added 2026-12-28.
  // The default since build 20261229b. ?sound=old goes back. An engine picked by hand (?engine=), the tracker and cache
  // recording keep the old sound unless ?sound=new is given, so they still run exactly the engine they ask for.
  const SOUND = (() => {
    const value = PAGE_PARAMS.get('sound');
    if (value === 'new' || value === 'dll') return value;
    return value === 'old' || TRACK || PAGE_PARAMS.has('engine') || PAGE_PARAMS.get('record') === '1' ? '' : 'new';
  })();
  const SOUND_ZIP = SOUND ? 'dsound-fix.zip' : '';
  const LEAN = TRACK || SOUND !== '' || PAGE_PARAMS.get('lean') === '1';
  if (LEAN) VARIANT = { jit: 'jitLean', jitLegacy: 'jitLegacyNoTailLean', jitLegacyNoTail: 'jitLegacyNoTailLean' }[VARIANT] || VARIANT;
  if (SOUND === 'new') VARIANT = { jitLean: 'jitSnd', jitLegacyNoTailLean: 'jitLegacyNoTailSnd' }[VARIANT] || VARIANT;
  if (TRACK) VARIANT = 'jitLegacyNoTailTrack';
  const SOUND_ENGINE = VARIANT === 'jitSnd' || VARIANT === 'jitLegacyNoTailSnd';
  // Flat file names, so every file can be uploaded without folders.
  const IS_TOUCH_APPLE = /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1; // iPads report as Macintosh
  // Devices where every megabyte counts: Apple touch devices, and anything that says it has 4 GB or less
  // (Chrome and Edge report navigator.deviceMemory, rounded and capped at 8). Android browsers that say
  // nothing (Firefox) are treated as low memory too. Other computers keep the files in memory.
  const IS_ANDROID = /Android/.test(navigator.userAgent);
  const DEVICE_MEMORY_GB = Number(navigator.deviceMemory) || 0;
  const LOW_MEMORY_DEVICE = IS_TOUCH_APPLE || (DEVICE_MEMORY_GB > 0 ? DEVICE_MEMORY_GB <= 4 : IS_ANDROID);
  const COARSE_POINTER = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches; // a finger, not a mouse
  const RECORDING = PAGE_PARAMS.get('record') === '1'; // test switch: record the JIT cache
  const REG_MINIMAL = PAGE_PARAMS.get('reg') === 'minimal'; // test switch: hide the base image's registry, as before build j
  // Wine starts from reg-sound.zip, the near-empty registry plus the sound device class.
  // The base image's full registry makes Wine start differently and Safari kills the tab
  // on the iPad. reg=full is the test switch for the old behaviour.
  const REG_SOUND = !REG_MINIMAL && PAGE_PARAMS.get('reg') !== 'full';
  const WATCH_OFF = PAGE_PARAMS.get('watch') === 'off'; // test switch: none of the page's own diagnostics run (for comparing speed with and without them)
  const AUTOPILOT = PAGE_PARAMS.get('autopilot') === '1'; // test switch: hide the picture and play by itself
  const D3D8WRAP = (() => { // Direct3D 8 wrapper in front of the emulator's d3d8.dll: radapt0 is the default (breaks=1 needs merge); d3d8wrap=off starts without it
    const value = PAGE_PARAMS.get('d3d8wrap');
    if (['off', 'none', '0'].includes(value)) return '';
    return ['merge', 'adaptive', 'drop', 'skip4', 'rprof', 'rhold', 'rprof2', 'rlog', 'rstats', 'rsplit', 'radapt', 'radapt0', 'rfuse'].includes(value) ? value : PAGE_PARAMS.get('breaks') === '1' ? 'merge' : 'radapt0';
  })();
  const D3D8WRAP_IGNORED = (() => { // a ?d3d8wrap= value this build does not know; logged at start so a test never runs the default by accident
    const value = PAGE_PARAMS.get('d3d8wrap');
    return value !== null && !['off', 'none', '0', 'merge', 'adaptive', 'drop', 'skip4', 'rprof', 'rhold', 'rprof2', 'rlog', 'rstats', 'rsplit', 'radapt', 'radapt0', 'rfuse'].includes(value) ? value : '';
  })();
  // adaptive: a test layer above the merge wrapper that also reorders draws where the picture cannot change (d3d8adaptive/).
  // breaks=1: record what stops the merge wrapper from bundling draws, and keep every log line.
  const BREAKS = PAGE_PARAMS.get('breaks') === '1' && D3D8WRAP === 'merge';
  const ENGLISH = PAGE_PARAMS.get('english') !== '0'; // install-time English text patch for TH06 (thcrap-bake.js); ?english=0 turns it off
  const ENGLISH_IMAGES = PAGE_PARAMS.get('images') !== '0'; // menu, HUD and title picture translations; ?images=0 turns them off
  const STREAM = ENGLISH && PAGE_PARAMS.get('patch') === 'stream'; // see thcrap-stream.js
  // Games that have a text and picture handler in thcrap-bake.js. Other games start as they are.
  const ENGLISH_GAMES = new Set(['th06']);
  // Old flat layout, used only when thcrap/repos/ is not on the site: these picture and layout files are looked
  // for in patches/th06-en-img/ first and next to index.html second; a missing file is skipped.
  const LEGACY_ENGLISH_IMAGE_FILES = [
    'ascii.png', 'front.png', 'music00.png', 'replay00.png', 'result00.png', 'result02.png', 'result03.png',
    'select01.png', 'select02.png', 'select03.png', 'select04.png', 'select05.png', 'slpl00b.png', 'slpl01b.png',
    'staff01.png', 'staff02.png', 'staff03.png', 'ti_bgm.png', 'ti_bossname.png', 'ti_bosstitle.png', 'ti_sttitle.png',
    'title02.png', 'title03.png', 'title04.png', 'title04s.png', 'th06logo.jpg',
    'front.anm', 'music01.anm', 'music02.anm', 'replay00.anm', 'result01.anm', 'text.anm',
    'title01.anm', 'title01s.anm', 'title04.anm', 'title04s.anm',
  ];
  const BUILD_ID = '20261230c';

  // Fetches one file of the site as bytes; null when it is not there.
  async function fetchSiteBytes(url) {
    try {
      const reply = await fetch(`${url}${url.includes('?') ? '&' : '?'}v=${BUILD_ID}`);
      return reply.ok ? new Uint8Array(await reply.arrayBuffer()) : null;
    } catch { return null; }
  }

  // The English patch data for one game: thcrap's own folder layout first (thcrap/repos/...), the old flat
  // files (patches/th06-en.json plus loose pictures) only when that folder is not on the site.
  async function loadEnglishData(game) {
    const english = { patches: {}, log: (text) => log(text, 'english') };
    let found = null;
    if (STREAM && Dock.thcrapStream) {
      const stream = await Dock.thcrapStream.create({ game, crc32: Dock.thcrapRepos.crc32, fetchLocal: fetchSiteBytes, log: english.log });
      found = await Dock.thcrapRepos.load({ fetchBytes: stream.fetchBytes, game, log: english.log });
      await stream.finish();
    } else if (Dock.thcrapRepos) found = await Dock.thcrapRepos.load({ fetchBytes: fetchSiteBytes, game, log: english.log });
    if (found && Object.keys(found.patches).length) {
      english.patches = found.patches;
      if (ENGLISH_IMAGES && Object.keys(found.images).length) english.images = found.images;
      else if (!ENGLISH_IMAGES) log('English pictures are off (?images=0).', 'english');
      english.source = STREAM ? 'Touhou Patch Center' : 'thcrap/repos';
      return english;
    }
    log('thcrap/repos/ is not on the site; using the older flat patch files.', 'english');
    let response = await fetch(`patches/th06-en.json?v=${BUILD_ID}`);
    if (!response.ok) response = await fetch(`th06-en.json?v=${BUILD_ID}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    english.patches = await response.json();
    english.source = 'flat files';
    if (ENGLISH_IMAGES) {
      const images = {};
      await Promise.all(LEGACY_ENGLISH_IMAGE_FILES.map(async (name) => {
        for (const where of ['patches/th06-en-img/', '']) {
          const bytes = await fetchSiteBytes(`${where}${name}`);
          if (bytes) { images[name] = bytes; return; }
        }
      }));
      const have = Object.keys(images).length;
      if (have) english.images = images;
      log(have ? `English picture files loaded: ${have} of ${LEGACY_ENGLISH_IMAGE_FILES.length}.` : 'No English picture files were found on the site, so menu pictures stay Japanese.', 'english');
    } else {
      log('English pictures are off (?images=0).', 'english');
    }
    return english;
  }
  const D3D8WRAP_ZIP = D3D8WRAP ? `d3d8wrap-${BREAKS ? 'breaks' : D3D8WRAP}.zip` : ''; // overlay: C:/webgl/d3d8.dll (the wrapper), d3d8_real.dll (the original) and C:/d3d8wrap.cfg
  if (AUTOPILOT) document.documentElement.classList.add('blind');
  const ENGINE_BASE = { multiThreadedJit: 'boxedwine', jitLegacy: 'boxedwine-jit-legacy', jitLegacyNoTail: 'boxedwine-jit-legacy-notail', releaseLegacy: 'boxedwine-release-legacy', jitLegacyNoTailO3: 'boxedwine-jit-legacy-notail-o3', jitLegacyNoTailProf: 'boxedwine-jit-legacy-notail-prof', jitLegacyNoTailLean: 'boxedwine-jit-legacy-notail-lean', jitLean: 'boxedwine-jit-lean', jitLegacyNoTailTrack: 'boxedwine-jit-legacy-notail-track', jitLegacyNoTailSnd: 'boxedwine-jit-legacy-notail-snd', jitSnd: 'boxedwine-jit-snd' }[VARIANT] || `boxedwine-${VARIANT}`;
  // The engine's JavaScript glue carries AnyTouhou patches (shared JIT cache groups, 20261216c), so it is fetched per build.
  const ENGINE_JS = `${ENGINE_BASE}.js?v=${BUILD_ID}`;
  // Each engine build gets its own JIT cache file; the page asks for that one first (see the fetch hook).
  // ?jitfrom=<engine> is a test switch: use the cache files made for another engine build (they only exist for
  // jitLegacyNoTail so far). The page checks nothing about whether they fit, so try it on a spare run first.
  // jitLean and jitLegacyNoTailLean generate the same blocks (only the engine's own code differs), so with ?jitshare=1
  // jitLean uses the other one's file. Not by default: 4.6 ms per frame with it, 4.0 without (Chrome 158, 3 runs each).
  const JIT_FILE_VARIANT = ENGINE_VARIANTS.includes(PAGE_PARAMS.get('jitfrom')) ? PAGE_PARAMS.get('jitfrom') : (VARIANT === 'jitLean' || VARIANT === 'jitSnd') && PAGE_PARAMS.get('jitshare') === '1' ? 'jitLegacyNoTailLean' : VARIANT === 'jitLegacyNoTailTrack' || VARIANT === 'jitLegacyNoTailSnd' ? 'jitLegacyNoTailLean' : VARIANT === 'jitSnd' ? 'jitLean' : VARIANT;
  const JIT_STORE_VARIANT = TRACK || VARIANT === 'jitLegacyNoTailSnd' ? 'jitLegacyNoTailLean' : VARIANT === 'jitSnd' ? 'jitLean' : VARIANT; // the tracker and sound builds run the lean build's stored blocks
  const SHARED_CACHE_SOURCE = 'jitLegacyNoTail'; // the engine build the merged caches were recorded on
  // Builds that use those caches as well. jitLegacyNoTailO3 makes the same kind of code (no tail calls), so it always
  // does. jit and jitLegacy only with ?jitshare=1: they make faster tail-call code themselves, and on a Galaxy S25 FE
  // (Chrome 154) the borrowed no-tail-call code gave rougher frame pacing (71.7% of frames on time against 77.8%
  // without it, same build 20261216c; build 14n without a cache: 78.9%), at the cost of about twice the live code.
  const SHARED_CACHE_VARIANTS = ['jitLegacyNoTailO3', ...(PAGE_PARAMS.get('jitshare') === '1' ? ['jit', 'jitLegacy'] : [])];
  const JIT_CACHE_FILE = `wasm-jit-modules-${JIT_FILE_VARIANT}.zip`;
  const ENGINE_WASM = `${ENGINE_BASE}.wasm?v=${BUILD_ID}`; // must always match its .js (AnyTouhou-patched engines since 20261216c)
  const SHELL_JS = 'boxedwine-shell.js'; // loaded by index.html
  const ROOT_ZIP = 'boxedwine.zip';      // name the engine sees
  const ROOT_ZIP_URL = 'https://huggingface.co/datasets/AnyToho/boxedwine-base/resolve/main/TinyCore15Wine11.0-web-ja.zip';
  const ROOT_ZIP_APPROX_BYTES = 102.3e6;  // used only if the server sends no length
  const CACHE_DB = 'danmaku-dock-cache';
  const CACHE_STORE = 'files';
  const LAYOUT_KEY = 'danmaku-dock-touch-layout';

  // The game drive is plain memory now; the installed game lives in storage.js's
  // library. The Wine drive is still an IDBFS database with this name.
  const GAME_DRIVE = '/d_drive-game';
  const WINE_ROOT = '/root-w11'; // new name: the Wine 6.0 prefix in '/root-game' must not be reused
  const OLD_DATABASES = /^\/(d_drive|root)-(game|other|th\d\d)$/; // made by earlier versions
  const OLD_RECORD_KEY = 'saved-game';
  const GAME_DIR = 'game';
  const MAIN_EXE = /^(th\d{2,3}e?|東方紅魔郷)\.exe$/i;
  const REPORT_KEY = 'anytouhou-last-report';
  const NOTICE_KEY = 'anytouhou-notice';
  const LOCK_NAME = 'anytouhou-library';
  // With ?games=many every game has a database of its own: anytouhou-library-th07 and so on. The game
  // installed before this existed stays in HOME_LIBRARY, unmoved. A page without the switch only knows
  // HOME_LIBRARY, and its clean-up deletes every install there but the current one, so games must not share it.
  // ONE GAME: only the game played last is kept whole. When another one is installed or started, the files of the
  // others are removed and only their saves stay, each in its game's own database (manifest.savesOnly, see
  // freeGame in installer.js). The player's .zip brings such a game back, with its saves.
  const MANY_GAMES = PAGE_PARAMS.get('games') === 'many';
  const FIND_ORIGINAL = MANY_GAMES && PAGE_PARAMS.get('original') !== '0'; // see choose in games.js
  const HOME_LIBRARY = 'anytouhou-library';
  const SLOT_PREFIX = `${HOME_LIBRARY}-`;
  const SLOTS_KEY = 'anytouhou-game-slots';   // database names, for browsers that cannot list databases
  const ACTIVE_KEY = 'anytouhou-active-game'; // database name of the game played last
  const REPAIR_KEY = 'anytouhou-repair';      // id of an install that turned out to be damaged
  const SAVE_EVERY_MS = 1500;
  const LOG_KEY = 'danmaku-dock-log';
  const LOG_MAX = 20000;        // lines kept for Copy and Download
  const LOG_HEAD = 4000;        // the first lines are never trimmed, so the start of a run survives
  const LOG_SHOWN = 600;        // lines shown on screen (a big textarea re-laid-out several times a second costs frames while the game runs)

  const SETTINGS_KEY = 'danmaku-dock-settings';
  const SAVED_FIELDS = ['resolution', 'sound', 'japanese', 'custom', 'show-touch'];
  const READY_TIMEOUT_MS = 5 * 60 * 1000;

  const $ = (id) => document.getElementById(id);

  let selection = null; // { file, name }: the chosen .zip
  let started = false;  // the engine can only be started once per page load
  let engineLoaded = false;
  let baseLoading = false;
  let savedGame;          // { name, legacy? }; null = none, undefined = unknown
  let playViews = [];     // ?games=many: which program each game in the install is played with
  let savedGames = [];    // ?games=many: [{ library, id, title, name, manifest }]
  let leftovers = false;  // data from earlier versions that Clear Saved Game removes
  let manifest = null;    // the install loaded into the emulator
  let saveSync = null;
  let saveTimer = null;
  let installAbort = null;
  let lastReport = null;
  let startup = Promise.resolve();
  let exeList = [];
  let running = false;    // true once a program has been started
  // ?lean=1: help the browser throw away what is no longer used. Safari's collector mostly looks at the size of
  // the JavaScript heap, so hundreds of MB of unused emulator memory and compiled code can wait for a long time. After a
  // reload even the whole emulator of the page before may stay (measured in WebKit 18.2: up to 2.7 GB instead of 1.2 GB).
  // WebKit does run a full collection by itself when a page creates several WebAssembly memories, because it only allows
  // a few at a time. They are reserved address space that nobody writes to, so they take no real memory. Canary objects
  // show when the collection has happened. (Two other ways were tried and dropped: large empty ArrayBuffers, which WebKit
  // sometimes does fill, and removing iframes, which leave objects of their own behind.)
  // Chrome does the same: 26 ms after the first such memory an unused 200 MB was gone, against 5 s without (Chrome 158).
  // This runs while nobody plays: at page start, after loading, and in Safari twice while Wine and the game start. ?tidy=0: off.
  const NEEDS_NUDGE = LEAN && typeof WeakRef === 'function' && PAGE_PARAMS.get('tidy') !== '0';
  let tidying = null;
  function tidyMemory(reason) {
    if (!NEEDS_NUDGE) return Promise.resolve(false);
    tidying ||= (async () => {
      const started = performance.now();
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const COUNT = 16;
      const canaries = () => Array.from({ length: COUNT }, (_, n) => ({ canary: n }));
      const watch = (list) => list.map((c) => new WeakRef(c));
      let rounds = 0;
      let longest = 0;
      // Half of a group is enough: browsers also keep objects whose address happens to be on the stack.
      const until = async (refs) => {
        while (refs.filter((r) => r.deref()).length > COUNT / 2) {
          if (rounds >= 40) return false;
          rounds++;
          // Chrome collects inside the next call, and an object looked at in this task would survive that.
          if (!IS_WEBKIT_ENGINE) await pause(0);
          const t0 = performance.now();
          try { new WebAssembly.Memory({ initial: 8192, maximum: 8192 }); } catch { /* no room: the browser has just collected */ }
          longest = Math.max(longest, performance.now() - t0);
          await pause(30); // a WeakRef that was looked at stays alive until the current task ends
        }
        return true;
      };
      let ok = false;
      try {
        // Any collection removes new objects. Those that survived one are only removed by a full one.
        const holder = { old: canaries() };
        const old = watch(holder.old);
        ok = await until(watch(canaries()));
        if (ok) { holder.old = null; ok = await until(old); }
      } catch (error) { log(`Lean: tidying stopped (${error.message || error}).`, 'memory'); }
      log(`Lean: memory tidied ${reason}: ${ok ? 'full collection done' : 'no full collection seen'} after ${Math.round(performance.now() - started)} ms (${rounds} rounds, longest pause ${Math.round(longest)} ms).`, 'memory');
      return ok;
    })().finally(() => { tidying = null; });
    return tidying;
  }

  let leanFile = null;    // ?lean=1: the Wine image as a file in browser storage
  let baseImage = null;   // Promise<Uint8Array> for boxedwine.zip (a Blob with ?lean=1)

  // ---------- JIT cache read on demand ----------
  // The engine's own loader unpacks every block of wasm-jit-modules.zip at start-up (and, in the
  // single-thread builds, compiles every one of them at once). For 18,720 blocks that is 130 MB of
  // raw bytes plus the compiled copies, and it kills an iPad tab before the game starts. While the
  // game runs the engine only asks for a block by name (Module.wasmJitCache.get(key)) when it is
  // about to translate that code. So the page unpacks the cache once into browser storage (disk),
  // answers the engine's own request for the zip with "not found", and gives the engine a Map that
  // reads a block from storage at the moment it is asked for. ?jitcache=eager keeps the engine's
  // loader, ?jitcache=off uses no cache, ?jitcache=reload unpacks the zip again.
  const LAZY_JIT_DB = 'anytouhou-jit-cache';
  const LAZY_JIT_PACK = 4 * 1048576;      // blocks are stored in packs of about this size
  const LAZY_JIT_WINDOW = 96 * 1024;      // a read from storage brings this much (about 14 blocks)
  // Every block the engine takes from the cache becomes its own wasm module. The engine's normal
  // translation merges about 15 blocks into one module (21,000 blocks in ~1,450 modules), so serving
  // all 18,720 blocks on its own made an iPad tab die with ~9,500 modules, at the game menu. Only
  // the largest blocks, the ones that cost most to translate, are served; ?jitmax=N sets how many.
  const LAZY_JIT_MAX = PAGE_PARAMS.get('jitmax') === 'all' ? Infinity : (Number(PAGE_PARAMS.get('jitmax')) > 0 ? Math.floor(Number(PAGE_PARAMS.get('jitmax'))) : 2000);
  const LAZY_JIT_FORMAT = 2;              // stored index layout; a different number means unpack again
  const LAZY_JIT_BATCH = 48;              // blocks inflated at the same time while unpacking
  const LAZY_JIT_VARIANTS = ['jit', 'jitLegacy', 'jitLegacyNoTail', 'jitLegacyNoTailO3', 'jitLegacyNoTailLean', 'jitLean', 'jitLegacyNoTailTrack', 'jitLegacyNoTailSnd', 'jitSnd']; // single-thread builds; the others register blocks natively
  const JIT_NAME = /^(v\d+-[0-9a-f]+-[0-9a-f]+)\.wasm$/;
  const lazyJit = {
    mode: ['eager', 'off', 'reload', 'flat'].includes(PAGE_PARAMS.get('jitcache')) ? PAGE_PARAMS.get('jitcache') : (VARIANT === 'jitLegacyNoTailProf' ? 'off' : 'lazy'),
    block: false, // true: the engine's own request for the zip gets "not found"
    grouped: '', // name of the merged cache the engine loads itself, when there is one
    ready: false, blocks: 0, served: 0, reads: 0, windowHits: 0, bytes: 0, ms: 0, failures: 0, consecutive: 0, pauseUntil: 0, timer: null, shown: '',
  };
  if (lazyJit.mode === 'off') lazyJit.block = true;
  const lazyMapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;

  // Reads a piece of a stored Blob at once (the same trick the lazy game files use).
  function jitSyncRead(blob, start, end) {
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

  // Looks like the engine's Map, but a block that is not in memory is read from storage on get().
  class LazyJitMap extends Map {
    constructor(index, packs) {
      super();
      this.packs = []; // the stored packs; a read never spans two of them
      let start = 0;
      for (const blob of packs) { this.packs.push({ start, end: start + blob.size, blob }); start += blob.size; }
      this.pending = new Map(); // key -> [offset, length] of blocks that are only in storage
      this.windows = [];        // the last few pieces read from storage, newest first
      // The blocks with the most operations come first; only the first LAZY_JIT_MAX are served.
      const ranked = index.slice().sort((a, b) => (b[3] - a[3]) || (b[2] - a[2]));
      for (const [key, offset, length] of ranked.slice(0, LAZY_JIT_MAX)) this.pending.set(key, [offset, length]);
    }

    get size() { return lazyMapSize.call(this) + this.pending.size; }

    has(key) { return super.has(key) || this.pending.has(key); }

    // A stored read costs about the same for 100 bytes as for 50 KB, and blocks of one function sit
    // next to each other (the store is sorted by address), so each read brings a window of neighbours.
    read(offset, length) {
      for (let i = 0; i < this.windows.length; i++) {
        const w = this.windows[i];
        if (offset >= w.start && offset + length <= w.start + w.bytes.length) {
          if (i) { this.windows.splice(i, 1); this.windows.unshift(w); }
          lazyJit.windowHits++;
          return w.bytes.slice(offset - w.start, offset - w.start + length);
        }
      }
      const pack = this.packs.find((p) => offset >= p.start && offset + length <= p.end);
      if (!pack) throw new Error(`block at ${offset} is outside the stored packs`);
      if (length >= LAZY_JIT_WINDOW) return jitSyncRead(pack.blob, offset - pack.start, offset - pack.start + length);
      const start = Math.max(pack.start, offset - LAZY_JIT_WINDOW / 4);
      const end = Math.min(pack.end, Math.max(offset + length, start + LAZY_JIT_WINDOW));
      const bytes = jitSyncRead(pack.blob, start - pack.start, end - pack.start);
      this.windows.unshift({ start, bytes });
      if (this.windows.length > 4) this.windows.pop();
      return bytes.slice(offset - start, offset - start + length);
    }

    get(key) {
      const own = super.get(key);
      if (own !== undefined) return own;
      const where = this.pending.get(key);
      const started = performance.now();
      if (!where || started < lazyJit.pauseUntil) return undefined;
      try {
        const bytes = this.read(where[0], where[1]);
        lazyJit.reads++;
        lazyJit.bytes += bytes.length;
        lazyJit.ms += performance.now() - started;
        lazyJit.consecutive = 0;
        return bytes;
      } catch (error) {
        // A browser can refuse stored reads for a moment when very many come with no pause at all
        // (the cleanup of finished requests waits for the page's next turn). The engine translates
        // that code itself, and storage is left alone for a short while before the next try.
        lazyJit.failures++;
        lazyJit.consecutive++;
        lazyJit.pauseUntil = started + Math.min(250 * lazyJit.consecutive, 5000);
        if (lazyJit.failures <= 3) log(`JIT cache: could not read block ${key} from storage: ${error.message || error}`, 'jit');
        return undefined;
      }
    }

    // Blocks the engine translated itself are not kept: it only stores them for a later export,
    // and keeping about 140 MB of them in memory is what made recording heavy.
    set(key) { this.pending.delete(key); return this; }

    delete(key) { const was = this.pending.delete(key); return super.delete(key) || was; }

    clear() { super.clear(); } // the stored blocks stay; the shell clears the Map once at start-up
  }

  // Merged cache, normal play (not ?record=1): with a cache loaded the engine runs in its "persistence" mode, and in
  // that mode it keeps a copy of every block it translates during play in a JavaScript map AND writes it into
  // browser storage. Both only serve a later export (record mode); the storage copy is even wiped at the next start.
  // On the iPad (2026-12-16 kernel panic: no free RAM, 400 MB free storage) that was ~70 MB of memory that is never
  // freed and ~70 MB of storage writes per session. With the merged cache the map holds nothing else (the shell
  // imports 0 single blocks into it), so here it keeps nothing, and the store is not written once play has begun.
  // ?jitkeep=1 keeps the engine's own behaviour, to compare.
  const JIT_KEEP = PAGE_PARAMS.get('jitkeep') === '1';
  const jitNoKeep = { dropped: 0, droppedBytes: 0, live: false };
  function installGroupedNoKeep() {
    if (JIT_KEEP || RECORDING || typeof Module === 'undefined') return;
    class NoKeepMap extends Map {
      set(key, value) {
        jitNoKeep.live = true;
        jitNoKeep.dropped++;
        jitNoKeep.droppedBytes += (value && value.byteLength) || 0;
        return this;
      }
    }
    const map = new NoKeepMap();
    Object.defineProperty(Module, 'wasmJitCache', {
      configurable: true,
      enumerable: true,
      get: () => map,
      set: (value) => { if (value instanceof Map) for (const [k, v] of value) Map.prototype.set.call(map, k, v); },
    });
    let db = null;
    Object.defineProperty(Module, 'wasmJitDb', {
      configurable: true,
      enumerable: true,
      get: () => (jitNoKeep.live ? null : db),   // the shell clears the store at start-up; nothing is written during play
      set: (value) => { db = value; },
    });
    if (LEAN) Module.wasmJitDropSaves = true; // the lean engine then does not even copy them
    log('JIT cache: blocks translated during play are not kept in memory or written to browser storage (?jitkeep=1 keeps them)', 'jit');
  }

  function installLazyJitMap(map) {
    let current = map;
    Object.defineProperty(Module, 'wasmJitCache', {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (value) => {
        if (value !== map && value instanceof Map) for (const [k, v] of value) map.set(k, v);
        current = map; // the shell makes a fresh Map at start-up; the stored blocks must stay in use
      },
    });
    lazyJit.timer = setInterval(() => {
      const text = `${lazyJit.reads} of ${lazyJit.served} served blocks used (${lazyJit.windowHits} from the last storage read, ${(lazyJit.bytes / 1048576).toFixed(1)} MB, ${Math.round(lazyJit.ms)} ms waiting in total, ${lazyJit.failures} failures)`;
      if (text !== lazyJit.shown) { lazyJit.shown = text; log(`JIT cache on demand: ${text}`, 'jit'); }
    }, 15000);
  }

  function lazyJitDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(LAZY_JIT_DB, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('packs'); request.result.createObjectStore('meta'); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // One transaction; resolves when it has committed. fn(stores) may return a request to read.
  function lazyJitTx(db, names, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      let request;
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('storage write was aborted'));
      request = fn(...names.map((name) => tx.objectStore(name)));
    });
  }

  function readZipDirectory(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('This is not a complete zip file.');
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const decoder = new TextDecoder();
    const list = [];
    for (let n = 0; n < count; n++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw new Error('The zip file directory is damaged.');
      const nameLength = view.getUint16(at + 28, true);
      const local = view.getUint32(at + 42, true);
      const entry = {
        method: view.getUint16(at + 10, true),
        packed: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
        start: 0,
      };
      entry.start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      list.push(entry);
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return list;
  }

  async function inflateEntry(bytes, entry) {
    const packed = bytes.subarray(entry.start, entry.start + entry.packed);
    if (entry.method === 0) return packed.slice();
    if (entry.method !== 8) throw new Error(`${entry.name}: unsupported zip method ${entry.method}`);
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Which cache file is there, and what identifies this version of it.
  async function findJitCacheFile() {
    for (const name of [JIT_CACHE_FILE, 'wasm-jit-modules.zip']) {
      const url = new URL(name, location.href); // a URL object, so the fetch hook leaves it alone
      try {
        const head = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
        if (!head.ok) continue;
        const stamp = ['content-length', 'etag', 'last-modified'].map((h) => head.headers.get(h) || '').join('|');
        return { url, name, stamp };
      } catch (error) {
        log(`JIT cache: could not check ${name}: ${error.message || error}`, 'jit');
      }
    }
    return null;
  }

  async function lazyJitLoadStored(db, file) {
    const info = await lazyJitTx(db, ['meta'], 'readonly', (meta) => meta.get('info'));
    if (!info || info.complete !== true || info.format !== LAZY_JIT_FORMAT || info.stamp !== file.stamp || info.variant !== JIT_STORE_VARIANT) return null;
    const packs = await lazyJitTx(db, ['packs'], 'readonly', (store) => store.getAll());
    if (packs.length !== info.packs || packs.reduce((sum, blob) => sum + blob.size, 0) !== info.bytes) return null;
    const text = await lazyJitTx(db, ['meta'], 'readonly', (meta) => meta.get('index'));
    return { packs, index: JSON.parse(text), info };
  }

  async function lazyJitImport(db, file) {
    setStatus(`Unpacking the JIT cache into browser storage (one time, ${file.name})…`);
    const started = performance.now();
    const response = await fetch(file.url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${file.name}: HTTP ${response.status}`);
    const zip = new Uint8Array(await response.arrayBuffer());
    log(`JIT cache: downloaded ${file.name}, ${(zip.length / 1048576).toFixed(1)} MB`, 'jit');
    const everything = readZipDirectory(zip);
    const list = everything.filter((entry) => JIT_NAME.test(entry.name) && entry.size > 0);
    if (!list.length) throw new Error('The zip has no JIT blocks in it.');
    const operations = new Map(); // key -> number of operations in the block
    const manifestEntry = everything.find((entry) => entry.name === 'boxedwine-jit-manifest.json');
    if (manifestEntry) {
      try {
        const text = new TextDecoder().decode(await inflateEntry(zip, manifestEntry));
        for (const row of JSON.parse(text).entries || []) operations.set(row.key, row.opCount || 0);
      } catch (error) {
        log(`JIT cache: could not read the block list (${error.message || error}); blocks will be chosen by size`, 'jit');
      }
    }
    await lazyJitTx(db, ['packs', 'meta'], 'readwrite', (packs, meta) => { packs.clear(); return meta.clear(); });
    const index = [];
    let parts = [];
    let partBytes = 0;
    let offset = 0;
    let packCount = 0;
    const flush = async () => {
      if (!parts.length) return;
      const blob = new Blob(parts);
      parts = [];
      partBytes = 0;
      const number = packCount++;
      await lazyJitTx(db, ['packs'], 'readwrite', (packs) => packs.put(blob, number));
    };
    let shown = -1;
    for (let at = 0; at < list.length; at += LAZY_JIT_BATCH) {
      const batch = list.slice(at, at + LAZY_JIT_BATCH);
      const done = await Promise.all(batch.map((entry) => inflateEntry(zip, entry)));
      for (let i = 0; i < batch.length; i++) {
        if (done[i].length !== batch[i].size) throw new Error(`${batch[i].name} unpacked to the wrong size`);
        const key = batch[i].name.replace(JIT_NAME, '$1');
        index.push([key, offset, done[i].length, operations.get(key) ?? Math.round(done[i].length / 40)]);
        offset += done[i].length;
        partBytes += done[i].length;
        parts.push(done[i]);
      }
      if (partBytes >= LAZY_JIT_PACK) await flush();
      const percent = Math.floor(((at + batch.length) / list.length) * 100);
      if (percent >= shown + 10) { shown = percent; setStatus(`Unpacking the JIT cache into browser storage: ${percent}%`); }
    }
    await flush();
    await lazyJitTx(db, ['meta'], 'readwrite', (meta) => { meta.put(JSON.stringify(index), 'index'); return meta.put({ complete: true, format: LAZY_JIT_FORMAT, stamp: file.stamp, variant: JIT_STORE_VARIANT, packs: packCount, bytes: offset, blocks: index.length, savedAt: new Date().toISOString() }, 'info'); });
    log(`JIT cache: unpacked ${index.length} blocks (${(offset / 1048576).toFixed(1)} MB) into ${packCount} stored packs in ${Math.round(performance.now() - started)} ms`, 'jit');
    return lazyJitLoadStored(db, file);
  }

  // Runs before the engine is loaded. After it, the engine's own request for the zip gets "not found".
  // The registry saved in the browser can end up broken (a registry of about 20 KB instead of 1.8 MB,
  // without the sound device classes: err:ole ... not registered, err:dsound ... 80040154, no sound).
  // Removing the saved copies is not enough: when Wine saves a .reg file, the engine also writes the
  // file's name into /root-w11/boxedwine.zip.deleted, the list of files of the base image that are
  // hidden. With the saved copy gone and the name still on that list, Wine finds no registry at all and
  // builds a nearly empty one. So the three names are taken off the list as well, and Wine starts from
  // the complete registry of the base image. The registry presets are applied on every run anyway.
  const SAVED_REGISTRY_FILES = ['system.reg', 'user.reg', 'userdef.reg'].map((f) => `${WINE_ROOT}/home/username/.wine/${f}`);
  const HIDDEN_LIST_KEY = `${WINE_ROOT}/boxedwine.zip.deleted`;
  async function discardSavedRegistry() {
    if (!window.indexedDB) return;
    try {
      let neverSaved = false;
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(WINE_ROOT);
        request.onupgradeneeded = () => { neverSaved = true; request.transaction.abort(); }; // nothing saved yet: do not create an empty database
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => (neverSaved ? resolve(null) : reject(request.error || new Error('not available')));
        request.onblocked = () => reject(new Error('blocked'));
      });
      if (!db) { log(`Wine registry: nothing saved yet, Wine starts from ${REG_SOUND ? 'reg-sound.zip (near-empty registry + sound device class)' : REG_MINIMAL ? 'a near-empty registry it builds itself' : 'the registry of the base image'}`, 'jit'); return; }
      try {
        if (!db.objectStoreNames.contains('FILE_DATA')) return;
        const removed = await new Promise((resolve, reject) => {
          const tx = db.transaction('FILE_DATA', 'readwrite');
          const store = tx.objectStore('FILE_DATA');
          const found = [];
          for (const key of SAVED_REGISTRY_FILES) {
            const get = store.get(key);
            get.onsuccess = () => {
              if (get.result === undefined) return;
              const size = get.result.contents ? (get.result.contents.length || get.result.contents.byteLength || 0) : 0;
              found.push(`${key.split('/').pop()} ${Math.round(size / 1024)} KB`);
              store.delete(key);
            };
          }
          // Wine writes the hidden-files list next to the zip that held the file: boxedwine.zip.deleted, or reg-sound.zip.deleted with reg=sound
          for (const listKey of [HIDDEN_LIST_KEY, `${WINE_ROOT}/reg-sound.zip.deleted`]) {
          if (REG_MINIMAL && listKey !== HIDDEN_LIST_KEY) continue;
          const hiddenGet = store.get(listKey);
          hiddenGet.onsuccess = () => {
            const entry = hiddenGet.result;
            if (REG_MINIMAL) {
              // test switch: hide the base image's registry again (the state before build j), so Wine builds a near-empty one
              const lines = entry && entry.contents ? new TextDecoder().decode(entry.contents).split('\n').filter((line) => line.trim()) : [];
              const want = ['system.reg', 'user.reg', 'userdef.reg'].map((f) => `/home/username/.wine/${f}`).filter((path) => !lines.includes(path));
              if (!want.length) { found.push('base registry already hidden'); return; }
              store.put({ timestamp: new Date(), mode: entry?.mode ?? 33188, ...(entry || {}), contents: new TextEncoder().encode([...lines, ...want].join('\n') + '\n') }, listKey);
              found.push(`${want.length} base registry names hidden (reg=minimal test)`);
              return;
            }
            if (!entry || !entry.contents) return;
            const lines = new TextDecoder().decode(entry.contents).split('\n');
            const kept = lines.filter((line) => !/\/\.wine\/(system|user|userdef)\.reg\s*$/.test(line));
            if (kept.length === lines.length) return;
            found.push(`${lines.length - kept.length} names taken off the hidden-files list`);
            if (kept.some((line) => line.trim())) store.put({ ...entry, contents: new TextEncoder().encode(kept.join('\n')), timestamp: new Date() }, listKey);
            else store.delete(listKey);
          };
          }
          tx.oncomplete = () => resolve(found);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('aborted'));
        });
        log(REG_MINIMAL
          ? `Wine registry: ${removed.join(', ')}; Wine builds a near-empty registry (reg=minimal test: no sound)`
          : REG_SOUND
          ? `Wine registry: ${removed.length ? removed.join(', ') : 'no saved copies'}; Wine starts from reg-sound.zip (near-empty registry + sound device class)`
          : removed.length
          ? `Wine registry: ${removed.join(', ')}; Wine starts from the complete registry of the base image`
          : 'Wine registry: no saved copies, Wine starts from the registry of the base image', 'jit');
      } finally {
        db.close();
      }
    } catch (error) {
      log(`Wine registry: could not remove the saved copies (${error && error.message || error}); sound may be missing`, 'jit');
    }
  }

  async function prepareLazyJit() {
    if (lazyJit.mode === 'eager' || lazyJit.mode === 'off' || RECORDING || !LAZY_JIT_VARIANTS.includes(VARIANT)) {
      log(`JIT cache: ${lazyJit.mode === 'off' ? 'switched off' : RECORDING ? 'recording, nothing is replayed' : lazyJit.mode === 'eager' || !LAZY_JIT_VARIANTS.includes(VARIANT) ? 'the engine loads it itself' : ''}`, 'jit');
      return;
    }
    // A merged ("grouped") cache is the engine's own format: a few hundred modules instead of one per
    // block. When wasm-jit-grouped-<engine>.zip is there the engine loads it itself.
    if (lazyJit.mode !== 'flat' && lazyJit.mode !== 'reload') {
      try {
        // ?jitbig=1: the larger merged cache (extra Wine blocks recorded with the d3d8 wrapper), if the file is there
        // The merged caches were recorded on jitLegacyNoTail, but their modules are plain WebAssembly (made without
        // tail calls), so the other single-thread builds accept them too: tested on Chrome 158 with engines jit and
        // jitLegacy (about 7,700 hits and no failed installs where no cache meant ~14,000 blocks translated live).
        // An engine's own file is used first when there is one.
        const sources = [JIT_FILE_VARIANT, ...(SHARED_CACHE_VARIANTS.includes(JIT_FILE_VARIANT) ? [SHARED_CACHE_SOURCE] : [])];
        const exists = async (file) => { const h = await fetch(new URL(file, location.href), { method: 'HEAD', cache: 'no-cache' }); return h.ok ? h : null; };
        let name = `wasm-jit-grouped-${JIT_FILE_VARIANT}.zip`;
        let head = null;
        if (PAGE_PARAMS.get('jitbig') === '1') {
          for (const source of sources) {
            const bigName = `wasm-jit-grouped-big-${source}.zip`;
            const bigHead = await exists(bigName);
            if (bigHead) { name = bigName; head = bigHead; break; }
          }
          if (!head) log('JIT cache: no larger merged cache on the server, using the normal merged cache', 'jit');
        }
        if (!head) {
          for (const source of sources) {
            const normal = `wasm-jit-grouped-${source}.zip`;
            const found = await exists(normal);
            if (found) { name = normal; head = found; break; }
          }
          if (!head) head = new Response(null, { status: 404 });
        }
        if (head.ok) {
          lazyJit.grouped = name;
          installGroupedNoKeep();
          log(`JIT cache: ${name} (${((Number(head.headers.get('content-length')) || 0) / 1048576).toFixed(1)} MB, merged modules) is loaded by the engine itself; ?jitcache=flat uses the one-block-per-module cache instead`, 'jit');
          return;
        }
      } catch (error) {
        log(`JIT cache: could not check for a merged cache: ${error.message || error}`, 'jit');
      }
    }
    let db = null;
    try {
      if (typeof DecompressionStream !== 'function') throw new Error('this browser cannot unpack zip data');
      if (!(typeof XMLHttpRequest === 'function' && (() => { try { const t = jitSyncRead(new Blob([new Uint8Array([1, 2, 3, 4])]), 1, 3); return t.length === 2 && t[0] === 2 && t[1] === 3; } catch { return false; } })())) {
        throw new Error('this browser cannot read stored data on demand');
      }
      const file = await findJitCacheFile();
      if (!file && LEAN) installGroupedNoKeep();
      if (!file) { log('JIT cache: no cache file next to the page, the game translates code itself', 'jit'); return; }
      lazyJit.block = true; // from here on the engine must never load the zip itself
      db = await lazyJitDb();
      let stored = lazyJit.mode === 'reload' ? null : await lazyJitLoadStored(db, file);
      if (stored) log(`JIT cache: ${stored.index.length} blocks already unpacked in browser storage (${file.name})`, 'jit');
      else stored = await lazyJitImport(db, file);
      if (!stored) throw new Error('the stored cache did not pass its check after unpacking');
      lazyJit.blocks = stored.index.length;
      const map = new LazyJitMap(stored.index, stored.packs);
      installLazyJitMap(map);
      lazyJit.ready = true;
      lazyJit.served = map.pending.size;
      const servedBytes = [...map.pending.values()].reduce((sum, where) => sum + where[1], 0);
      log(`JIT cache: ${map.pending.size} of ${lazyJit.blocks} blocks (the largest ones, ${(servedBytes / 1048576).toFixed(1)} MB) are read from browser storage when the engine asks for them (nothing is loaded up front; ?jitmax=N changes the number, ?jitmax=all serves every block)`, 'jit');
    } catch (error) {
      log(`JIT cache: could not prepare it (${error.message || error}). The game runs without the cache.`, 'error');
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }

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


  // ?glstats=1 (test switch): counts the WebGL calls the emulated Direct3D layer makes and the copy of
  // every finished frame to the visible canvas (the engine does that with a 2D drawImage), and logs a
  // summary every 5 seconds as "[gl]" lines. Together with the engine's own "[MIPS]" line this gives
  // the number of emulated instructions per frame. Counting adds a little work of its own, so frame
  // rates are a bit lower with it switched on; compare runs that both have it on.
  const GLSTATS = PAGE_PARAMS.get('glstats') === '1';
  const glStatsMips = { raw: 0, avg: 0 };
  let glStatsLastPresentRate = 0;
  const GL_CATEGORIES = ['draw', 'clear', 'program', 'uniform', 'state', 'buffer', 'bufferData', 'texUpload', 'texState', 'fbo', 'read', 'compile', 'sync', 'query', 'other'];
  function glCategory(name) {
    if (/^(draw|multiDraw)/.test(name)) return 'draw';
    if (/^clear(Buffer|$)/.test(name)) return 'clear';
    if (name === 'useProgram') return 'program';
    if (/^uniform/.test(name)) return 'uniform';
    if (/^(compileShader|linkProgram|shaderSource|createShader|createProgram|attachShader|detachShader|deleteShader|deleteProgram|bindAttribLocation|transformFeedbackVaryings|validateProgram)$/.test(name)) return 'compile';
    if (/^(bufferData|bufferSubData|copyBufferSubData)$/.test(name)) return 'bufferData';
    if (/^(bindBuffer|vertexAttrib|enableVertexAttribArray|disableVertexAttribArray|createBuffer|deleteBuffer|bindVertexArray|createVertexArray|deleteVertexArray)/.test(name)) return 'buffer';
    if (/^(texImage|texSubImage|compressedTex|copyTex|texStorage)/.test(name)) return 'texUpload';
    if (/^(bindTexture|activeTexture|texParameter|generateMipmap|pixelStorei|bindSampler|samplerParameter|createTexture|deleteTexture|createSampler)/.test(name)) return 'texState';
    if (/^(bindFramebuffer|framebuffer|bindRenderbuffer|renderbuffer|blitFramebuffer|drawBuffers|readBuffer|invalidate|createFramebuffer|deleteFramebuffer|createRenderbuffer|deleteRenderbuffer)/.test(name)) return 'fbo';
    if (/^(readPixels|getBufferSubData)$/.test(name)) return 'read';
    if (/^(flush|finish|fenceSync|clientWaitSync|waitSync|deleteSync|getSyncParameter)$/.test(name)) return 'sync';
    if (/^(get|is|check)/.test(name)) return 'query';
    if (/^(enable|disable|blend|depth|cull|frontFace|viewport|scissor|stencil|colorMask|polygonOffset|lineWidth|clearColor|clearDepth|clearStencil|sampleCoverage|hint)/.test(name)) return 'state';
    return 'other';
  }

  // ---------- ?jank=1: is the browser itself stalling? ----------
  // Every 5 s one "[jank]" line: gaps between requestAnimationFrame callbacks (a stalled page or
  // compositor shows up here), how late the engine's setTimeout callbacks run, and how long its
  // "run me again" messages (setImmediate shim: window.postMessage) wait. Compare with the
  // "[d3d8wrap] frame time" lines of the same 5 s window (51-100 ms frames).
  function installJank() {
    const mk = () => ({ n: 0, a: 0, b: 0, c: 0, max: 0 });
    let raf = mk(), tmo = mk(), msg = mk();
    const add = (o, v, t1, t2, t3) => { o.n++; if (v > t1) o.a++; if (v > t2) o.b++; if (v > t3) o.c++; if (v > o.max) o.max = v; };
    let last = 0;
    const tick = (ts) => { if (last) add(raf, ts - last, 25, 50, 100); last = ts; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const origSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = function (fn, delay, ...rest) {
      if (typeof fn !== 'function') return origSetTimeout(fn, delay, ...rest);
      const t0 = performance.now(), want = Number(delay) || 0;
      return origSetTimeout(function (...a) { add(tmo, Math.max(0, performance.now() - t0 - want), 10, 30, 60); return fn.apply(this, a); }, delay, ...rest);
    };
    const origPost = window.postMessage.bind(window);
    const pending = [];
    window.postMessage = function (data, ...rest) {
      if (data === 'setimmediate') pending.push(performance.now());
      return origPost(data, ...rest);
    };
    window.addEventListener('message', (e) => {
      if (e.data === 'setimmediate' && pending.length) add(msg, performance.now() - pending.shift(), 10, 25, 50);
    }, true);
    setInterval(() => {
      const f = (o, n1, n2, n3) => `n=${o.n} >${n1}ms=${o.a} >${n2}ms=${o.b} >${n3}ms=${o.c} max=${o.max.toFixed(0)}ms`;
      log(`[jank] 5 s: rAF gaps ${f(raf, 25, 50, 100)} | setTimeout late ${f(tmo, 10, 30, 60)} | message wait ${f(msg, 10, 25, 50)}`, 'jank');
      raf = mk(); tmo = mk(); msg = mk();
    }, 5000);
    log('Jank monitor on (?jank=1): [jank] lines every 5 s', 'jank');
  }

  function installGlStats() {
    const fresh = () => ({
      n: Object.fromEntries(GL_CATEGORIES.map((c) => [c, 0])),
      ms: Object.fromEntries(GL_CATEGORIES.map((c) => [c, 0])),
      bytesBuffer: 0, bytesTexture: 0, programSwitches: 0, colorClears: 0, flushes: 0,
      presents: 0, presentMs: 0, presentMax: 0, maxMs: 0, maxName: '', since: performance.now(),
    });
    let w = fresh();
    let lastProgram = null;
    const sizeOf = (args) => {
      for (let i = args.length - 1; i >= 0; i--) {
        const a = args[i];
        if (a && typeof a === 'object' && typeof a.byteLength === 'number') return a.byteLength;
        if (a && typeof a === 'object' && typeof a.width === 'number' && typeof a.height === 'number') return a.width * a.height * 4;
      }
      return typeof args[1] === 'number' ? args[1] : 0;
    };
    let wrappedCount = 0;
    for (const Context of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      if (!Context) continue;
      for (const name of Object.getOwnPropertyNames(Context.prototype)) {
        const descriptor = Object.getOwnPropertyDescriptor(Context.prototype, name);
        if (!descriptor || typeof descriptor.value !== 'function' || descriptor.value.__glstats) continue;
        const original = descriptor.value;
        const category = glCategory(name);
        const wrapper = function () {
          const t0 = performance.now();
          const result = original.apply(this, arguments);
          const dt = performance.now() - t0;
          w.n[category]++;
          w.ms[category] += dt;
          if (dt > w.maxMs) { w.maxMs = dt; w.maxName = name; }
          if (category === 'bufferData') w.bytesBuffer += sizeOf(arguments);
          else if (category === 'texUpload') w.bytesTexture += sizeOf(arguments);
          else if (name === 'useProgram') { if (arguments[0] !== lastProgram) { lastProgram = arguments[0]; w.programSwitches++; } }
          else if (name === 'clear' && (arguments[0] & 16384)) w.colorClears++;
          else if (name === 'flush') w.flushes++;
          return result;
        };
        wrapper.__glstats = true;
        Object.defineProperty(Context.prototype, name, { ...descriptor, value: wrapper });
        wrappedCount++;
      }
    }
    // The frame copy: the engine draws the WebGL canvas onto the visible 2D canvas once per frame.
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image) {
      if (!(image instanceof HTMLCanvasElement || (globalThis.OffscreenCanvas && image instanceof OffscreenCanvas))) return drawImage.apply(this, arguments);
      const t0 = performance.now();
      const result = drawImage.apply(this, arguments);
      const dt = performance.now() - t0;
      w.presents++;
      w.presentMs += dt;
      if (dt > w.presentMax) w.presentMax = dt;
      return result;
    };
    // Clock resolution matters for the timings below, so say what it is.
    const ticks = [];
    for (let i = 0, last = performance.now(); ticks.length < 5 && i < 2e6; i++) {
      const now = performance.now();
      if (now !== last) { ticks.push(now - last); last = now; }
    }
    const resolution = ticks.length ? Math.min(...ticks) * 1000 : 0;
    log(`GL statistics are on: ${wrappedCount} WebGL functions and the frame copy are counted. Clock steps of about ${resolution.toFixed(0)} µs, so the millisecond figures are rough.`, 'gl');

    const fmt = (n, digits = 0) => n.toFixed(digits);
    setInterval(() => {
      const seconds = (performance.now() - w.since) / 1000;
      const total = GL_CATEGORIES.reduce((sum, c) => sum + w.n[c], 0);
      const frames = w.presents || w.flushes || w.colorClears; // frame copies first, else one flush per frame, else colour clears
      if (!total && !frames) { w = fresh(); return; }
      const rate = frames / seconds;
      glStatsLastPresentRate = rate;
      const per = (c) => (frames ? w.n[c] / frames : w.n[c]);
      const glMs = GL_CATEGORIES.reduce((sum, c) => sum + w.ms[c], 0);
      const slow = GL_CATEGORIES.filter((c) => frames && w.ms[c] / frames >= 0.3).map((c) => `${c} ${fmt(w.ms[c] / frames, 1)}`).join(', ');
      log(`GL ${fmt(seconds, 1)} s: ${fmt(rate, 1)} frames/s (counted by ${w.presents ? 'frame copies' : w.flushes ? 'flushes' : 'colour clears'}; frame copies ${w.presents}, flushes ${w.flushes}, colour clears ${w.colorClears}); per frame: `
        + `draws ${fmt(per('draw'), 1)}, program switches ${fmt(frames ? w.programSwitches / frames : 0, 1)}, uniforms ${fmt(per('uniform'))}, `
        + `state ${fmt(per('state'))}, buffer binds ${fmt(per('buffer'))}, buffer uploads ${fmt(per('bufferData'), 1)} (${fmt(frames ? w.bytesBuffer / frames / 1024 : 0, 1)} KB), `
        + `texture uploads ${fmt(per('texUpload'), 2)} (${fmt(frames ? w.bytesTexture / frames / 1024 : 0, 1)} KB), texture state ${fmt(per('texState'))}, `
        + `framebuffer ${fmt(per('fbo'), 1)}, clears ${fmt(per('clear'), 1)}, readbacks ${fmt(per('read'), 2)}, queries ${fmt(per('query'), 1)}, syncs ${fmt(per('sync'), 1)}, `
        + `shader work ${w.n.compile} calls in this window`, 'gl');
      log(`GL time per frame (rough): all WebGL calls ${fmt(frames ? glMs / frames : glMs, 1)} ms${slow ? ` (${slow} ms)` : ''}, frame copy ${fmt(frames ? w.presentMs / frames : 0, 1)} ms `
        + `(slowest ${fmt(w.presentMax, 1)} ms); slowest single call ${fmt(w.maxMs, 1)} ms (${w.maxName || 'none'}); one whole frame takes ${fmt(rate ? 1000 / rate : 0, 1)} ms`, 'gl');
      w = fresh();
    }, 5000);
  }
  // Called for every "[MIPS]" line the engine prints (every 10 s): turns speed and frame rate into
  // emulated instructions per frame.
  function glStatsMipsLine(text) {
    const raw = /raw=(\d+)/.exec(text);
    const avg = /avg=(\d+)/.exec(text);
    if (!raw || !avg) return;
    glStatsMips.raw = Number(raw[1]);
    glStatsMips.avg = Number(avg[1]);
    if (glStatsLastPresentRate > 0) {
      log(`GL cost: engine speed ${glStatsMips.raw} MIPS now (average ${glStatsMips.avg}) at ${glStatsLastPresentRate.toFixed(1)} frames/s = about `
        + `${(glStatsMips.raw / glStatsLastPresentRate).toFixed(1)} million emulated instructions per frame (60 frames/s would leave about ${(glStatsMips.raw / 60).toFixed(1)} million)`, 'gl');
    }
  }

  // ---------- Stall watch (always on) ----------
  // Freezes of half a second or more can come from the engine, from Safari (memory clean-up, other
  // apps), or from the site's own housekeeping (saving the log, counting memory, saving files). Two
  // clocks run side by side: the drawing callback (requestAnimationFrame) and a 50 ms timer. When the
  // drawing callback comes 250 ms or more late, one "[stall]" line says how late, how late the timer was
  // in the same time (late timer = the page's code was blocked; on-time timer = only drawing was held up),
  // and which housekeeping jobs ran in that time and how long each took. Every minute one line adds up
  // what the housekeeping cost in total.
  // The page can keep running while the game itself shows nothing new (loading a stage, translating code), and the two
  // clocks above do not see that: on 2026-12-27 a phone log had pauses of 1 to 3 s and "0 stalls". So the engine's own
  // finished pictures are watched too (watchPictures): 250 ms or more between two of them is one "[freeze]" line with
  // what happened in that time.
  const stallWatch = {
    blockedMs: 0, shaderMs: 0, pictures: null,
    recent: [], total: {}, count: 0, longest: 0, worstLate: 0, shown: 0, minuteAt: 0,
    mark(name, t0) {
      const ms = performance.now() - t0;
      this.total[name] = (this.total[name] || 0) + ms;
      if (ms >= 15) {
        this.recent.push({ at: performance.now(), name, ms });
        if (this.recent.length > 60) this.recent.splice(0, 30);
        if (ms >= 100 && (TRACK || this.shown < 300)) { this.shown++; log(`${name} took ${ms.toFixed(0)} ms on the page's main thread`, 'stall'); }
      }
    },
    jobsSince(t) {
      const sums = new Map();
      for (const r of this.recent) if (r.at >= t) sums.set(r.name, (sums.get(r.name) || 0) + r.ms);
      return [...sums].map(([n, ms]) => `${n} ${ms.toFixed(0)} ms`).join(', ');
    },
  };
  function startStallWatch() {
    const sw = stallWatch;
    let lastRaf = 0, lastTick = performance.now(), lateMax = 0, lateAt = 0;
    // New code being translated. The engine prints its own counters only every 1,000 lookups (minutes apart late in a run),
    // too coarse to tell which freeze came with a burst of translation. Its counters are read here every 250 ms, and one
    // "[jit]" line per 5 s says how many blocks were translated (the same 5 s as the "[d3d8wrap] window" lines).
    const jitSamples = [];
    const jitNow = () => (typeof Module !== 'undefined' && Module && Module.wasmJitStats) || null;
    setInterval(() => {
      const j = jitNow();
      if (!j) return;
      jitSamples.push({ t: performance.now(), m: j.misses | 0, f: j.freshCompiled | 0, h: j.hits | 0 });
      if (jitSamples.length > 120) jitSamples.splice(0, 60);
    }, 250);
    const jitSince = (t0) => {
      const first = jitSamples.find((x) => x.t >= t0 - 250), last = jitSamples[jitSamples.length - 1];
      return first && last ? last.m - first.m : null;
    };
    setInterval(() => {
      const now = performance.now(), recent = jitSamples.filter((x) => x.t >= now - 5300);
      if (recent.length < 2) return;
      const first = recent[0], last = recent[recent.length - 1];
      const added = last.m - first.m;
      if (added <= 0) return;
      let peak = 0;
      for (let i = 0, k = 0; i < recent.length; i++) {
        while (recent[i].t - recent[k].t > 1000) k++;
        peak = Math.max(peak, recent[i].m - recent[k].m);
      }
      log(`new code in the last 5 s: ${added} blocks were not in the cache and had to be translated live (up to ${peak} within one second); ${last.h - first.h} came from the cache`, 'jit');
    }, 5000);
    setInterval(() => {
      const now = performance.now();
      const late = now - lastTick - 50;
      lastTick = now;
      if (late > lateMax) { lateMax = late; lateAt = now; }
      if (late > 0) sw.blockedMs += late;
      sw.pictures?.tick(now);
    }, 50);
    const frame = (ts) => {
      const now = performance.now();
      if (lastRaf) {
        const gap = now - lastRaf;
        if (gap >= 250 && !document.hidden) {
          sw.count++;
          if (gap > sw.longest) sw.longest = gap;
          const timerLate = Math.max((now - lateAt) <= gap + 100 ? lateMax : 0, now - lastTick - 50); // the timer callback has not run yet if the page was blocked: its silence counts
          const jobs = sw.jobsSince(lastRaf);
          const kind = timerLate >= gap * 0.6 ? 'the page\'s code was blocked the whole time (engine or page work, or Safari paused the page)'
            : timerLate >= 100 ? 'the page\'s code was blocked part of the time'
              : 'the page\'s timers kept running, so only drawing/compositing was held up';
          if (TRACK || sw.count <= 400) log(`no frame drawn for ${gap.toFixed(0)} ms; 50 ms timer was up to ${timerLate.toFixed(0)} ms late; ${kind}; site jobs in that time: ${jobs || 'none over 15 ms'}${jitSince(lastRaf) === null ? '' : `; new blocks translated in that time: ${jitSince(lastRaf)}`}`, 'stall');
        }
        lateMax = 0;
      }
      lastRaf = now;
      if (!sw.minuteAt) sw.minuteAt = now;
      if (now - sw.minuteAt >= 60000) {
        const parts = Object.entries(sw.total).map(([n, ms]) => `${n} ${ms.toFixed(0)} ms`).join(', ');
        log(`last minute: page ${sw.count} stalls of 250 ms or more, longest ${sw.longest.toFixed(0)} ms; site housekeeping in total: ${parts || 'nothing measured'}`, 'stall');
        sw.pictures?.summary('last minute');
        sw.count = 0; sw.longest = 0; sw.total = {}; sw.minuteAt = now;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    document.addEventListener('visibilitychange', () => { lastRaf = 0; lateMax = 0; lastTick = performance.now(); });
    log('Stall watch is on: when the page stands still for 250 ms or more there is a [stall] line, when the game shows no new picture for 250 ms or more a [freeze] line, each with the likely cause.', 'stall');
  }

  // Called when a program is started. The engine ends every finished Direct3D/OpenGL picture with one WebGL flush()
  // (glSwapBuffers in its sdlgl.cpp), whichever way the picture then reaches the page, so that one function gets a
  // wrapper that does a few additions per picture. Programs that draw plain windows (custom.exe) stand still by nature
  // and are not watched. Multi-thread builds draw in a worker, which this page cannot see.
  function watchPictures() {
    if (WATCH_OFF || stallWatch.pictures || !/^(jit|release)/.test(VARIANT)) return;
    const sw = stallWatch;
    // Building shaders blocks the game. These calls are rare, so timing them costs nothing during play.
    for (const Context of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      for (const name of ['compileShader', 'linkProgram', 'getShaderParameter', 'getProgramParameter', 'getUniformLocation']) {
        const original = Context?.prototype[name];
        if (typeof original !== 'function') continue;
        Context.prototype[name] = function () {
          const t0 = performance.now();
          try { return original.apply(this, arguments); } finally { sw.shaderMs += performance.now() - t0; }
        };
      }
    }
    const startedAt = performance.now();
    const counters = () => {
      const jit = (typeof Module !== 'undefined' && Module && Module.wasmJitStats) || {};
      const image = leanFile?.stats, files = Dock.installer?.lazy?.stats;
      return {
        blocked: sw.blockedMs, shader: sw.shaderMs, fresh: jit.misses | 0, cached: jit.hits | 0,
        waits: (image?.waits || 0) + (files?.blocks || 0), waitMs: (image?.waitMs || 0) + (files?.readMs || 0),
      };
    };
    const why = (from) => {
      const now = counters();
      const parts = [];
      const add = (value, text) => { if (value > 0) parts.push(text); };
      add(now.fresh - from.fresh, `${now.fresh - from.fresh} new blocks of code translated`);
      add(now.cached - from.cached, `${now.cached - from.cached} blocks taken from the cache`);
      add(Math.round(now.shader - from.shader), `shaders built for ${Math.round(now.shader - from.shader)} ms`);
      add(now.waits - from.waits, `${now.waits - from.waits} reads from storage waited for (${Math.round(now.waitMs - from.waitMs)} ms)`);
      parts.push(`the page itself was blocked for ${Math.round(now.blocked - from.blocked)} ms`);
      return parts.join(', ');
    };
    let last = 0, before = null, told = false, first = true, drawn = 0, lines = 0;
    let freezes = 0, longest = 0, slow = 0, frozenMs = 0;
    const picture = () => {
      const now = performance.now();
      drawn++;
      if (first) { first = false; log(`first game picture ${((now - startedAt) / 1000).toFixed(1)} s after Run`, 'freeze'); }
      if (last) {
        const gap = now - last;
        if (gap >= 250) {
          freezes++; frozenMs += gap; longest = Math.max(longest, gap);
          if (++lines <= 400 || TRACK) log(`no new game picture for ${Math.round(gap)} ms; in that time: ${why(before)}`, 'freeze');
        } else if (gap >= 100) slow++;
      }
      last = now; told = false; before = counters();
    };
    for (const Context of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      const flush = Context?.prototype.flush;
      if (typeof flush === 'function') Context.prototype.flush = function () { flush.call(this); picture(); };
    }
    document.addEventListener('visibilitychange', () => { last = 0; }); // a hidden page is not a freeze
    sw.pictures = {
      tick(now) { // still frozen: say so once, in case the tab dies before the next picture
        if (!last || told || document.hidden || now - last < 5000) return;
        told = true;
        log(`no new game picture for 5 s so far (loading, frozen or closed); in that time: ${why(before)}`, 'freeze');
      },
      summary(when) {
        if (!drawn) return;
        log(`${when}: ${drawn} game pictures, ${freezes} freezes of 250 ms or more${freezes ? ` (longest ${Math.round(longest)} ms, ${Math.round(frozenMs)} ms together)` : ''}, ${slow} pauses of 100 to 250 ms`, 'freeze');
        drawn = 0; freezes = 0; longest = 0; slow = 0; frozenMs = 0;
      },
    };
  }

  const repeats = new Map();
  let skippedRepeats = 0;

  function log(message, category = 'app') {
    const now = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}.`
      + String(now.getMilliseconds()).padStart(3, '0');
    let text = describe(message);
    const maxLine = TRACK ? Infinity : text.includes('[WASM JIT profile]') ? 30000 : 4000; // the engine's counter lines are long on purpose
    if (text.length > maxLine) text = `${text.slice(0, maxLine)} …(line shortened)`;
    if (category === 'console.log' && text.startsWith('[WASM JIT batching]')) noteJitLine(text);
    if (GLSTATS && category === 'engine' && text.includes('[MIPS]')) glStatsMipsLine(text);
    // A crashing program can print the same dump thousands of times and push the start of the
    // run out of the log. Identical engine lines (and register dumps) stop being logged after a
    // few copies.
    // [d3d8wrap] report lines repeat with the same values on purpose (a few per 5 s), so they are always kept.
    if (!BREAKS && !TRACK && (category === 'engine' || category === 'engine-err' || category === 'console.error') && !text.includes('[d3d8wrap]')) {
      const key = /^[0-9A-F]{8} EAX=/.test(text) ? 'register dump' : text;
      const count = (repeats.get(key) || 0) + 1;
      repeats.set(key, count);
      if (repeats.size > 5000) repeats.clear();
      if (count > (key === 'register dump' ? 3 : 5)) {
        skippedRepeats++;
        if (skippedRepeats === 1 || skippedRepeats % 5000 === 0) {
          entries.push(`${stamp} [app] Repeated engine lines are being left out (${skippedRepeats} so far). The first copies are above.`);
        }
        return;
      }
    }
    const line = `${stamp} [${category}] ${text}`;
    entries.push(line);
    if (TRACK) window.AnyTouhouTracker.mark(`[${category}] ${text}`);
    // Trimmed in batches: removing one old line at a time is slow. The first LOG_HEAD lines stay.
    if (!BREAKS && !TRACK && entries.length > LOG_MAX + 2000) {
      appendFullLog(); // store them before they are trimmed from memory
      const drop = entries.length - LOG_MAX;
      entries.splice(LOG_HEAD, drop, `──────── ${drop} older lines left out here ────────`);
      if (fullDb) fullSaved = entries.length;
    }
    unshown = true;
    // Updates are batched: the engine can print thousands of lines quickly.
    flushTimer ||= setTimeout(flushLog, 1000);
    storeTimer ||= setTimeout(storeLog, 5000);
    fullTimer ||= setTimeout(appendFullLog, 1000);
  }

  function flushLog() {
    clearTimeout(flushTimer);
    flushTimer = null;
    const view = $('log-view');
    if (!view || !unshown) return;
    const panel = view.closest('details');
    if (panel && !panel.open) return; // closed panel: nothing to draw; it is filled when the panel is opened
    const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 30;
    unshown = false;
    const t0 = performance.now();
    view.value = entries.slice(-LOG_SHOWN).join('\n');
    if (atBottom) view.scrollTop = view.scrollHeight;
    stallWatch.mark('log panel', t0);
  }
  // Opening the log panel fills it (flushLog skips the work while it is closed).
  document.addEventListener('toggle', (e) => {
    const view = $('log-view');
    if (view && e.target && e.target.open && e.target.contains && e.target.contains(view)) flushLog();
  }, true);

  // ---- Memory reporter ----
  // Safari gives a page no way to read its total memory use, so this adds up what can be
  // measured: the emulator's own memory, the files kept in memory, and the JIT's generated code
  // (taken from the engine's own "[WASM JIT batching]" lines). The real total is higher: the browser's
  // own overhead and the machine code the browser makes from the JIT modules are not counted.
  // Chrome can also measure the page directly, and those numbers are added when it does.
  // A line is written when the total changes by 8 MB or more, and at least every 10 seconds.
  // The log is saved every 2 seconds, so the last lines survive a tab that Safari kills.
  const MB = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  let jitMem = null;
  let memPeak = 0;
  let memLastTotal = -1e9;
  let memLastAt = 0;
  let memDisk = null;
  let memDiskAt = 0;
  let memChrome = null;
  let memChromeAt = 0;
  let memTimer = null;

  function noteJitLine(text) {
    const num = (key) => { const m = new RegExp(`${key}=(\\d+)`).exec(text); return m ? Number(m[1]) : 0; };
    jitMem = {
      blocks: num('compiledBlocks'), modules: num('browserModules'), live: num('live'),
      raw: num('rawBytes'), merged: num('mergedBytes'),
    };
  }

  // Sums the bytes of the files held in the emulator's in-memory file system, split into the
  // game drive and everything else. Also finds the largest few files.
  // Both counts below stop every few steps (yield), so that during play the work can be spread over many short moments.
  function* fsUsage() {
    const FS = window.FS;
    if (!FS || !FS.root) return null;
    let gameRoot = null;
    try { gameRoot = FS.lookupPath(GAME_DRIVE).node; } catch { /* the game drive is not mounted yet */ }
    const out = { game: 0, other: 0, files: 0, biggest: [] };
    const seen = new Set();
    let steps = 0;
    const walk = function* (start, key, skip) {
      const stack = [start];
      while (stack.length) {
        if (++steps % 64 === 0) yield;
        const node = stack.pop();
        if (!node || node === skip || seen.has(node)) continue;
        seen.add(node);
        if (node.mounted && node.mounted.root && node.mounted.root !== node) stack.push(node.mounted.root);
        if (FS.isDir(node.mode)) {
          const kids = node.contents;
          if (kids) for (const name in kids) stack.push(kids[name]);
        } else if (FS.isFile(node.mode)) {
          const data = node.contents;
          const size = data && typeof data.length === 'number' ? data.length : 0;
          if (!size) continue;
          out[key] += size;
          out.files++;
          if (out.biggest.length < 4 || size > out.biggest[out.biggest.length - 1].size) {
            out.biggest.push({ size, node });
            out.biggest.sort((a, b) => b.size - a.size);
            if (out.biggest.length > 4) out.biggest.pop();
          }
        }
      }
    };
    try {
      if (gameRoot) yield* walk(gameRoot, 'game', null);
      yield* walk(FS.root, 'other', gameRoot);
    } catch { /* a file system that cannot be walked is left out */ }
    out.biggest = out.biggest.map((b) => {
      let name = '?';
      try { name = FS.getPath(b.node); } catch { /* keep ? */ }
      return { size: b.size, name: name.split('/').slice(-2).join('/') };
    });
    return out;
  }

  function* memorySample(force) {
    const now = Date.now();
    const engine = typeof Module !== 'undefined' ? Module : null;
    let heap = 0;
    try {
      // The engine exports HEAPU32 for sure; the other names depend on the build.
      const view = engine && (engine.HEAPU32 || engine.HEAPU8 || engine.HEAP32);
      heap = (view && view.buffer.byteLength) || (engine && engine.wasmMemory && engine.wasmMemory.buffer.byteLength)
        || (window.__dockEngineMemory && window.__dockEngineMemory.buffer.byteLength) || 0;
    } catch { /* no heap yet */ }
    // The engine writes how much emulated RAM is really in use into the page title every 5 seconds
    // (for example "BoxedWine 26R2 214MB"). The 512 MB heap above is only the space it reserved.
    let guestRam = 0;
    const sized = /(\d+)\s*(KB|MB|GB)\s*$/.exec(document.title || '');
    if (sized) guestRam = Number(sized[1]) * ({ KB: 1024, MB: 1048576, GB: 1073741824 })[sized[2]];
    // The engine reserves 512 MB but only the parts it has written to take real memory. Looking at 16 numbers in every
    // 16 KB finds nearly all of those (it takes about a millisecond).
    let touched = 0;
    if (LEAN && heap) {
      try {
        const words = engine.HEAPU32;
        for (let page = 0; page < words.length; page += 4096) {
          if (page % 524288 === 0) yield;
          for (let i = page + 5; i < page + 4096; i += 256) if (words[i]) { touched += 16384; break; }
        }
      } catch { touched = 0; }
    }
    const files = yield* fsUsage();
    const jitBytes = jitMem ? jitMem.merged : 0;
    // Merged JIT cache: the engine compiles a group's module the first time the game needs one of its blocks.
    let cacheBytes = 0, cacheGroups = 0, cacheAll = 0;
    try {
      const manifest = engine && engine.wasmJitGroupedManifest;
      const compiled = engine && engine.wasmJitGroupModules;
      if (manifest && manifest.groups) {
        cacheAll = manifest.groups.length;
        if (compiled) for (const g of manifest.groups) if (compiled.has(g.path)) { cacheBytes += g.wasmBytes || 0; cacheGroups++; }
      }
    } catch { /* no cache */ }
    const jsHeap = performance.memory ? performance.memory.usedJSHeapSize : 0; // Chrome only
    const lazy = Dock.installer && Dock.installer.lazy ? Dock.installer.lazy : null;
    if (lazy) lazy.update();
    const leanBytes = leanFile ? leanFile.stats.residentBytes : 0;
    const lazyBytes = lazy ? lazy.stats.residentBytes : 0;
    const total = (guestRam || touched || heap) + (files ? files.game + files.other : 0) + lazyBytes + leanBytes + jitBytes + cacheBytes; // the JS heap already contains typed arrays such as the files, so it is shown but not added
    memPeak = Math.max(memPeak, total);
    if (now - memDiskAt > 10000 && navigator.storage && navigator.storage.estimate) {
      memDiskAt = now;
      navigator.storage.estimate().then((e) => { memDisk = e.usage || 0; }).catch(() => {});
    }
    if (now - memChromeAt > 60000 && window.crossOriginIsolated && performance.measureUserAgentSpecificMemory) {
      memChromeAt = now;
      performance.measureUserAgentSpecificMemory().then((r) => { memChrome = r; }).catch(() => {});
    }
    if (!force && Math.abs(total - memLastTotal) < 8 * 1048576 && now - memLastAt < 10000) return;
    memLastTotal = total;
    memLastAt = now;
    // 2026-12-16 iPad panic report: the tab really used 1.65 GB while this line said 697 MB. The browser's machine code
    // for the JIT's WebAssembly (often several times its size) and the browser's own overhead cannot be measured here.
    const parts = [`added up ${MB(total)} (highest ${MB(memPeak)}; the browser's real use is higher, see the start of the report)`];
    parts.push(guestRam
      ? `emulated RAM in use ${MB(guestRam)} (reserved ${MB(heap)})`
      : `emulator memory reserved ${engine ? MB(heap) : 'not started'}${touched ? `, about ${MB(touched)} of it used` : ''}`);
    if (files) {
      parts.push(`game files ${MB(files.game)}`);
      parts.push(`other files ${MB(files.other)}`);
      const big = files.biggest.filter((b) => b.size >= 5 * 1048576).map((b) => `${b.name} ${MB(b.size)}`);
      if (big.length) parts.push(`largest: ${big.join(', ')}`);
    }
    if (leanFile) {
      const st = leanFile.stats;
      parts.push(`Wine image ${MB(st.residentBytes)} of ${MB(st.size)} in memory, ${MB(st.keptBytes)} of it kept for later (${st.waits} reads waited for, ${st.waitMs.toFixed(0)} ms, slowest ${st.slowest.toFixed(0)} ms${st.failures ? `, ${st.failures} FAILED` : ''})`);
    }
    if (lazy) {
      const st = lazy.stats;
      parts.push(`lazy files: ${st.files} files, ${MB(st.totalBytes)} kept in storage, ${MB(lazyBytes)} cached`
        + ` (${st.reads} reads, ${st.blocks} blocks fetched on demand in ${st.readMs.toFixed(0)} ms, slowest ${st.slowest.toFixed(0)} ms, ${st.ahead} read ahead, ${st.predicted} next files guessed, ${st.headHits} starts ready in time`
        + `${st.failures ? `, ${st.failures} FAILED` : ''})`);
    }
    if (jitMem) parts.push(`JIT code ${MB(jitBytes)} in ${jitMem.live} groups (${jitMem.blocks} blocks)`);
    if (cacheAll) parts.push(`JIT cache code ${MB(cacheBytes)} (${cacheGroups} of ${cacheAll} groups in use)`);
    if (jsHeap) parts.push(`JS heap ${MB(jsHeap)} (Chrome; includes the files above)`);
    if (memChrome) {
      const kinds = {};
      for (const entry of memChrome.breakdown || []) {
        const type = (entry.types && entry.types[0]) || 'other';
        kinds[type] = (kinds[type] || 0) + entry.bytes;
      }
      const list = Object.entries(kinds).filter(([, v]) => v >= 5 * 1048576).map(([k, v]) => `${k} ${MB(v)}`);
      parts.push(`browser-measured ${MB(memChrome.bytes)}${list.length ? ` (${list.join(', ')})` : ''}`);
    }
    if (memDisk !== null) parts.push(`stored on disk ${MB(memDisk)}`);
    log(parts.join(' | '), 'memory');
  }

  function startMemoryReporter() {
    log('Memory report: most browsers (Safari and Firefox for sure) cannot tell a page its total memory, so these numbers are added up from what is measurable. '
      + 'The real total is higher (browser overhead and the machine code made from the JIT are not counted). '
      + 'Example: on an iPad (A12, Safari 18.2) the tab used 1.65 GB while this report said 697 MB, '
      + 'so count on roughly 2-2.5x the added-up number. JIT code here is WebAssembly; the browser keeps it and makes machine code from it.', 'memory');
    // Until 2026-12-28 one count ran in one go every 2 s. On an iPad that took 6 ms (at worst 66), and 80 of the 84 pictures
    // it fell into were late. While a program runs, a count now starts every 10 s and is done in slices of about 0.3 ms.
    let job = null, startedAt = 0;
    for (const _ of memorySample(true)); // eslint-disable-line no-unused-vars
    const slice = () => {
      const t0 = performance.now(), end = t0 + (running ? 0.3 : 20);
      try { do { if (job.next().done) { job = null; break; } } while (performance.now() < end); } catch (error) { job = null; /* a failed sample is skipped */ }
      stallWatch.mark('memory count', t0);
      if (job) setTimeout(slice, 50);
    };
    memTimer = setInterval(() => {
      if (job || (running && performance.now() - startedAt < 9900)) return;
      startedAt = performance.now(); job = memorySample(false); slice();
    }, 2000);
  }

  // Every line is also appended to IndexedDB. After a crash that leaves the tab stuck on "Loading", a new tab
  // can still download what the old one logged ("Download earlier log"). The logs of the two latest earlier
  // tabs that started a game are kept. With breaks=1 the same store also refills the log after a reload.
  const EARLIER_KEPT = 2;
  let fullDb = null;      // open once the earlier lines are back
  let fullSaved = 0;      // entries already in the database
  let earlierLog = null;  // Blob: what earlier tabs logged
  let fullTimer = null;   // new lines reach the database within a second, ahead of the slower backup
  const fullSession = () => {
    let id = sessionStorage.getItem('anytouhou-log-session');
    if (!id) { id = `${Date.now()}-${Math.random()}`; sessionStorage.setItem('anytouhou-log-session', id); }
    return id;
  };
  function startFullLog(restoredCount) {
    const request = indexedDB.open('anytouhou-fulllog', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('chunks', { autoIncrement: true });
    request.onerror = () => log('Full log storage is not available; only the short backup is kept.', 'storage');
    request.onsuccess = () => {
      const db = request.result;
      const session = fullSession();
      const old = [];              // this tab's own lines, from before a reload
      const others = new Map();    // session -> { keys, texts, game, last }
      const tx = db.transaction('chunks', 'readwrite');
      const store = tx.objectStore('chunks');
      store.openCursor().onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const chunk = cursor.value;
          if (chunk.session === session) old.push(chunk.text);
          else {
            const other = others.get(chunk.session) || { keys: [], texts: [], game: false, last: 0 };
            other.keys.push(cursor.key);
            other.texts.push(chunk.text);
            other.game ||= Boolean(chunk.game);
            other.last = cursor.key;
            others.set(chunk.session, other);
          }
          cursor.continue();
          return;
        }
        const kept = [...others.values()].filter((o) => o.game).sort((a, b) => a.last - b.last).slice(-EARLIER_KEPT);
        for (const other of others.values()) if (!kept.includes(other)) for (const key of other.keys) store.delete(key);
        if (kept.length) earlierLog = new Blob([kept.map((o) => o.texts.join('\n')).join('\n──────── next tab ────────\n')], { type: 'text/plain' });
      };
      tx.oncomplete = () => {
        if (old.length) {
          if (BREAKS) {
            const lines = old.join('\n').split('\n');
            // the database has everything the short backup had, and more
            entries.splice(0, restoredCount, ...lines, '──────── page loaded again ────────');
            fullSaved = lines.length;
          } else fullSaved = restoredCount; // the short backup already brought these back
        }
        fullDb = db;
        const button = $('log-earlier');
        if (button) button.hidden = !earlierLog;
        storeLog();
      };
    };
  }
  function appendFullLog() {
    clearTimeout(fullTimer);
    fullTimer = null;
    if (!fullDb || entries.length <= fullSaved) return;
    const t0 = performance.now();
    try {
      fullDb.transaction('chunks', 'readwrite').objectStore('chunks')
        .add({ session: fullSession(), game: started, text: entries.slice(fullSaved).join('\n') });
      fullSaved = entries.length;
    } catch { /* full or blocked */ }
    stallWatch.mark('log database', t0);
  }
  // Removes this tab's lines only; earlier tabs' logs stay.
  function clearFullLog() {
    if (!fullDb) return;
    const session = fullSession();
    fullDb.transaction('chunks', 'readwrite').objectStore('chunks').openCursor().onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) return;
      if (cursor.value.session === session) cursor.delete();
      cursor.continue();
    };
  }

  // The start and the tail survive "Stop and reload" and most crashes (same tab only).
  const STORE_HEAD = 200;
  const STORE_TAIL = 3000;
  function storeLog() {
    clearTimeout(storeTimer);
    storeTimer = null;
    appendFullLog();
    const t0 = performance.now();
    const kept = entries.length <= STORE_HEAD + STORE_TAIL ? entries : [...entries.slice(0, STORE_HEAD),
      `──────── ${entries.length - STORE_HEAD - STORE_TAIL} lines left out of the backup here ────────`,
      ...entries.slice(-STORE_TAIL)];
    try { sessionStorage.setItem(LOG_KEY, kept.join('\n')); } catch { /* full or blocked */ }
    stallWatch.mark('log backup', t0);
  }

  const engineHooks = {};

  function checkEngineHooks() {
    const kept = Module.print === engineHooks.print && Module.printErr === engineHooks.printErr;
    log(kept ? 'Engine output hooks are still in place after loading the engine.'
      : 'Engine output hooks were replaced; some engine output may be missing.', kept ? 'app' : 'error');
  }

  function startLogging() {
    try {
      const previous = sessionStorage.getItem(LOG_KEY);
      if (previous) entries.push(...previous.split('\n'), '──────── page loaded again ────────');
      startFullLog(entries.length);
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

    if (GLSTATS) installGlStats();
    if (PAGE_PARAMS.get('jank') === '1') installJank();
    // The engine's own output. boxedwine.js reads these when it loads.
    // boxedwine-shell.js has already run (both scripts are deferred, in that order),
    // and boxedwine.js, added later, reuses the same Module object.
    if (typeof Module === 'undefined') {
      log(`${SHELL_JS} has not set up Module, so engine output cannot be captured.`, 'error');
    } else {
      Module.print = (...args) => {
        const line = args.join(' ');
        log(line, 'engine');
        if (line.includes('Showing Window')) setTimeout(switchSoundOn, 0);
        if (line.startsWith('openAudio:')) soundOpened = true;
      };
      Module.printErr = (...args) => log(args.join(' '), 'engine-err');
      const shellStatus = Module.setStatus;
      let last = '';
      Module.setStatus = function (text) {
        if (text && text !== last) log(text, 'engine-status');
        last = text;
        return shellStatus?.call(this, text);
      };
      Object.assign(engineHooks, { print: Module.print, printErr: Module.printErr });
      Module.onAbort = (reason) => log(`Engine aborted: ${describe(reason)}`, 'engine-err');
      Module.onExit = (code) => log(`Engine exited with code ${code}`, 'engine');
    }

    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      const asked = String(input?.url || input);
      if (typeof input === 'string' && /(^|\/)wasm-jit-modules\.zip(\?|$)/.test(asked) && lazyJit.block) {
        log(`GET ${asked} → answered "not found" on purpose (${lazyJit.mode === 'off' ? 'the JIT cache is switched off' : 'the page reads cache blocks from storage on demand instead'})`, 'network');
        return new Response(null, { status: 404, statusText: 'Not Found' });
      }
      if (typeof input === 'string' && /(^|\/)wasm-jit-modules\.zip(\?|$)/.test(asked)) {
        const own = asked.replace('wasm-jit-modules.zip', lazyJit.grouped || JIT_CACHE_FILE);
        log(`GET ${own} (this engine's own JIT cache)`, 'network');
        try {
          const response = await originalFetch(own, options);
          log(`GET ${own} → HTTP ${response.status}, length ${response.headers.get('content-length') || 'unknown'}`, 'network');
          if (response.ok) return response;
        } catch (error) {
          log(`GET ${own} failed: ${error.message}`, 'network');
        }
      }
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
          if (item.name.startsWith('blob:')) continue; // the JIT cache reads thousands of these
          log(`${item.initiatorType} ${item.name} (${Math.round(item.duration)} ms, ${item.transferSize ?? '?'} bytes transferred)`, 'resource');
        }
      }).observe({ type: 'resource', buffered: true });
    } catch { /* not supported */ }

    // What the person does. Pointer movement is left out: it would bury everything else.
    const nameOf = (el) => el?.id ? `#${el.id}` : (el?.tagName || String(el)).toLowerCase();
    let lastStamp = -1;
    for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
      window.addEventListener(type, (e) => {
        // How long the page sat on the touch before it could look at it: a busy page delays every control.
        // Safari gives later touches the time of an earlier one while a finger is still down (seen: 43 separate taps
        // with one time, "late" growing by a second per second), so a time that repeats is not a real delay and is
        // not reported.
        const late = performance.now() - e.timeStamp;
        const repeated = e.timeStamp === lastStamp;
        lastStamp = e.timeStamp;
        log(`${type} ${e.pointerType} #${e.pointerId} on ${nameOf(e.target)} at ${Math.round(e.clientX)},${Math.round(e.clientY)}${!repeated && late >= 25 && late < 60000 ? ` (handled ${Math.round(late)} ms late)` : ''}`, 'input');
      }, true);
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
    // Turning the screen can crash a tight page, so save at once (after the lines above are added).
    for (const type of ['orientationchange', 'resize']) window.addEventListener(type, storeLog);
    document.addEventListener('visibilitychange', () => log(`visibility ${document.visibilityState}`, 'page'));
    document.addEventListener('fullscreenchange', () => log(`fullscreen ${Boolean(document.fullscreenElement)}`, 'page'));
    for (const type of ['webglcontextlost', 'webglcontextrestored', 'webglcontextcreationerror']) {
      document.addEventListener(type, (e) => log(`${type} ${e.statusMessage || ''}`, 'graphics'), true);
    }
    navigator.serviceWorker?.addEventListener('controllerchange', () => log('Service worker changed', 'page'));

    log(`Build ${BUILD_ID} (Boxedwine 26R2, Wine 11 image)`, 'env');
    if (STREAM) {
      const credit = document.createElement('p');
      credit.id = 'patch-credit';
      credit.innerHTML = 'English translation by the <a href="https://www.thpatch.net/" target="_blank" rel="noopener">Touhou Patch Center</a> community, loaded from their servers. All credit for it goes to them.';
      document.querySelector('footer').append(credit);
    }
    else if (PAGE_PARAMS.has('patch')) log(ENGLISH ? `?patch=${PAGE_PARAMS.get('patch')} is not known in this build (known: stream); the English patch comes from this site.` : 'English is off (?english=0), so ?patch= does nothing.', 'english');
    if (PAGE_PARAMS.get('sound') && !['new', 'dll', 'old'].includes(PAGE_PARAMS.get('sound'))) log(`?sound=${PAGE_PARAMS.get('sound')} is not known in this build (known: new, dll, old); the normal sound is used instead.`, 'env');
    if (D3D8WRAP_IGNORED) log(`?d3d8wrap=${D3D8WRAP_IGNORED} is not known in this build (known: merge, adaptive, drop, skip4, rprof, rhold, rprof2, rlog, rstats, rsplit, radapt, radapt0, rfuse, off); the default wrapper (${D3D8WRAP}) is used instead.`, 'env');
    log(`Browser: ${navigator.userAgent}`, 'env');
    log(`Device: memory class ${LOW_MEMORY_DEVICE ? 'low' : 'normal'}, deviceMemory ${DEVICE_MEMORY_GB ? `${DEVICE_MEMORY_GB} GB` : 'not given'}, pointer ${COARSE_POINTER ? 'coarse (touch)' : 'fine (mouse)'}, fullscreen ${document.fullscreenEnabled ? 'yes' : 'no'}, wake lock ${navigator.wakeLock ? 'yes' : 'no'}, cache files for engine ${JIT_FILE_VARIANT}`, 'env');
    log(`URL${location.href}; screen ${innerWidth}x${innerHeight} @${devicePixelRatio}x; touch points ${navigator.maxTouchPoints}`, 'env');
    log(`crossOriginIsolated=${window.crossOriginIsolated}; SharedArrayBuffer=${typeof SharedArrayBuffer !== 'undefined'}; `
      + `service worker active=${Boolean(navigator.serviceWorker?.controller)}; cores=${navigator.hardwareConcurrency}`, 'env');
    navigator.storage?.estimate?.()
      .then((e) => log(`Storage used ${e.usage} of about ${e.quota} bytes`, 'env'))
      .catch((error) => log(`Storage estimate failed: ${error.message}`, 'env'));
  }

  function setupLogButtons() {
    $('log-copy').addEventListener('click', async () => {
      stallWatch.pictures?.summary('since the last summary');
      try {
        await navigator.clipboard.writeText(entries.join('\n'));
        setStatus(`Copied ${entries.length} log lines.`);
      } catch {
        setStatus('The browser blocked copying. Use Download instead.', true);
      }
    });
    $('log-download').addEventListener('click', () => {
      if (downloadWouldHurt()) return;
      stallWatch.pictures?.summary('since the last summary');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([entries.join('\n')], { type: 'text/plain' }));
      link.download = 'anytouhou-log.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    });
    $('log-earlier').addEventListener('click', () => {
      if (!earlierLog || downloadWouldHurt()) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(earlierLog);
      link.download = 'anytouhou-earlier-log.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    });
    $('log-clear').addEventListener('click', () => {
      entries.length = 0;
      fullSaved = 0;
      clearFullLog();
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
    const stayEnabled = ['stop', 'custom', 'show-touch', 'jit-save'];
    for (const el of $('setup').elements) el.disabled = !stayEnabled.includes(el.id);
    $('stop').disabled = false;
  }

  // Only safe while nothing has been handed to the engine.
  function unlockSetup() {
    started = false;
    for (const el of $('setup').elements) el.disabled = false;
    $('stop').disabled = true;
    $('base-reload').disabled = baseLoading;
    showSaved(); // sets the Clear Saved Game button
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
    let text = 'Saved game: could not check.';
    if (savedGame) {
      text = `Saved game: ${savedGame.name}`
        + (savedGame.legacy ? ' (older format; Launch converts it)' : '');
    } else if (savedGame === null) {
      text = leftovers ? 'No saved game. Data from an earlier version is still stored.' : 'No saved game.';
    }
    $('saved-name').textContent = text;
    if (MANY_GAMES) {
      const playing = savedGames.find((saved) => saved.library === library);
      const others = savedGames.filter((saved) => saved !== playing);
      if (playing) {
        $('saved-name').textContent = playing.savesOnly
          ? `${playing.title}: your scores and replays are kept. Choose its .zip to play.`
          : `Last played: ${playing.title}${others.length ? `. Scores and replays also kept for: ${[...new Set(others.map((saved) => saved.title))].join(', ')}` : ''}`;
      }
      $('saved-games').hidden = savedGames.length < 2;
      $('saved-game').replaceChildren(...savedGames.map((saved) => new Option(
        `${saved.label || saved.title}${saved.savesOnly ? ' (saves only)' : ''}`, saved.library.name)));
      $('saved-game').value = library.name;
    }
    $('clear-save').disabled = started || (savedGame === null && !leftovers);
  }

  function choose(next) {
    selection = next;
    if (!next) {
      $('picked').textContent = '';
      return;
    }
    const detail = `${(next.file.size / 1048576).toFixed(1)} MB`;
    $('picked').textContent = `Selected: ${next.name} (${detail}). `
      + (savedGame && !MANY_GAMES
        ? 'Press Launch to install it. The saved game is replaced only after the new one passes verification.'
        : 'Press Launch to install it.');
    log(`Selected ${next.name} (${detail})`, 'files');
    if (MANY_GAMES) recognise(next);
  }

  function onZip(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setStatus(`${file.name} is not a .zip file.`, true);
      return;
    }
    choose({ file, name: file.name });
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

  // ?lean=1: the image as a file in browser storage instead of 96 MB in memory. An image saved the old way is saved again as a file once.
  async function leanBase(cached) {
    if (!Dock.installer.supportsSyncBlob()) { log('Lean: this browser cannot read stored files on demand, so the Wine image is loaded into memory.', 'memory'); return null; }
    let blob = cached;
    if (!(blob instanceof Blob)) {
      if (!looksLikeZip(new Uint8Array(cached))) return null;
      try {
        await cacheRequest('readwrite', (store) => store.put(new Blob([cached]), ROOT_ZIP_URL));
        blob = await cacheRequest('readonly', (store) => store.get(ROOT_ZIP_URL));
      } catch (error) { log(`Lean: the Wine image could not be saved as a file (${error.message || error}), so it is loaded into memory.`, 'memory'); return null; }
      log('Lean: the Wine image is now kept as a file in browser storage.', 'memory');
    }
    if (!(blob instanceof Blob) || blob.size < 22) return null;
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    const tail = new Uint8Array(await blob.slice(-65557).arrayBuffer());
    const probe = new Uint8Array(tail.length + 4); // the start and the end are what looksLikeZip checks
    probe.set(head, 0);
    probe.set(tail, 4);
    if (!looksLikeZip(probe)) return null;
    showBase(1, `Loaded from cache (${megabytes(blob.size)} MB, read when needed).`);
    return blob;
  }

  async function getBaseImage(forceDownload) {
    if (!forceDownload) {
      try {
        const cached = await cacheRequest('readonly', (store) => store.get(ROOT_ZIP_URL));
        if (cached) {
          if (LEAN) {
            const blob = await leanBase(cached);
            if (blob) return blob;
          }
          const bytes = new Uint8Array(cached instanceof Blob ? await cached.arrayBuffer() : cached);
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
    baseLoading = true;
    baseImage = getBaseImage(forceDownload);
    baseImage
      .catch((error) => {
        showBase(0, `Base image failed: ${error.message} Check your connection and the dataset link, then retry.`);
        baseImage = null;
      })
      .finally(() => {
        baseLoading = false;
        $('base-reload').disabled = started;
      });
  }

  // ---------- Starting Boxedwine ----------

  async function checkFiles() {
    if (!SUPPORTS_NEW_EH && !SUPPORTS_OLD_EH) {
      throw new Error('This browser is too old to run the engine. It needs WebAssembly exception handling: Safari 15.2 or newer, Chrome or Edge 95 or newer, or Firefox 100 or newer.');
    }
    if (!window.crossOriginIsolated) {
      throw new Error('Cross-origin isolation is off. Use HTTPS or localhost, check that '
        + 'coi-serviceworker.js is next to index.html, avoid private browsing, and reload.');
    }
    if (typeof initialSetup !== 'function') throw new Error(`${SHELL_JS} did not load.`);
    if (!$('boxedwine-webgl-canvas-0')) throw new Error('The Direct3D canvas (boxedwine-webgl-canvas-0) is missing from the page.');

    for (const path of [ENGINE_JS, ENGINE_WASM]) {
      const response = await fetch(path, { method: 'HEAD' });
      if (!response.ok) throw new Error(`Cannot load ${path} (HTTP ${response.status}). Names are case-sensitive.`);
    }
    if (REG_SOUND) {
      const response = await fetch('reg-sound.zip', { method: 'HEAD', cache: 'no-cache' }).catch(() => null);
      if (!response?.ok) throw new Error('reg-sound.zip is missing next to index.html (add &reg=full to the address to start without it).');
    }
    if (SOUND_ZIP) {
      const response = await fetch(SOUND_ZIP, { method: 'HEAD', cache: 'no-cache' }).catch(() => null);
      if (!response?.ok) throw new Error(`${SOUND_ZIP} was not found next to index.html. Add ?sound=old to the address to start without it.`);
    }
    if (D3D8WRAP_ZIP) {
      const response = await fetch(D3D8WRAP_ZIP, { method: 'HEAD', cache: 'no-cache' }).catch(() => null);
      if (!response?.ok) throw new Error(`d3d8wrap=${D3D8WRAP} needs ${D3D8WRAP_ZIP} next to index.html (not found). Upload it, or remove d3d8wrap from the address.`);
    }
  }

  function configureShell(rootBytes) {
    // Config, ROOT, Module and setConfiguration come from boxedwine-shell.js.
    const query = [
      'auto=false', // wait, so the game files can be copied in first
      `resolution=${$('resolution').value}`,
      `sound=${$('sound').checked}`,
    ];
    // Pass the test switches on to the shell. Only these names are forwarded, with plain values.
    for (const key of ['skipFrameFPS', 'audioFreq']) {
      const value = PAGE_PARAMS.get(key);
      if (value && /^\d{1,6}$/.test(value)) query.push(`${key}=${value}`);
    }
    const CHOICES = { cpu: ['p2', 'p3'], wasmModuleBroker: ['0'], 'safe-memory': ['true'], disableWasmJitForWrittenCode: ['true'] };
    for (const [key, allowed] of Object.entries(CHOICES)) {
      const value = PAGE_PARAMS.get(key);
      if (allowed.includes(value)) query.push(`${key}=${value}`);
    }
    if (RECORDING) query.push('jit-record=true');
    // The overlay zip's files replace the same paths in the base image; the engine maps C:/webgl/d3d8.dll onto system32.
    const overlays = [D3D8WRAP_ZIP, REG_SOUND ? 'reg-sound.zip' : '', SOUND_ZIP].filter(Boolean);
    if (overlays.length) query.push(`overlay=${overlays.join(';')}`);
    // The shell reads em-env only in this quoted form: %22NAME:value%22
    if (PAGE_PARAMS.get('glthread') === '0') query.push('em-env=%22BOXEDWINE_WEBGL_THREAD_CANVAS:0%22');
    Config.urlParams = query.join('&');
    log(`Engine build: ${VARIANT} (new exception format ${SUPPORTS_NEW_EH ? 'supported' : 'not supported'}, older format ${SUPPORTS_OLD_EH ? 'supported' : 'not supported'}); shell parameters: ${query.join('&')}`, 'env');

    // Hand the loader the cached base image instead of letting it fetch one.
    const originalLoadFile = window.loadFile;
    window.loadFile = (prefix, name, callback) => {
      if (name !== ROOT_ZIP) return originalLoadFile(prefix, name, callback);
      callback(rootBytes instanceof Blob ? new Uint8Array(0) : rootBytes); // a Blob (?lean=1) is connected later, see leanFile
      rootBytes = null;
    };

    const originalSetConfiguration = window.setConfiguration;
    window.setConfiguration = () => {
      originalSetConfiguration();
      ROOT = WINE_ROOT; // 26R2's setConfiguration resets ROOT to "/root", so this must come after it
      Config.rootZipFile = ROOT_ZIP;
      if (SOUND_ENGINE && (!PAGE_PARAMS.has('audioFreq') || PAGE_PARAMS.get('audioFreq') === '44100')) Config.audioFreq = 44100; // the shell itself only knows 11025 and 22050
      Config.d_drive = GAME_DRIVE;
      Config.persist_d_drive = false; // installer.js loads and saves this drive itself
    };

    Module.locateFile = (name) => (name === 'boxedwine.wasm' ? ENGINE_WASM : name);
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

  // ---------- Installed game library ----------

  let library = Dock.storage.createLibrary(); // the game Launch starts
  const libraries = new Map([[HOME_LIBRARY, library]]);

  function libraryNamed(name) {
    if (!libraries.has(name)) libraries.set(name, Dock.storage.createLibrary(name));
    return libraries.get(name);
  }

  function readSlots() {
    try {
      const names = JSON.parse(localStorage.getItem(SLOTS_KEY));
      return Array.isArray(names) ? names.filter((name) => String(name).startsWith(SLOT_PREFIX)) : [];
    } catch { return []; }
  }

  function writeSlots(names) {
    try { localStorage.setItem(SLOTS_KEY, JSON.stringify([...new Set(names)])); } catch { /* ignore */ }
  }

  function setActive(name) {
    library = libraryNamed(name);
    try { localStorage.setItem(ACTIVE_KEY, name); } catch { /* ignore */ }
  }

  // Every library on this device, the first one always being HOME_LIBRARY.
  async function allLibraries() {
    if (!MANY_GAMES) return [library];
    let names = readSlots();
    if (indexedDB.databases) {
      try {
        names = (await indexedDB.databases()).map((db) => db.name).filter((name) => name?.startsWith(SLOT_PREFIX));
      } catch { /* use the remembered names */ }
    }
    return [HOME_LIBRARY, ...names.sort()].map(libraryNamed);
  }

  async function findSavedGames() {
    const found = [];
    for (const each of await allLibraries()) {
      const current = await each.current();
      if (!current) continue;
      const { id, title } = Dock.games.identify(current.files);
      const saves = (await each.changePaths(current.id)).filter((path) => Dock.games.SAVE_FILE.test(path)).length;
      found.push({ library: each, id, title: title || current.name, name: current.name, manifest: current, saves, savesOnly: Boolean(current.savesOnly) });
    }
    for (const saved of found) { // the same game twice: see pickSaved
      if (found.some((other) => other !== saved && other.id === saved.id)) saved.label = `${saved.title} (installed ${String(saved.manifest.createdAt).slice(0, 16).replace('T', ' ')})`;
    }
    return found.sort((a, b) => String(b.manifest.createdAt).localeCompare(String(a.manifest.createdAt))); // newest first
  }

  // One game can be here twice, when it was also installed on a page without ?games=many. The copy with the
  // most saves is used, then the one played last, then the newest. The other one stays and can be chosen in the list.
  function pickSaved(games, id) {
    let last = null;
    try { last = localStorage.getItem(ACTIVE_KEY); } catch { /* ignore */ }
    return games.filter((saved) => saved.id === id)
      .sort((a, b) => b.saves - a.saves || (b.library.name === last) - (a.library.name === last))[0];
  }

  // Keeps only one game whole: removes the files of every game but the one in `keep`, not their saves.
  // Resolves with how many games were made smaller. Only call while holding the lock.
  async function freeOtherGames(keep) {
    let freed = 0;
    for (const saved of await findSavedGames()) {
      if (saved.savesOnly || saved.library === keep) continue;
      // A page without the switch would offer a game in HOME_LIBRARY for playing, and replace it together with
      // its saves. So the saves move to a database of their own.
      let moveTo = null;
      if (saved.library.name === HOME_LIBRARY) {
        for (let n = 1; !moveTo; n++) {
          const name = SLOT_PREFIX + saved.id + (n > 1 ? `~${n}` : '');
          if (await libraryNamed(name).current()) continue;
          writeSlots([...readSlots(), name]);
          moveTo = libraryNamed(name);
        }
      }
      // Games from about Touhou 12.5 on keep their scores in the Wine drive (see forgetAppData), so those stay on the
      // list even when their own folder has no saves; games this site does not know do too.
      const dropEmpty = saved.id.split('+').every((id) => /^th(0\d+|1[0-2])$/.test(id));
      const kept = await Dock.installer.freeGame({ library: saved.library, manifest: saved.manifest, moveTo, dropEmpty, onMessage: (text) => log(text, 'storage') });
      if (kept === 'nothing' && saved.library.name !== HOME_LIBRARY) await saved.library.destroy();
      freed++;
      log(`${saved.title}: files removed (${megabytes1(saved.manifest.totalBytes)} MB), ${kept === 'saves' ? 'scores and replays kept' : 'it had no saves'}.`, 'storage');
    }
    return freed;
  }

  // Finds the place of the game these files are: where it is installed already, or a library of its own.
  async function chooseLibrary(files) {
    const { id } = Dock.games.identify(files);
    const same = pickSaved(await findSavedGames(), id);
    if (same) {
      let damaged = null;
      try { damaged = localStorage.getItem(REPAIR_KEY); } catch { /* ignore */ }
      return { library: same.library, existing: same.manifest, repair: damaged === same.manifest.id };
    }
    const name = SLOT_PREFIX + id;
    writeSlots([...readSlots(), name]);
    // Looked at once more by its name: a browser that cannot list databases may have lost the remembered names.
    return { library: libraryNamed(name), existing: await libraryNamed(name).current(), repair: false };
  }

  const goes = (whole) => (whole ? ` It takes the place of ${whole.title}, whose scores and replays stay.` : '');

  // Says right after choosing which game it is and whether it has saves here.
  async function recognise(next) {
    try {
      const archive = await Dock.archive.openZip(next.file);
      await startup;
      const found = Dock.games.detect(archive.files);
      const { id, title } = Dock.games.identify(archive.files);
      const same = pickSaved(await findSavedGames(), id);
      if (FIND_ORIGINAL) await archive.validate({});
      const view = FIND_ORIGINAL && (await Dock.installer.viewsOfArchive(archive))[0];
      if (selection !== next || started) return;
      const name = title || next.name;
      const whole = savedGames.find((saved) => !saved.savesOnly && saved.library !== same?.library);
      const text = same?.savesOnly ? `${name}: your scores and replays are here. Press Launch to install the game again and go on with them.${goes(whole)}`
        : same ? `${name}: already on this device. Press Launch to play with your saved scores and replays.`
        : found.best && found.best.status !== 'complete' ? Dock.games.describe(found)
          : `${name}: new on this device. Press Launch to install it.${goes(whole)}`;
      const which = view ? ` ${Dock.games.explain(view)}` : '';
      $('picked').textContent = text + which;
      log(`${text}${which} (${id})`, 'files');
    } catch (error) {
      log(`Could not look into ${next.name} yet: ${error.message}`, 'files'); // Launch reports it properly
    }
  }
  const { journal, PHASES } = Dock.installer;
  const megabytes1 = (n) => ((n || 0) / 1048576).toFixed(1);

  // One tab at a time may install, run or clear. Held until released or unloaded.
  let releaseLock = null;
  function acquireLock() {
    if (releaseLock || !navigator.locks) return Promise.resolve(true);
    return new Promise((resolve) => {
      navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock));
        return lock ? new Promise((done) => { releaseLock = done; }) : null;
      }).catch((error) => {
        log(`Tab lock failed: ${error.message}`, 'storage');
        resolve(false);
      });
    });
  }
  function dropLock() {
    releaseLock?.();
    releaseLock = null;
  }

  // "Use this tab instead": another tab of this site (often an old one left open in the background) holds the lock.
  // Ask it over a BroadcastChannel to reload itself, which ends its game and frees the lock, then wait for the lock.
  // A tab that is in the middle of installing says no, because cutting an install short would leave it half done.
  let installing = false;
  const tabChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('anytouhou-tabs') : null;
  if (tabChannel) {
    tabChannel.onmessage = (event) => {
      const message = event.data || {};
      if (message.type !== 'takeover' || !releaseLock) return;
      if (installing) {
        tabChannel.postMessage({ type: 'busy', id: message.id });
        log('Another tab asked to take over, but this tab is installing a game, so it keeps going.', 'app');
        return;
      }
      log('Another tab took over the game. This tab stops its game and reloads.', 'app');
      try { storeLog(); } catch { /* ignore */ }
      setTimeout(() => location.reload(), 300);
    };
  }

  async function acquireLockOrTakeOver(what) {
    if (await acquireLock()) return true;
    if (!tabChannel || !navigator.locks) return false;
    const ok = window.confirm(`Another tab of this site is ${what}. Stop it there and use this tab instead?\n\n`
      + 'The game in the other tab ends (its saved files stay). Press Cancel to keep it.');
    if (!ok) return false;
    const id = `${Date.now()}-${Math.random()}`;
    let busy = false;
    const onBusy = (event) => { if (event.data?.type === 'busy' && event.data.id === id) busy = true; };
    tabChannel.addEventListener('message', onBusy);
    try {
      setStatus('Asking the other tab to stop…');
      tabChannel.postMessage({ type: 'takeover', id });
      for (let waited = 0; waited < 15000 && !busy; waited += 500) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (await acquireLock()) { log('Took over from the other tab.', 'app'); return true; }
      }
      if (busy) throw new Error('The other tab is installing a game. Let it finish, then try again.');
      return false;
    } finally {
      tabChannel.removeEventListener('message', onBusy);
    }
  }

  function keepReport(report) {
    lastReport = report;
    try { localStorage.setItem(REPORT_KEY, JSON.stringify(report)); } catch { /* ignore */ }
    $('install-report').disabled = false;
    $('install-panel').hidden = false;
  }

  function downloadText(name, text) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  // What was happening when the page last died, if it died in the middle of a step.
  function describeInterruption(entry) {
    const what = entry.kind === 'load' ? 'Loading the game' : 'The last install';
    let text = `${what} stopped unexpectedly during "${PHASES[entry.phase] || entry.phase}"`;
    if (entry.file) {
      text += ` at file ${entry.index} of ${entry.total}: ${entry.file} `
        + `(${megabytes1(entry.fileBytes)} of ${megabytes1(entry.size)} MB of this file)`;
    }
    if (entry.bytesDone) text += `, ${megabytes1(entry.bytesDone)} MB into this step`;
    text += '. The cause was not recorded: it could be a crash, a forced reload or a closed tab. ';
    return text + (entry.kind === 'load'
      ? 'The installed game is still saved.'
      : 'Unfinished files are discarded; check the saved game name.');
  }

  async function findLeftovers() {
    if (!indexedDB.databases) return false;
    try {
      return (await indexedDB.databases()).some((db) => OLD_DATABASES.test(db.name));
    } catch {
      return false;
    }
  }

  // chosen: name of the library picked in the list, otherwise the game played last.
  async function loadSavedRecord(chosen = null) {
    try {
      if (MANY_GAMES) {
        savedGames = await findSavedGames();
        let wanted = null;
        try { wanted = localStorage.getItem(ACTIVE_KEY); } catch { /* ignore */ }
        const last = savedGames.find((saved) => saved.library.name === chosen)
          || savedGames.find((saved) => saved.library.name === wanted && !saved.savesOnly)
          || savedGames.find((saved) => !saved.savesOnly)
          || savedGames.find((saved) => saved.library.name === wanted) || savedGames[0];
        library = (last && !chosen && !last.saves ? pickSaved(savedGames, last.id) : last)?.library || libraryNamed(HOME_LIBRARY);
      }
      const current = await library.current();
      if (current) {
        savedGame = { name: current.name, savesOnly: Boolean(current.savesOnly) };
      } else {
        const old = await Dock.storage.hasLegacySave();
        savedGame = old ? { name: old, legacy: true } : null;
      }
      leftovers = !savedGame && await findLeftovers();
    } catch (error) {
      savedGame = undefined;
      log(`Could not read the saved game: ${error.message}`, 'storage');
    }
    log(`Saved game: ${savedGame ? savedGame.name : savedGame === null ? 'none' : 'unknown'}`, 'storage');
    showSaved();
    if (selection) choose(selection);
  }

  // Runs once per page load: reports an interrupted step and removes unfinished installs.
  async function recover() {
    const got = await acquireLock();
    if (got) {
      const entry = journal.read();
      // Without tab locks, only treat an old journal as dead: another tab may be busy.
      const dead = entry?.state === 'running'
        && (navigator.locks || Date.now() - Date.parse(entry.updatedAt) > 120000);
      if (dead) {
        const message = describeInterruption(entry);
        setStatus(message, true);
        log(JSON.stringify(entry), 'install');
        keepReport({ interrupted: true, message, lastKnownState: entry });
        journal.clear();
      }
      if (navigator.locks || dead) {
        try {
          for (const each of await allLibraries()) {
            const removed = await each.cleanup();
            if (removed.length) log(`Removed ${removed.length} unfinished or replaced install(s).`, 'storage');
            // A first install that never finished leaves an empty library behind.
            if (each.name !== HOME_LIBRARY && !(await each.current())) await each.destroy();
          }
        } catch (error) {
          log(`Cleanup failed: ${error.message}`, 'storage');
        }
      }
      dropLock();
    }
    await loadSavedRecord();
  }

  // ---------- Install progress ----------

  function createProgressView() {
    let lastDraw = 0;
    let lastPhase = '';
    let loggedFile = '';
    return (state) => {
      const fileKey = `${state.phase === 'writing' ? 'extracting' : state.phase} ${state.index}`;
      if (state.file && fileKey !== loggedFile && ['extracting', 'verifying', 'loading'].includes(state.phase)) {
        loggedFile = fileKey;
        log(`${PHASES[state.phase]} ${state.index}/${state.total}: ${state.file} (`
          + (state.phase === 'extracting' ? `packed ${state.packedSize}, method ${state.method ?? 'none'}, ` : '')
          + `${state.size} bytes)`, 'install');
      }
      if (state.phase === lastPhase && performance.now() - lastDraw < 100) return;
      lastPhase = state.phase;
      lastDraw = performance.now();

      $('install-panel').hidden = false;
      $('install-phase').textContent = PHASES[state.phase] || state.phase;
      for (const item of document.querySelectorAll('#install-steps li')) {
        item.classList.toggle('active', item.dataset.phase === state.phase);
      }
      const byFiles = state.phase === 'validating';
      const done = byFiles ? state.index / (state.total || 1) : state.bytesDone / (state.totalBytes || 1);
      if (state.phase === 'reading' || state.phase === 'starting') $('install-progress').removeAttribute('value');
      else $('install-progress').value = state.phase === 'finalizing' ? 1 : done;
      let detail = state.file ? `File ${state.index} of ${state.total}: ${state.file}` : '';
      if (state.totalBytes && !byFiles) {
        detail += ` · ${megabytes1(state.bytesDone)} of ${megabytes1(state.totalBytes)} MB`;
      }
      $('install-detail').textContent = detail;
      if (state.phase === 'finalizing') $('install-cancel').disabled = true;
    };
  }

  // Installs the chosen files, or converts a game saved by the previous version.
  // The emulator is not loaded while this runs.
  async function runInstall(source = selection, madeRoom = false) {
    // A game saved by the first version of this site: with one game at a time, installing another replaced it.
    // Now it is brought over first, so that it stays next to the new one.
    if (MANY_GAMES && source && !savedGames.length && await Dock.storage.hasLegacySave()) {
      await runInstall(null);
      savedGames = await findSavedGames();
    }
    let legacy = null;
    let target = null; // ?games=many: the library this game went to
    let name = source?.name;
    if (!source) {
      legacy = await Dock.storage.openLegacySave();
      if (!legacy) throw new Error('The saved game is missing. Choose a .zip.');
      name = legacy.name;
      setStatus('Converting the saved game to the new format. The old copy is kept until this succeeds.');
    } else {
      setStatus(`Installing ${name}…`);
    }

    installAbort = new AbortController();
    $('install-cancel').disabled = false;
    $('install-report').disabled = true;
    $('stop').disabled = true;
    try {
      const result = await Dock.installer.install({
        library,
        name,
        trusted: Boolean(legacy),
        archive: () => {
          if (legacy) return legacy.archive;
          return Dock.archive.openZip(source.file, { signal: installAbort.signal });
        },
        signal: installAbort.signal,
        onProgress: createProgressView(),
        onMessage: (text) => log(text, 'install'),
        confirm: (question) => window.confirm(question),
        findOriginal: FIND_ORIGINAL,
        filesOnDisk: MANY_GAMES ? lazyOptions() : null,
        canMakeRoom: MANY_GAMES && !legacy && (async () => !madeRoom && (await findSavedGames()).some((saved) => !saved.savesOnly)),
        chooseLibrary: MANY_GAMES && !legacy
          ? async (files) => { const place = await chooseLibrary(files); target = place.library; return place; }
          : null,
      });
      if (target) setActive(target.name);
      if (result.already) return { ...result.manifest, already: true };
      keepReport(result.report);
      if (target) { // not worth failing the install for: Launch does it again
        await freeOtherGames(target).catch((error) => log(`The other game's files will be removed later: ${error.message}`, 'storage'));
      }
      legacy?.close();
      legacy = null;
      // The new copy is committed, so the previous version's copy can go.
      await Dock.storage.deleteDatabase(Dock.storage.LEGACY_DB)
        .catch((error) => log(`The old-format copy was not removed: ${error.message}`, 'storage'));
      await cacheRequest('readwrite', (store) => store.delete(OLD_RECORD_KEY)).catch(() => {});
      return { ...result.manifest, kept: result.kept };
    } catch (error) {
      if (error.report) keepReport(error.report);
      // The device is full. Then the installed game goes first, without its saves, and the install starts once more.
      const full = error.name === 'QuotaExceededError' || (error.phase === 'writing' && !installAbort.signal.aborted);
      if (MANY_GAMES && full && !legacy && !madeRoom) {
        log(`Not enough storage for two games at once (${error.message}).`, 'install');
        if (await freeOtherGames(null)) return await runInstall(source, true);
      }
      $('install-phase').textContent = error.name === 'AbortError' ? 'Install cancelled' : 'Install failed';
      const unchanged = madeRoom ? 'To make room, the game installed before was removed; its scores and replays are kept.'
        : 'Your previously saved game was not changed.';
      if (error.name === 'AbortError') throw new Error(`Install cancelled. ${unchanged}`);
      const where = error.phase ? ` during "${PHASES[error.phase]}"` : '';
      if (MANY_GAMES && !legacy && (error.name === 'QuotaExceededError' || (madeRoom && full))) throw new Error(`There is not enough free storage on this device for this game. Free up some space, then choose the .zip again. ${unchanged}`);
      throw new Error(`Install failed${where}: ${error.message} ${unchanged}`);
    } finally {
      legacy?.close();
      installAbort = null;
      $('install-cancel').disabled = true;
    }
  }

  // Games from about Touhou 12.5 on keep their scores in the Wine drive, in AppData\Roaming\ShanghaiAlice\<game>.
  // That drive is shared, so clearing one game removes only its folder there.
  async function forgetAppData(id) {
    if (!/^th\d/.test(id) || (await findSavedGames()).some((saved) => saved.id === id)) return;
    const folders = new RegExp(`/ShanghaiAlice/(${id.replaceAll('+', '|')})(/|$)`, 'i');
    let missing = false;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(WINE_ROOT);
      request.onupgradeneeded = () => { missing = true; request.transaction.abort(); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => (missing ? resolve(null) : reject(request.error));
    });
    if (!db) return;
    try {
      if (!db.objectStoreNames.contains('FILE_DATA')) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction('FILE_DATA', 'readwrite');
        const store = tx.objectStore('FILE_DATA');
        store.getAllKeys().onsuccess = (event) => {
          const keys = event.target.result.filter((key) => folders.test(key));
          for (const key of keys) store.delete(key);
          if (keys.length) log(`Removed ${keys.length} saved file(s) and folder(s) of ${id} from the Wine drive.`, 'storage');
        };
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }

  // Only available before Launch, while the engine does not have the drives open.
  async function clearSavedGame() {
    if (started) return;
    const ok = window.confirm(`Delete the saved game${savedGame ? ` "${savedGame.name}"` : ''}, `
      + (savedGames.length > 1
        ? 'including its scores and replays? Your other games are kept.'
        : 'including its scores, replays, Wine settings and any data left by earlier versions?'));
    if (!ok) return;
    $('clear-save').disabled = true;
    $('launch').disabled = true;
    try {
      await startup;
      if (!(await acquireLockOrTakeOver('using the game'))) throw new Error('Another tab is using the game. Close it first.');
      const cleared = savedGames.find((saved) => saved.library === library)?.id || '';
      await library.destroy();
      if (MANY_GAMES && (await findSavedGames()).length) { // the Wine drive is shared, so it stays while other games use it
        await forgetAppData(cleared);
        await loadSavedRecord();
        setStatus('That game was cleared. Your other games were kept.');
        return;
      }
      const names = new Set([GAME_DRIVE, WINE_ROOT]);
      for (const db of (await indexedDB.databases?.()) || []) {
        if (OLD_DATABASES.test(db.name)) names.add(db.name);
      }
      for (const name of names) {
        log(`Deleting IndexedDB ${name}`, 'storage');
        await Dock.storage.deleteDatabase(name);
      }
      await cacheRequest('readwrite', (store) => store.delete(OLD_RECORD_KEY)).catch(() => {});
      journal.clear();
      savedGame = null;
      savedGames = [];
      leftovers = false;
      $('zip').value = '';
      choose(null);
      setStatus('Saved game cleared. The base Wine image and button layout were kept.');
    } catch (error) {
      setStatus(`Could not clear the saved game: ${error.message}`, true);
      await loadSavedRecord();
    } finally {
      dropLock();
      showSaved();
      $('launch').disabled = false;
    }
  }

  // ---------- Saves ----------

  function startSaving() {
    let failing = false;
    saveTimer = setInterval(() => {
      const t0 = performance.now();
      const pending = flushSaves(false);
      stallWatch.mark('file saving', t0);
      pending.then(() => { failing = false; }).catch((error) => {
        log(`Saving failed: ${error.message}`, 'storage');
        if (!failing) setStatus(`Saving the game's files is failing: ${error.message}`, true);
        failing = true;
      });
    }, SAVE_EVERY_MS);
  }

  const flushSaves = (force) => (saveSync ? saveSync.flush(force) : Promise.resolve(0));

  // ---------- Programs ----------

  const baseName = (path) => path.split('/').pop().toLowerCase();
  const folderOf = (path) => path.slice(0, path.lastIndexOf('/'));

  // Preselects the game, or custom.exe from the same folder when the toggle is on.
  function selectProgram() {
    if (!exeList.length) return;
    // What detection found, otherwise a likely name in the least deeply nested folder.
    const program = playViews[0]?.run || manifest?.game?.program;
    const detected = program && exeList.find((path) => path.toLowerCase() === `/${GAME_DIR}/${program}`.toLowerCase());
    const main = exeList.includes(detected) ? detected : exeList.filter((path) => MAIN_EXE.test(baseName(path)))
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
      setStatus(playViews.length && main === detected ? `${Dock.games.explain(playViews[0])} Press Run.` : 'Ready. Check the program, then press Run.');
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
  // How long a key stays down at least. The game reads the keyboard once per frame, so a tap shorter than a frame
  // could be missed. 110 ms (the old value) made a third of all stick taps move the ship about 7 frames too far;
  // ?hold=NN sets it in milliseconds (the default is 30).
  const MIN_HOLD_MS = (() => { const v = Number(PAGE_PARAMS.get('hold')); return Number.isFinite(v) && v >= 0 && v <= 300 && PAGE_PARAMS.get('hold') !== null && PAGE_PARAMS.get('hold') !== '' ? v : 30; })();

  const holders = new Map(); // code -> Set of whatever is holding that key
  const downAt = new Map();  // codes the game currently sees as pressed
  const releases = new Map();

  function sendKey(type, code) {
    if (code === 'Escape' && type === 'keydown') setTimeout(storeLog, 0); // pausing: save the log now
    const [key, keyCode, location = 0] = KEYS[code];
    const event = new KeyboardEvent(type, {
      key, code, location, bubbles: true, cancelable: true,
      shiftKey: downAt.has('ShiftLeft'),
    });
    for (const name of ['keyCode', 'which']) Object.defineProperty(event, name, { get: () => keyCode });
    if (!AUTOPILOT) log(`sent ${type} ${code}`, 'input');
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

  function pressIfHeld(code) {
    if (!holders.get(code)?.size || downAt.has(code)) return;
    downAt.set(code, performance.now());
    sendKey('keydown', code);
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

  // ---------- Sound switch-on ----------

  // In the browser, Boxedwine keeps sound off until the first mouse click reaches the
  // game (so the browser lets audio start). Touch controls send keys, never a click, so a
  // game played only with them stayed silent until a stray tap reached the picture.
  // Once the window is up, send one middle-button release at the current pointer
  // position: it switches sound on, and no game acts on a release it never saw pressed.
  // The browser itself still needs a tap to start audio; Boxedwine listens for that.
  let soundSwitchTries = 0;
  let soundOpened = false;
  function switchSoundOn() {
    if (!$('sound').checked || soundOpened || soundSwitchTries >= 3) return;
    const send = typeof Module !== 'undefined' && Module._boxedwineEmscriptenMouseButton;
    if (typeof send !== 'function') return;
    soundSwitchTries++;
    try {
      send(0, 2, 0, 0, 1); // up, middle button, at the current pointer position
      log(`Sound switched on for the game (try ${soundSwitchTries})`, 'app');
    } catch (error) {
      log(`Could not switch sound on: ${describe(error)}`, 'app');
    }
  }
  // Also on the next taps, in case the window was not ready the first time.
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, () => { if (soundSwitchTries && !soundOpened) setTimeout(switchSoundOn, 0); }, true);
  }

  // ?sound=new: start the browser's sound output inside the tap on Run. The engine makes its AudioContext later, when the
  // game opens the sound device, and could then only start it at the first touch in the game; on an iPad 8 that call held
  // everything up for 0.9 s in the middle of play. The engine gets this one when it asks for an AudioContext.
  let earlySound = null; // that AudioContext
  function startSoundEarly() {
    if (SOUND !== 'new' || !$('sound').checked || typeof AudioContext !== 'function') return;
    try {
      const since = performance.now();
      const Original = window.AudioContext;
      const context = new Original({ latencyHint: 'interactive' });
      earlySound = context;
      // The first worklet module moves Safari's sound to another thread. Without a tap that stops the output until the next
      // touch, although it still says "running" (seen in WebKit 18.2). So a module that does nothing is loaded within this
      // tap; the engine's own module later changes nothing any more. Its silent node also keeps the output awake.
      const url = URL.createObjectURL(new Blob(["registerProcessor('anytouhou-idle', class extends AudioWorkletProcessor { process() { return true; } });"], { type: 'text/javascript' }));
      context.audioWorklet.addModule(url)
        .then(() => new AudioWorkletNode(context, 'anytouhou-idle', { numberOfInputs: 0 }).connect(context.destination))
        .catch((error) => log(`Sound output: the first module did not load: ${describe(error)}`, 'app'))
        .finally(() => URL.revokeObjectURL(url));
      const started = context.resume();
      const called = performance.now() - since;
      started.then(() => log(`Sound output started with Run: ${context.sampleRate} Hz, the call took ${called.toFixed(0)} ms, running after ${(performance.now() - since).toFixed(0)} ms`, 'app'),
        (error) => log(`Sound output did not start with Run: ${describe(error)}`, 'app'));
      window.AudioContext = function (...args) { // used once
        window.AudioContext = Original;
        return context.state === 'closed' ? new Original(...args) : context;
      };
      // After a phone call or a switch to another app Safari can leave the output "interrupted"; the engine only knows "suspended".
      const wake = () => { if (context.state === 'interrupted') context.resume().catch(() => {}); };
      for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, wake, true);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
      // Says so in the log when the output stands still although it claims to run.
      let clock = -1, still = 0;
      const watch = setInterval(() => {
        if (context.state === 'closed') { clearInterval(watch); return; }
        const stands = context.state === 'running' && !document.hidden && context.currentTime === clock;
        if (stands && ++still === 1) log('Sound output stands still although it says it is running; the next touch should bring it back.', 'warn');
        if (!stands && still) { log(`Sound output runs again after about ${still * 2} s`, 'app'); still = 0; }
        clock = context.currentTime;
      }, 2000);
    } catch (error) {
      log(`Sound output could not be started with Run: ${describe(error)}`, 'app');
    }
  }

  // ?sound=new: MIDI music (anytouhou-midi.js). The engine calls Module.anytouhouMidi with every MIDI message of the game.
  function connectMidi() {
    if (SOUND !== 'new' || !$('sound').checked || !window.AnyTouhouMidi) return;
    const player = window.AnyTouhouMidi.create({
      context: () => Module.boxedwineAudio?.context || (earlySound ||= new AudioContext({ latencyHint: 'interactive' })),
      log: (text) => log(text, 'app'),
    });
    Module.anytouhouMidi = player.send;
    Module.anytouhouMidiPlayer = player;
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
  // With `backup`, touch events stand in for a press that never arrived as a pointer
  // event: iPad Safari has lost some (only the pointerup showed up in the log).
  function onPointers(element, { down, move, up, backup = true }) {
    const active = new Set();
    const end = (e) => { if (active.delete(e.pointerId)) up?.(e); };
    const unmatched = []; // pointerdowns that have not had their touchstart yet

    element.addEventListener('pointerdown', (e) => {
      if (editing || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      if (e.pointerType === 'touch') unmatched.push({ x: e.clientX, y: e.clientY, time: performance.now() });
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
    if (!backup) return;

    // Safari sends pointerdown just before touchstart, so a touchstart with no
    // pointerdown at the same spot means that press was lost.
    const stand = new Set(); // touch identifiers we are standing in for
    const asPointer = (t) => ({ pointerId: `touch-${t.identifier}`, pointerType: 'touch', clientX: t.clientX, clientY: t.clientY });
    element.addEventListener('touchstart', (e) => {
      if (editing) return;
      const now = performance.now();
      for (const t of e.changedTouches) {
        while (unmatched.length && now - unmatched[0].time > 1000) unmatched.shift();
        const i = unmatched.findIndex((p) => Math.hypot(p.x - t.clientX, p.y - t.clientY) < 3);
        if (i >= 0) { unmatched.splice(i, 1); continue; }
        const stood = asPointer(t);
        stand.add(t.identifier);
        active.add(stood.pointerId);
        log(`Backup press on #${element.id}: touchstart came without pointerdown`, 'input');
        down?.(stood);
      }
    }, { passive: true });
    element.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) if (stand.has(t.identifier)) move?.(asPointer(t));
    }, { passive: true });
    for (const type of ['touchend', 'touchcancel']) {
      window.addEventListener(type, (e) => {
        for (const t of e.changedTouches) if (stand.delete(t.identifier)) end(asPointer(t));
      }, { capture: true, passive: true });
    }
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

      // This does not cancel a pending retrigger: that timer is what turns auto fire
      // back on after a quick tap, and it checks for itself what is still held.
      const letGo = () => {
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
            holders.get(code).delete('auto-fire');
            keyUpNow(code);
            clearTimeout(retrigger);
            retrigger = setTimeout(() => {
              if ($('auto-fire').getAttribute('aria-pressed') === 'true') press(code, 'auto-fire');
              if (fingers.size) press(code, source);
              else release(code, source);
              pressIfHeld(code); // in case something else is still holding it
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
        backup: false, // a press counted twice would switch it straight back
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

  // "Full screen" always expands the page with CSS (works everywhere, no swipe-to-exit gesture over the
  // joystick). Where the browser has real fullscreen it is also used: it hides the address bar and the
  // system bars (Android, desktop) and keeps the screen turned the way it is. Apple touch devices skip
  // it: iPad Safari's fullscreen has an exit swipe that competes with the controls.
  let realFullscreen = false;
  function setExpanded(on) {
    releaseAll();
    $('game-container').classList.toggle('expanded', on);
    document.body.classList.toggle('locked', on);
    $('exit-expand').hidden = !on;
    if (IS_TOUCH_APPLE || !document.fullscreenEnabled) return;
    if (on) {
      if (document.fullscreenElement) return;
      document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => {
        realFullscreen = true;
        // keep the screen the way it is now (an accidental turn must not rearrange the controls)
        if (COARSE_POINTER) screen.orientation?.lock?.(screen.orientation.type).catch(() => {});
      }).catch((error) => log(`Real full screen not available: ${error.message || error}`, 'page'));
    } else if (document.fullscreenElement) {
      realFullscreen = false;
      document.exitFullscreen().catch(() => {});
      try { screen.orientation?.unlock?.(); } catch { /* not locked */ }
    }
  }
  // Esc on a computer ends full screen: end the expanded view with it. On a touch screen the back
  // gesture also ends real full screen, but the game stays expanded so play is not interrupted.
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement || !realFullscreen) return;
    realFullscreen = false;
    if (!COARSE_POINTER && $('game-container').classList.contains('expanded')) setExpanded(false);
  });

  // Keeps the screen from dimming while a game runs (a long dialogue has no touches). Asked for again
  // when the page comes back, because the browser lets it go when the page is hidden.
  let wakeLock = null;
  async function keepScreenOn() {
    if (!running || document.hidden || wakeLock || !navigator.wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* not allowed (low battery, no permission) */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) keepScreenOn(); });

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
      if (running) window.FS?.syncfs(false, (error) => { if (error) log(`Wine drive save error: ${error.message || error}`, 'storage'); });
    });
    showOverlay();
  }

  // ---------- First visit ----------

  // coi-serviceworker.js reloads the page once, as soon as its service worker starts to install. On a busy device the
  // worker is not in charge yet when the page comes back, and coi-serviceworker.js then does not try again, so the page
  // stayed at "Setting up the page" for good. This waits until the worker is ready and reloads again, 3 times at most.
  const SETUP_TRIES_KEY = 'anytouhou-setup-tries';
  async function finishFirstVisit() {
    if (!MANY_GAMES || !window.isSecureContext || !navigator.serviceWorker) return;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await Promise.race([navigator.serviceWorker.ready, pause(6000)]);
    await pause(1500); // coi-serviceworker.js's own reload goes first
    if (window.crossOriginIsolated || started || selection) return; // never throw away a chosen file
    let tries = 0;
    try {
      tries = Number(sessionStorage.getItem(SETUP_TRIES_KEY)) || 0;
      sessionStorage.setItem(SETUP_TRIES_KEY, String(tries + 1));
    } catch { return; } // without the counter it could reload for ever
    if (tries < 3) location.reload();
    else showBase(0, 'The page could not be set up. Close other tabs of this site and reload; avoid private browsing.');
  }

  // ---------- Launch, run, stop ----------


  // Big game files stay in browser storage. On by default on iPad/iPhone, on devices with 4 GB or less and with ?lean=1; ?lazy=0 turns it off.
  function lazyOptions() {
    const wanted = PAGE_PARAMS.get('lazy') === '1' || PAGE_PARAMS.get('lazybgm') === '1' || (PAGE_PARAMS.get('lazy') !== '0' && (LOW_MEMORY_DEVICE || LEAN));
    return wanted
      ? {
        minSize: (Number(PAGE_PARAMS.get('lazymin')) || 4096) * 1024,
        cacheBytes: (Number(PAGE_PARAMS.get('lazycache')) || 16) * 1048576,
        log: (text) => log(text, 'memory'),
      }
      : null;
  }

  // Safari on the iPad reloaded the page when a file was downloaded while a game was loading (2026-12-30).
  function downloadWouldHurt() {
    if (!MANY_GAMES || !IS_TOUCH_APPLE || !started) return false;
    setStatus('Safari can reload the page and stop the game when it downloads a file now. Press Stop and reload first, or use "Copy all" in the Log.');
    return true;
  }

  async function launch(event) {
    event.preventDefault();
    if (started) return;
    if (!selection && savedGame === null) {
      setStatus('There is no saved game. Choose a .zip first.', true);
      return;
    }
    if (!selection && savedGame?.savesOnly) {
      setStatus('Only the scores and replays of this game are on this device. Choose its .zip to play.', true);
      return;
    }
    if (!baseImage) startBaseImage(); // retry after an earlier failure

    saveSettings();
    started = true;
    document.body.classList.add('running'); // drops the background picture to save memory
    lockSetup();
    showSaved();
    let engineTouched = false; // after this, only a reload gives a clean start

    try {
      await startup;
      if (!(await acquireLockOrTakeOver('installing or running a game'))) {
        throw new Error('Another tab of this site is installing or running a game. Close it first.');
      }

      if (selection || savedGame?.legacy) {
        installing = true;
        let installed;
        try { installed = await runInstall(); } finally { installing = false; }
        if (installed.already) { // recognised: go straight on to playing it
          $('install-panel').hidden = true;
          $('zip').value = '';
          choose(null);
          await loadSavedRecord();
        } else {
          // Start the emulator on a fresh page, without the install's leftover memory.
          try { sessionStorage.setItem(NOTICE_KEY, `Installed and verified ${installed.name}. Tap Launch to play.${installed.kept?.count ? ` The scores and replays already on this device were kept${installed.kept.instead ? ', not the ones in the new files' : ''}.` : ''}`); } catch { /* ignore */ }
          // A reload would cut the base image download short and restart it from zero.
          if (baseLoading && baseImage) {
            setStatus('Installed and verified. Waiting for the base Wine image to finish downloading before reloading…');
            await baseImage.catch(() => {});
          }
          setStatus('Installed and verified. Reloading to free memory…');
          storeLog();
          started = false;
          document.body.classList.remove('running');
          location.reload();
          return;
        }
      }

      manifest = await library.current();
      if (!manifest) {
        await loadSavedRecord();
        throw new Error('There is no saved game. Choose a .zip first.');
      }

      if (manifest.savesOnly) {
        await loadSavedRecord();
        throw new Error('Only the scores and replays of this game are on this device. Choose its .zip to play.');
      }
      if (MANY_GAMES) await freeOtherGames(library);

      if (MANY_GAMES && lazyOptions()) {
        const before = performance.now();
        const bytes = await Dock.installer.storeOnDisk({
          library, manifest, filesOnDisk: lazyOptions(),
          onProgress: (done, total) => { $('dock-status').textContent = `Preparing the big files, only this once: ${Math.floor(done / total * 100)}% (${megabytes1(done)} of ${megabytes1(total)} MB)`; },
        });
        if (bytes) log(`Prepared ${megabytes1(bytes)} MB of big files in ${Math.round(performance.now() - before)} ms.`, 'install');
      }

      setStatus('Checking Boxedwine files…');
      await checkFiles();
      $('base-reload').disabled = true;
      setStatus('Waiting for the base Wine image…');
      const rootBytes = await baseImage;
      const leanBlob = rootBytes instanceof Blob ? rootBytes : null;
      engineTouched = true;
      await prepareLazyJit();
      if (lazyJit.mode !== 'off') await discardSavedRegistry();
      configureShell(rootBytes);
      baseImage = null; // the engine has its own reference now
      setStatus('Loading Boxedwine…');
      journal.write({ kind: 'load', state: 'running', phase: 'starting' });
      await loadEngine();
      engineLoaded = true;
      checkEngineHooks();
      await waitUntilReady();
      await tidyMemory('after loading the engine');
      if (leanBlob) {
        leanFile = Dock.installer.createLeanFile({ FS: window.FS, path: `/${ROOT_ZIP}`, blob: leanBlob, listKey: 'anytouhou-lean-base', log: (text) => log(text, 'memory') });
        await leanFile.preload();
        log(`Lean: ${leanFile.stats.preloaded} pieces of the Wine image loaded in advance (${MB(leanFile.stats.residentBytes)} of ${MB(leanFile.stats.size)}).`, 'memory');
      }

      setStatus('Loading the game into the emulator…');
      const root = `${Config.d_drive}/${GAME_DIR}`;
      const lazy = lazyOptions();
      log(`Device memory class: ${LOW_MEMORY_DEVICE ? 'low' : 'normal'} (${IS_TOUCH_APPLE ? 'Apple touch device' : DEVICE_MEMORY_GB ? `browser says ${DEVICE_MEMORY_GB} GB` : IS_ANDROID ? 'Android, browser does not say' : 'browser does not say'})`, 'memory');
      if (lazy) log('Lazy files are on: big game files stay in browser storage and are read when the game asks for them.', 'memory');
      let english = null;
      const englishGame = manifest?.game?.profileId || 'th06';
      if (!ENGLISH) {
        log('English patch is off (?english=0).', 'english');
      } else if (!ENGLISH_GAMES.has(englishGame)) {
        log(`English patch: no text handler for ${englishGame} yet, so the game stays as it is.`, 'english');
      } else {
        try {
          english = await loadEnglishData(englishGame);
        } catch (error) {
          log(`English patch data could not be loaded (${error.message || error}); the game stays as it is.`, 'english');
        }
      }
      playViews = FIND_ORIGINAL ? await Dock.installer.viewsOfInstall(library, manifest) : [];
      for (const view of playViews) log(`${view.title}: ${view.run}. ${Dock.games.explain(view)}`, 'files');
      const report = await Dock.installer.loadIntoDrive({
        library, manifest, FS: window.FS, root, onProgress: createProgressView(), lazy, english, views: playViews,
      });
      journal.clear(); // loading finished, so there is nothing to report next time
      log(`Game loaded and checked in the emulator drive (${JSON.stringify(report.phaseMs)} ms).`, 'install');
      $('install-panel').hidden = true;
      saveSync = Dock.installer.createSaveSync({
        library, installId: manifest.id, FS: window.FS, root,
        onSaved: (path, what) => log(`Game file ${what}: ${path}`, 'storage'),
      });
      startSaving();
      $('stop').disabled = false;

      const programs = [...new Set([...manifest.programs, ...playViews.map((view) => view.run)])].map((path) => `/${GAME_DIR}/${path}`).filter((path) => {
        try { window.FS.stat(`${Config.d_drive}${path}`); return true; } catch { return false; }
      });
      if (!programs.length) throw new Error('The installed game has no program left to run.');
      showPrograms(programs);
    } catch (error) {
      if (error.damaged && manifest) {
        try { localStorage.setItem(REPAIR_KEY, manifest.id); } catch { /* ignore */ }
      }
      journal.clear(); // this failure was handled and is shown to the user
      if (engineTouched) {
        if (!engineLoaded) $('base-reload').disabled = true;
        $('stop').disabled = false;
      } else {
        dropLock();
        unlockSetup();
      }
      setStatus(error.message || String(error), true);
    }
  }

  // Boxedwine's Wine garbles a program name with Japanese characters when it comes in on
  // the command line, and then cannot find the file (black screen, "not found" in the
  // log). So such a program is run from an ASCII-named copy in the same folder. This
  // does not change how the game opens its own Japanese-named data files; that part
  // depends on the Japanese locale setting and is not verified.
  function asciiProgram(path) {
    const slash = path.lastIndexOf('/');
    if (!/[^\x00-\x7f]/.test(path.slice(slash + 1))) return path;
    const alias = `${path.slice(0, slash + 1)}anytouhou-run.exe`;
    try {
      window.FS.writeFile(`${Config.d_drive}${alias}`, window.FS.readFile(`${Config.d_drive}${path}`));
      log(`"${path.slice(slash + 1)}" has non-ASCII characters in its name. Running a copy named anytouhou-run.exe instead.`, 'files');
      return alias;
    } catch (error) {
      log(`Could not make an ASCII-named copy: ${error.message || error}. Using the original name.`, 'error');
      return path;
    }
  }

  // ---------- JIT cache recording ----------
  // With ?record=1 the engine keeps every block it translates. This saves them as a zip, minus
  // the blocks that came from the game's own program files, so the zip holds only Wine and
  // Linux code and is safe to publish. Put the result next to the page as wasm-jit-modules.zip.
  function peRange(bytes) {
    // [ImageBase, ImageBase + SizeOfImage) of a 32-bit Windows program, or null.
    if (bytes.length < 0x100) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint16(0, true) !== 0x5a4d) return null;
    const pe = view.getUint32(0x3c, true);
    if (pe + 0x60 > bytes.length || view.getUint32(pe, true) !== 0x00004550) return null;
    const optional = pe + 24;
    if (view.getUint16(optional, true) !== 0x10b) return null; // 32-bit programs only
    const base = view.getUint32(optional + 28, true);
    const size = view.getUint32(optional + 56, true);
    return size ? { base, end: base + size } : null;
  }

  function gameProgramRanges(exePath) {
    const folder = exePath.slice(0, exePath.lastIndexOf('/') + 1);
    const names = window.FS.readdir(`${Config.d_drive}${folder}`).filter((n) => /\.(exe|dll)$/i.test(n));
    const ranges = [];
    for (const name of names) {
      try {
        const range = peRange(window.FS.readFile(`${Config.d_drive}${folder}${name}`));
        if (range) ranges.push({ name, ...range });
      } catch (error) { /* a file that cannot be read cannot have been run */ }
    }
    return ranges;
  }

  const hex8 = (n) => (n >>> 0).toString(16).padStart(8, '0');

  // Writes a zip without holding a second full copy in memory: each file is compressed on its own,
  // and finished pieces are moved into a Blob every few MB (the browser may keep a big Blob on disk).
  // A phone tab that already holds the whole emulator could not afford the old all-at-once zip.
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function zipLowMemory(items, onProgress) {
    const canDeflate = typeof CompressionStream === 'function';
    const encoder = new TextEncoder();
    let blob = new Blob([]);
    let parts = [];
    let partBytes = 0;
    let offset = 0;
    const central = [];
    let rawTotal = 0;
    for (let i = 0; i < items.length; i++) {
      const data = items[i].data instanceof Uint8Array ? items[i].data : new Uint8Array(items[i].data);
      const name = encoder.encode(items[i].name);
      const crc = crc32(data);
      let body = data;
      let method = 0;
      if (canDeflate && data.length > 64) {
        const packed = await deflateRaw(data);
        if (packed.length < data.length) { body = packed; method = 8; }
      }
      const head = new Uint8Array(30 + name.length);
      const hv = new DataView(head.buffer);
      hv.setUint32(0, 0x04034b50, true); hv.setUint16(4, 20, true); hv.setUint16(6, 0x0800, true);
      hv.setUint16(8, method, true); hv.setUint32(14, crc, true);
      hv.setUint32(18, body.length, true); hv.setUint32(22, data.length, true);
      hv.setUint16(26, name.length, true); head.set(name, 30);
      const entry = new Uint8Array(46 + name.length);
      const ev = new DataView(entry.buffer);
      ev.setUint32(0, 0x02014b50, true); ev.setUint16(4, 20, true); ev.setUint16(6, 20, true); ev.setUint16(8, 0x0800, true);
      ev.setUint16(10, method, true); ev.setUint32(16, crc, true);
      ev.setUint32(20, body.length, true); ev.setUint32(24, data.length, true);
      ev.setUint16(28, name.length, true); ev.setUint32(42, offset, true); entry.set(name, 46);
      central.push(entry);
      parts.push(head, body);
      partBytes += head.length + body.length;
      offset += head.length + body.length;
      rawTotal += data.length;
      if (partBytes > 8 * 1048576) { blob = new Blob([blob, ...parts]); parts = []; partBytes = 0; }
      if (i % 500 === 0) { onProgress?.(i, items.length); await pause(0); }
    }
    let centralSize = 0;
    for (const e of central) centralSize += e.length;
    const end = new Uint8Array(22);
    const dv = new DataView(end.buffer);
    dv.setUint32(0, 0x06054b50, true); dv.setUint16(8, items.length, true); dv.setUint16(10, items.length, true);
    dv.setUint32(12, centralSize, true); dv.setUint32(16, offset, true);
    blob = new Blob([blob, ...parts, ...central, end], { type: 'application/zip' });
    return { blob, rawTotal };
  }
  function saveFile(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 600000); // the save prompt can stay open for minutes
  }
  // Writes the log to storage now, so a tab that is killed during a heavy step still shows how far it got.
  const checkpoint = async (text) => { log(text, 'jit'); flushLog(); storeLog(); await pause(60); };

  // ---------- Recorded JIT cache kept on disk between "Save" and "Download" ----------
  // Saving happens in two page loads. While the emulator runs, the recorded blocks are moved into
  // IndexedDB in small batches (disk, a few MB in memory at a time). Then the page reloads, which
  // frees everything the emulator held, and the zip is built from IndexedDB on the fresh page.
  const JIT_DB = 'anytouhou-jit-recording';
  function jitDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(JIT_DB, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('blocks'); request.result.createObjectStore('meta'); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  const jitTx = (db, stores, mode, fn) => new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('storage write was aborted'));
    result = fn(tx);
  });
  const reqValue = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

  async function readJitMeta() {
    try {
      const db = await jitDb();
      const tx = db.transaction('meta', 'readonly');
      const meta = await reqValue(tx.objectStore('meta').get('info'));
      db.close();
      return meta || null;
    } catch { return null; }
  }

  // Builds the zip from the stored blocks, a batch at a time, and downloads it.
  async function downloadStoredJitCache() {
    const button = testButton('jit-save');
    button.disabled = true;
    try {
      const meta = await readJitMeta();
      if (!meta || !meta.complete) throw new Error('No finished recording is stored.');
      const db = await jitDb();
      const encoder = new TextEncoder();
      const canDeflate = typeof CompressionStream === 'function';
      let blob = new Blob([]);
      let parts = [];
      let partBytes = 0;
      let offset = 0;
      let count = 0;
      let rawTotal = 0;
      const central = [];
      let lastKey = null;
      for (;;) {
        // One short read transaction per batch; compressing happens outside it.
        const batch = await new Promise((resolve, reject) => {
          const out = [];
          const tx = db.transaction('blocks', 'readonly');
          const range = lastKey === null ? null : IDBKeyRange.lowerBound(lastKey, true);
          const request = tx.objectStore('blocks').openCursor(range);
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor || out.length >= 5) { resolve(out); return; }
            out.push([cursor.key, cursor.value]);
            cursor.continue();
          };
          request.onerror = () => reject(request.error);
        });
        if (!batch.length) break;
        // Each stored record is a pack (names, sizes, one Blob) or, from older builds, one block.
        const entries = [];
        for (const [key, value] of batch) {
          lastKey = key;
          if (value && value.names) {
            const all = new Uint8Array(await value.data.arrayBuffer());
            let at = 0;
            value.names.forEach((name, k) => { entries.push([name, all.subarray(at, at + value.sizes[k])]); at += value.sizes[k]; });
          } else {
            entries.push([key, value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value instanceof Uint8Array ? value : new Uint8Array(value)]);
          }
        }
        for (const [key, data] of entries) {
          const name = encoder.encode(key);
          const crc = crc32(data);
          let body = data;
          let method = 0;
          if (canDeflate && data.length > 64) {
            const packed = await deflateRaw(data);
            if (packed.length < data.length) { body = packed; method = 8; }
          }
          const head = new Uint8Array(30 + name.length);
          const hv = new DataView(head.buffer);
          hv.setUint32(0, 0x04034b50, true); hv.setUint16(4, 20, true); hv.setUint16(6, 0x0800, true);
          hv.setUint16(8, method, true); hv.setUint32(14, crc, true);
          hv.setUint32(18, body.length, true); hv.setUint32(22, data.length, true);
          hv.setUint16(26, name.length, true); head.set(name, 30);
          const entry = new Uint8Array(46 + name.length);
          const ev = new DataView(entry.buffer);
          ev.setUint32(0, 0x02014b50, true); ev.setUint16(4, 20, true); ev.setUint16(6, 20, true); ev.setUint16(8, 0x0800, true);
          ev.setUint16(10, method, true); ev.setUint32(16, crc, true);
          ev.setUint32(20, body.length, true); ev.setUint32(24, data.length, true);
          ev.setUint16(28, name.length, true); ev.setUint32(42, offset, true); entry.set(name, 46);
          central.push(entry);
          parts.push(head, body);
          partBytes += head.length + body.length;
          offset += head.length + body.length;
          rawTotal += data.length;
          count++;
          if (partBytes > 8 * 1048576) { blob = new Blob([blob, ...parts]); parts = []; partBytes = 0; }
        }
        setStatus(`Building the JIT cache zip: ${count} of ${meta.count} files…`);
        await pause(0);
      }
      db.close();
      let centralSize = 0;
      for (const e of central) centralSize += e.length;
      const end = new Uint8Array(22);
      const dv = new DataView(end.buffer);
      dv.setUint32(0, 0x06054b50, true); dv.setUint16(8, count, true); dv.setUint16(10, count, true);
      dv.setUint32(12, centralSize, true); dv.setUint32(16, offset, true);
      blob = new Blob([blob, ...parts, ...central, end], { type: 'application/zip' });
      log(`JIT cache zip built from storage: ${count} files, ${(blob.size / 1e6).toFixed(1)} MB (${(rawTotal / 1e6).toFixed(0)} MB before compression).`, 'jit');
      if (count !== meta.count) log(`Warning: ${meta.count} files were stored but ${count} were read back.`, 'error');
      saveFile(blob, meta.file);
      setStatus(`Downloaded ${meta.file}. Upload it next to index.html with this name.`);
    } catch (error) {
      log(`Building the JIT cache zip failed: ${error.message || error}`, 'error');
      setStatus(`Could not build the JIT cache zip: ${error.message || error}`, true);
    } finally {
      button.disabled = false;
    }
  }


  // Lists the browser databases of this site with their stores and record counts. Used to see
  // whether the engine already keeps recorded JIT blocks on disk by itself.
  async function logStorageReport() {
    if (!indexedDB.databases) return;
    try {
      const list = await indexedDB.databases();
      for (const info of list) {
        if (!info.name) continue;
        const db = await new Promise((resolve, reject) => {
          const r = indexedDB.open(info.name);
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
          r.onupgradeneeded = () => { r.transaction.abort(); };
        }).catch(() => null);
        if (!db) { log(`Storage: database "${info.name}" could not be opened`, 'storage'); continue; }
        const parts = [];
        for (const name of Array.from(db.objectStoreNames)) {
          try {
            const count = await new Promise((resolve, reject) => {
              const r = db.transaction(name, 'readonly').objectStore(name).count();
              r.onsuccess = () => resolve(r.result);
              r.onerror = () => reject(r.error);
            });
            parts.push(`${name}=${count}`);
          } catch { parts.push(`${name}=?`); }
        }
        db.close();
        log(`Storage: database "${info.name}" v${info.version}: ${parts.join(', ') || 'no stores'}`, 'storage');
      }
    } catch (error) {
      log(`Storage report failed: ${error.message || error}`, 'storage');
    }
  }

  // Buttons that only a test switch needs are not in index.html. They are made here, and only called for when that
  // switch is on, so no other address shows them.
  function testButton(id) {
    let button = $(id);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.id = id;
      $('stop').parentElement.append(button);
    }
    return button;
  }

  async function offerStoredJitCache() {
    const meta = await readJitMeta();
    if (!meta || !meta.complete) return;
    const button = testButton('jit-save');
    button.textContent = `Download recorded JIT cache (${meta.count} blocks, ${meta.engine})`;
    button.onclick = downloadStoredJitCache;
    log(`A recorded JIT cache is stored (${meta.count} blocks, engine ${meta.engine}, recorded ${meta.savedAt}). Press "${button.textContent}" to download it.`, 'jit');
  }

  // ---------- Saving while recording ----------
  // Every few seconds the blocks recorded since the last time are moved to browser storage (disk):
  // the game's own code is left out, the rest is written in small batches. So when the run ends
  // there is almost nothing left to save, and nothing big ever has to be done at once.
  const jitRec = {
    db: null, ranges: null, stored: new Set(), seen: new Set(), kept: 0, dropped: 0,
    busy: false, timer: null, flushes: 0, failed: false, regions: new Map(), packs: 0,
  };

  async function jitRecStart() {
    if (jitRec.timer) return;
    try {
      jitRec.db = await jitDb();
      await jitTx(jitRec.db, ['blocks', 'meta'], 'readwrite', (tx) => { tx.objectStore('blocks').clear(); tx.objectStore('meta').clear(); });
      log('JIT cache: recording to browser storage as the game runs (every 3 s, ~200 blocks per stored record).', 'jit');
    } catch (error) {
      jitRec.failed = true;
      log(`JIT cache: browser storage could not be opened: ${error.message || error}`, 'error');
      return;
    }
    jitRec.timer = setInterval(() => { jitRecFlush(false).catch(() => {}); }, 3000);
  }

  // Moves the blocks that are not stored yet. Returns how many were added.
  async function jitRecFlush(final) {
    if (jitRec.busy || jitRec.failed || !jitRec.db) return 0;
    const cache = typeof Module !== 'undefined' ? Module.wasmJitCache : null;
    if (!cache || !cache.size) return 0;
    jitRec.busy = true;
    try {
      if (!jitRec.ranges) {
        const ranges = gameProgramRanges($('exe').value);
        if (!ranges.some((r) => $('exe').value.toLowerCase().endsWith(`/${r.name.toLowerCase()}`) || /anytouhou-run\.exe$/i.test(r.name))) return 0; // the program is not readable yet
        jitRec.ranges = ranges;
        log(`Game program ranges that will be left out: ${ranges.map((r) => `${r.name} ${hex8(r.base)}-${hex8(r.end)}`).join(', ')}`, 'jit');
      }
      const inGame = (eip) => jitRec.ranges.some((r) => eip >= r.base && eip < r.end);
      const fresh = [];
      const limit = final ? Infinity : 2000; // at most this many per round while playing
      for (const [k, data] of cache) {
        const key = String(k);
        if (jitRec.seen.has(key)) continue;
        const parsed = parseWasmJitCacheKey(key);
        if (!parsed) continue;
        jitRec.seen.add(key);
        const region = hex8(parsed.eip).slice(0, 2);
        const count = jitRec.regions.get(region) || [0, 0];
        if (inGame(parsed.eip)) { jitRec.dropped++; count[1]++; } else { fresh.push([key, data]); count[0]++; }
        jitRec.regions.set(region, count);
        if (fresh.length >= limit) break;
      }
      // Safari stores each value as its own file, which is slow (about 30 per second), so ~200
      // blocks are packed into one stored record: their names, their sizes and one Blob of all bytes.
      const PACK = 200;
      for (let i = 0; i < fresh.length; i += PACK) {
        const slice = fresh.slice(i, i + PACK);
        const record = {
          names: slice.map(([key]) => `${key}.wasm`),
          sizes: slice.map(([, data]) => data.byteLength),
          data: new Blob(slice.map(([, data]) => data)),
        };
        const id = `pack-${String(jitRec.packs++).padStart(5, '0')}`;
        await jitTx(jitRec.db, ['blocks'], 'readwrite', (tx) => { tx.objectStore('blocks').put(record, id); });
        for (const [key] of slice) jitRec.stored.add(key);
        if (final) {
          setStatus(`Saving the JIT cache: ${jitRec.stored.size} blocks stored…`);
          if (((i / PACK) | 0) % 10 === 0) log(`JIT cache: ${jitRec.stored.size} Wine blocks stored so far`, 'jit');
        }
        await pause(0);
      }
      jitRec.kept = jitRec.stored.size;
      jitRec.flushes++;
      if (fresh.length && (jitRec.flushes <= 5 || jitRec.flushes % 5 === 0 || final)) {
        log(`JIT cache: ${jitRec.kept} Wine blocks in storage (+${fresh.length}), ${jitRec.dropped} game blocks left out.`, 'jit');
        storeLog();
      }
      return fresh.length;
    } catch (error) {
      jitRec.failed = true;
      log(`JIT cache: writing to browser storage failed: ${error.message || error}`, 'error');
      return 0;
    } finally {
      jitRec.busy = false;
    }
  }

  // Ends the recording: stores what is left plus the block list, then reloads the page so the
  // emulator's memory is freed. The fresh page offers the download.
  async function saveJitCache() {
    const button = testButton('jit-save');
    button.disabled = true;
    try {
      if (jitRec.failed) throw new Error('writing to browser storage failed during the run (see the log above)');
      if (typeof Module._wasm_jit_mt_prepare_export === 'function') Module._wasm_jit_mt_prepare_export();
      clearInterval(jitRec.timer);
      jitRec.timer = null;
      while (jitRec.busy) await pause(50);
      await checkpoint('Saving the JIT cache: storing the last blocks…');
      for (let round = 0; round < 50; round++) {
        if (!(await jitRecFlush(true))) break;
      }
      if (jitRec.failed) throw new Error('writing to browser storage failed (see the log above)');
      if (!jitRec.kept) throw new Error('No Wine blocks were recorded. Is this the ?record=1 page, and has the game run?');
      for (const key of jitRec.stored) if (jitRec.ranges.some((r) => { const e = parseWasmJitCacheKey(key).eip; return e >= r.base && e < r.end; })) throw new Error('Internal check failed: a game block was kept. Do not upload anything from this run.');
      if (Module.wasmJitBlockMeta && Module.wasmJitBlockMeta.size > 0) {
        const entries = Array.from(Module.wasmJitBlockMeta.values()).filter((e) => e && jitRec.stored.has(e.key)).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
        const manifest = { version: 1, cacheVersion: BOXEDWINE_WASM_JIT_CACHE_VERSION, generatedAt: new Date().toISOString(), entryCount: entries.length, runtime: Module.wasmJitRuntimeConstants || null, entries };
        const bytes = new TextEncoder().encode(JSON.stringify(manifest));
        const record = { names: ['boxedwine-jit-manifest.json'], sizes: [bytes.length], data: new Blob([bytes]) };
        await jitTx(jitRec.db, ['blocks'], 'readwrite', (tx) => { tx.objectStore('blocks').put(record, 'manifest'); });
      }
      log(`JIT cache: ${jitRec.kept} Wine blocks kept, ${jitRec.dropped} game blocks left out.`, 'jit');
      log(`Blocks per 16 MB address region (kept/left out): ${[...jitRec.regions].sort().map(([r, [k, d]]) => `${r}xxxxxx ${k}/${d}`).join('  ')}`, 'jit');
      const count = jitRec.stored.size + (Module.wasmJitBlockMeta && Module.wasmJitBlockMeta.size > 0 ? 1 : 0);
      const meta = { complete: true, count, file: JIT_CACHE_FILE, engine: VARIANT, savedAt: new Date().toISOString() };
      await jitTx(jitRec.db, ['meta'], 'readwrite', (tx) => { tx.objectStore('meta').put(meta, 'info'); });
      jitRec.db.close();
      await checkpoint(`Saving the JIT cache: done, ${count} files are in storage. Reloading to free the emulator's memory; then press "Download recorded JIT cache".`);
      location.reload();
    } catch (error) {
      log(`Saving the JIT cache failed: ${error.message || error}`, 'error');
      setStatus(`Could not save the JIT cache: ${error.message || error}`, true);
    } finally {
      button.disabled = false;
    }
  }

  // ---------- Autopilot ----------
  // For recording the JIT cache without watching the game: the picture is hidden (see styles.css)
  // and keys are sent the way the on-screen buttons send them. The menus are walked with the
  // confirm key, then the ship holds the shot key and wanders about, bombing now and then. Holding
  // the shot key also moves through any talking and a continue question. Last, the pause menu.
  let autopilotStop = false;
  async function runAutopilot() {
    const wait = (Number(PAGE_PARAMS.get('autowait')) || 45) * 1000;
    const minutes = Number(PAGE_PARAMS.get('autominutes')) || 4;
    const tap = async (code, hold = 180) => { press(code, 'auto'); await pause(hold); release(code, 'auto'); };
    const alive = () => !autopilotStop && $('stop') && !$('stop').disabled;
    const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    log(`Autopilot: the picture is hidden. Starting in ${wait / 1000} s, playing for ${minutes} min.`, 'jit');
    await pause(wait);
    for (let i = 0; i < 6 && alive(); i++) { await tap('KeyZ'); await pause(2500); } // title, difficulty, character, shot type
    log('Autopilot: playing.', 'jit');
    press('KeyZ', 'auto');
    const end = performance.now() + minutes * 60000;
    let held = [];
    while (performance.now() < end && alive()) {
      for (const code of held) release(code, 'auto');
      held = [];
      for (const code of arrows) if (Math.random() < 0.3) { press(code, 'auto'); held.push(code); }
      if (Math.random() < 0.3) { press('ShiftLeft', 'auto'); held.push('ShiftLeft'); }
      if (Math.random() < 0.04) tap('KeyX');
      await pause(300 + Math.random() * 600);
    }
    for (const code of held) release(code, 'auto');
    release('KeyZ', 'auto');
    if (alive()) {
      await tap('Escape'); await pause(1500);
      await tap('ArrowDown'); await pause(800);
      await tap('KeyZ'); await pause(4000);
    }
    log('Autopilot: finished.', 'jit');
    if (RECORDING && alive()) { await saveJitCache(); return; }
    setStatus('Autopilot finished. You can save the JIT cache.');
  }

  function runProgram() {
    startSoundEarly();
    connectMidi();
    watchPictures();
    leanFile?.start(); // from here on, pieces of the Wine image that nobody reads are forgotten
    if (IS_WEBKIT_ENGINE) { // Chrome frees this by itself while the game runs: 541 MB without these two, 528 and 537 with them
      setTimeout(() => tidyMemory('while Wine starts'), 12000);
      setTimeout(() => tidyMemory('while the game starts'), 30000);
    }
    try {
      // The engine adds LANG/LC_ALL=en_US.UTF-8 only when they are not given. glibc lets LC_ALL
      // override LANG, so this one value is enough. The shell's env parameter needs quoted
      // text, so the value is set directly.
      Config.envProp = $('japanese').checked ? 'LC_ALL=ja_JP.UTF-8' : '';
      $('placeholder').hidden = true;
      $('exe-picker').hidden = true;
      $('fullscreen').disabled = false;
      log(`Running ${$('exe').value}; resolution ${$('resolution').value}, sound ${$('sound').checked}, Japanese locale ${$('japanese').checked}`);
      if (TRACK) window.AnyTouhouTracker.start();
      execute(asciiProgram($('exe').value));
      $('custom').disabled = true;
      running = true;
      keepScreenOn();
      showOverlay();
      $('canvas').focus();
      setStatus('Started.');
    } catch (error) {
      setStatus(`Could not start the program: ${error.message}. Press "Stop and reload".`, true);
    }
  }

  // A running engine cannot be unloaded, so stopping means saving and reloading.
  async function stop() {
    stallWatch.pictures?.summary('since the last summary');
    $('stop').disabled = true;
    releaseAll();
    if (engineLoaded && window.FS) {
      setStatus('Saving…');
      clearInterval(saveTimer);
      try {
        await Promise.race([
          (async () => {
            await flushSaves(true);
            await new Promise((resolve, reject) => window.FS.syncfs(false, (e) => (e ? reject(e) : resolve())));
          })(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 20000)),
        ]);
      } catch (error) {
        const leave = window.confirm('Saving could not be confirmed. Reload anyway? Recent progress may be lost.');
        if (!leave) {
          if (saveSync) startSaving();
          $('stop').disabled = false;
          setStatus(`Not reloaded. Save error: ${error.message || error}`, true);
          return;
        }
      }
    }
    if (TRACK && window.AnyTouhouTracker.running && await offerTrackerFile()) return;
    started = false; // skips the leave-page warning
    location.reload();
  }

  // Tracker runs only: the record is in this page's memory, so the page must not reload before the file is saved.
  async function offerTrackerFile() {
    try {
      const file = await window.AnyTouhouTracker.finish(entries.join('\n'), `Build ${BUILD_ID}, engine ${VARIANT}, ${navigator.userAgent}\nPage ${location.search}, program ${$('exe').value}`, (text) => setStatus(text));
      if (!file) return false;
      let kept = false;
      try { await keepTrackerFile(file); kept = true; } catch (error) { log(`The tracker file could not be kept in browser storage: ${error.message || error}`, 'track'); }
      showTrackerButton(file, kept);
      log(`Tracker file ready: ${file.name}, ${file.blob.size} bytes`, 'track');
      setStatus(`The tracker file is ready. Press "Save tracker file". ${kept ? 'It also stays on this device, so you can still save it after a reload.' : 'Check that it is really saved before you press "Stop and reload" again.'}`);
      $('stop').disabled = false;
      return true;
    } catch (error) {
      log(`Making the tracker file failed: ${error.stack || error}`, 'track');
      setStatus(`The tracker file could not be made: ${error.message || error}. The log says more.`, true);
      $('stop').disabled = false;
      return true;
    }
  }

  // The last tracker file is kept in browser storage until the next one, because a browser can swallow the save prompt
  // without telling the page (iPad, 2026-12-28), and the reload then took the only copy with it.
  const TRACK_DB = 'anytouhou-tracker', TRACK_FLAG = 'anytouhou-tracker-file';
  async function trackerStore(mode, operation) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(TRACK_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('files');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('files', mode), request = operation(transaction.objectStore('files'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('not stored'));
      });
    } finally { db.close(); }
  }
  async function keepTrackerFile(file) {
    await trackerStore('readwrite', (store) => store.put({ blob: file.blob, name: file.name, at: Date.now() }, 'last'));
    try { localStorage.setItem(TRACK_FLAG, '1'); } catch { /* the button then only shows until the reload */ }
  }
  function showTrackerButton(file, kept) {
    const button = testButton('track-save');
    button.disabled = false;
    button.textContent = `Save tracker file (${(file.blob.size / 1048576).toFixed(1)} MB${file.at ? `, ${new Date(file.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''})`;
    button.onclick = () => {
      saveFile(file.blob, file.name);
      setStatus(`Your browser should now ask where to save ${file.name}. If nothing appears, press the button again.${kept ? ' The file stays on this device until the next tracker run.' : ''}`);
    };
  }
  async function offerKeptTrackerFile() {
    try {
      if (!localStorage.getItem(TRACK_FLAG)) return;
      const file = await trackerStore('readonly', (store) => store.get('last'));
      if (file?.blob && !started) showTrackerButton(file, true);
    } catch (error) { log(`The kept tracker file could not be read: ${error.message || error}`, 'track'); }
  }

  // ---------- Refresh site files ----------
  // Fetches every page file again past the browser's HTTP cache, empties Cache Storage and
  // removes service workers, then reloads. The saved game, base image, settings and
  // button layout live in IndexedDB and localStorage, which this does not touch.

  async function refreshSiteFiles() {
    if (started) {
      setStatus('Stop the game first ("Stop and reload"), then refresh the site files.', true);
      return;
    }
    if (baseLoading && !window.confirm('The base Wine image is still downloading, and reloading will restart it. Refresh anyway?')) return;
    $('refresh-files').disabled = true;
    setStatus('Refreshing the site files…');
    try {
      const urls = new Set([ENGINE_JS, ENGINE_WASM, 'coi-serviceworker.js', location.href.split('#')[0]]);
      for (const el of document.querySelectorAll('script[src], link[rel="stylesheet"]')) {
        urls.add(el.getAttribute('src') || el.getAttribute('href'));
      }
      const results = await Promise.allSettled([...urls].map((url) => fetch(url, { cache: 'reload' })));
      const failed = results.filter((r) => r.status === 'rejected' || !r.value.ok).length;
      log(`Fetched ${urls.size - failed} of ${urls.size} page files fresh.`, 'files');

      let removed = 0;
      if (window.caches) {
        for (const key of await caches.keys()) { if (await caches.delete(key)) removed++; }
      }
      const workers = (await navigator.serviceWorker?.getRegistrations?.()) || [];
      for (const worker of workers) await worker.unregister();
      log(`Removed ${removed} cache(s) and ${workers.length} service worker(s).`, 'files');
      setStatus(failed ? `Reloading (${failed} file(s) could not be refreshed)…` : 'Reloading with fresh files…');
      storeLog();
      started = false;
      location.reload();
    } catch (error) {
      $('refresh-files').disabled = false;
      setStatus(`Could not refresh the site files: ${error.message || error}`, true);
    }
  }

  // ---------- Setup ----------

  function init() {
    setupLogButtons();
    $('zip').value = '';
    $('clear-save').addEventListener('click', clearSavedGame);
    $('saved-game').addEventListener('change', async () => {
      if (started) return;
      const name = $('saved-game').value;
      if (!savedGames.find((saved) => saved.library.name === name)?.savesOnly) setActive(name);
      await loadSavedRecord(name);
    });
    $('install-cancel').addEventListener('click', () => installAbort?.abort());
    $('install-report').addEventListener('click', () => {
      if (downloadWouldHurt()) return;
      downloadText('anytouhou-install-report.json', JSON.stringify(lastReport, null, 2));
    });
    try {
      lastReport = JSON.parse(localStorage.getItem(REPORT_KEY));
      const notice = sessionStorage.getItem(NOTICE_KEY);
      sessionStorage.removeItem(NOTICE_KEY);
      if (notice) setStatus(notice);
    } catch { /* storage blocked */ }
    if (lastReport) {
      $('install-report').disabled = false;
      $('install-panel').hidden = false;
      $('install-phase').textContent = 'Last install report';
    }
    startup = recover();
    // Save the game's files when the page is hidden, which may be the last chance.
    const saveNow = () => flushSaves(true).catch((error) => log(`Saving failed: ${error.message}`, 'storage'));
    document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
    window.addEventListener('pagehide', saveNow);
    // Default the overlay on for touch screens; a saved choice overrides this.
    $('show-touch').checked = navigator.maxTouchPoints > 0;
    loadSettings();
    setupTouch();
    // On a first visit the service worker reloads the page straight away, which would
    // cut this download short. Launch starts it later if it did not start here.
    if (window.crossOriginIsolated) { try { sessionStorage.removeItem(SETUP_TRIES_KEY); } catch { /* ignore */ } }
    if (window.crossOriginIsolated) tidyMemory('at page start (the page before this one)').finally(() => { if (!baseImage) startBaseImage(); });
    else { showBase(0, 'Setting up the page. It reloads once on the first visit.'); finishFirstVisit(); }
    $('base-reload').addEventListener('click', () => startBaseImage(true));
    $('refresh-files').addEventListener('click', refreshSiteFiles);
    $('custom').addEventListener('change', selectProgram);
    $('show-touch').addEventListener('change', showOverlay);

    $('setup').addEventListener('submit', launch);
    $('setup').addEventListener('change', saveSettings);
    $('stop').addEventListener('click', stop);
    if (RECORDING) {
      testButton('jit-save').textContent = 'Save Wine-only JIT cache';
      testButton('jit-save').onclick = saveJitCache;
      offerStoredJitCache();
    }
    if (TRACK) offerKeptTrackerFile(); // the file stays on the device, but only ?track=1 offers it
    logStorageReport();
    if (RECORDING) {
      // A new run records new blocks, so the button goes back to saving them.
      $('run-exe').addEventListener('click', () => {
        $('jit-save').textContent = 'Save Wine-only JIT cache';
        $('jit-save').onclick = saveJitCache;
        jitRecStart();
      });
    }
    $('run-exe').addEventListener('click', runProgram);
    if (AUTOPILOT) {
      $('run-exe').addEventListener('click', () => { autopilotStop = false; runAutopilot(); });
      $('stop').addEventListener('click', () => { autopilotStop = true; });
    }
    if (!WATCH_OFF) startMemoryReporter();

    // iPad Safari: the file dialog must be opened directly from a tap.
    $('pick-zip').addEventListener('click', () => $('zip').click());
    $('zip').addEventListener('change', (e) => onZip(e.target.files[0]));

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
  if (WATCH_OFF) log('Page diagnostics are off (?watch=off): no stall watch, no [jit] new-code lines, no memory report. Only the engine\'s own lines and the d3d8wrap lines are logged.', 'env');
  else startStallWatch();
  init();
})();
