// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
/* AnyTouhou full tracker, page part. Loaded only with ?track=1 or ?track=times (see index.html).
 *
 *   track=1       measure everything, picture by picture, and make one .zip file at Stop
 *   track=times   only the length of every picture (one clock reading each): play the same stage with it to see
 *                 what the full tracker itself costs
 *   trackmb=64    size of the record in MB; when it is full only the lengths of pictures go on
 *   trackevery=512  one of about this many pieces of emulated code is timed
 *   trackorder=5  every so many seconds one whole picture is recorded in full order
 *   tracktest=1   plants known delays, to check that the tracker finds them
 *
 * The engine part (engine-patches/0003, only in the "track" engine build) gives every moment to exactly one zone. This
 * file adds the page's zones (its timers, event handlers and each WebGL function), and turns the record into text.
 * Nothing leaves the device: the file is made here and saved by the user.
 */
(function (root) {
  'use strict';
  const SYSCALLS = Object.fromEntries('1:exit 3:read 4:write 5:open 6:close 7:waitpid 9:link 10:unlink 11:execve 12:chdir 13:time 15:chmod 19:lseek 20:getpid 21:mount 24:getuid 26:ptrace 27:alarm 30:utime 33:access 36:sync 37:kill 38:rename 39:mkdir 40:rmdir 41:dup 42:pipe 43:times 45:brk 47:getgid 49:geteuid 50:getegid 54:ioctl 55:fcntl 57:setpgid 60:umask 63:dup2 64:getppid 65:getpgrp 66:setsid 75:setrlimit 77:getrusage 78:gettimeofday 83:symlink 85:readlink 90:mmap 91:munmap 93:ftruncate 94:fchmod 97:setpriority 99:statfs 101:ioperm 102:socketcall 104:setitimer 110:iopl 114:wait4 116:sysinfo 117:ipc 118:fsync 119:sigreturn 120:clone 122:uname 123:modify_ldt 125:mprotect 132:getpgid 133:fchdir 140:_llseek 141:getdents 142:newselect 143:flock 144:msync 146:writev 148:fdatasync 150:mlock 151:munlock 155:sched_getparam 157:sched_getscheduler 158:sched_yield 159:sched_get_priority_max 160:sched_get_priority_min 162:nanosleep 163:mremap 166:vm86 168:poll 172:prctl 174:rt_sigaction 175:rt_sigprocmask 179:rt_sigsuspend 180:pread64 181:pwrite64 183:getcwd 186:sigaltstack 190:vfork 191:ugetrlimit 192:mmap2 194:ftruncate64 195:stat64 196:lstat64 197:fstat64 198:lchown32 199:getuid32 200:getgid32 201:geteuid32 202:getegid32 205:getgroups32 206:setgroups32 207:fchown32 208:setresuid32 209:getresuid32 210:setresgid32 211:getresgid32 212:chown32 213:setuid32 214:setgid32 218:mincore 219:madvise 220:getdents64 221:fcntl64 224:gettid 228:fsetxattr 229:getxattr 230:lgetxattr 231:fgetxattr 234:flistxattr 237:fremovexattr 238:tkill 239:sendfile64 240:futex 241:sched_setaffinity 242:sched_getaffinity 243:set_thread_area 252:exit_group 254:epoll_create 255:epoll_ctl 256:epoll_wait 258:set_tid_address 265:clock_gettime 266:clock_getres 267:clock_nanosleep 268:statfs64 269:fstatfs64 270:tgkill 271:utimes 272:fadvise64 291:inotify_init 292:inotify_add_watch 293:inotify_rm_watch 295:openat 296:mkdirat 298:fchownat 300:fstatat64 301:unlinkat 302:renameat 304:symlinkat 305:readlinkat 306:fchmodat 307:faccessat 308:pselect6 311:set_robust_list 314:sync_file_range 318:getcpu 320:utimensat 322:timerfd_create 324:fallocate 325:timerfd_settime 326:timerfd_gettime 327:signalfd4 328:eventfd2 329:epoll_create1 331:pipe2 340:prlimit64 341:name_to_handle_at 342:open_by_handle_at 345:sendmmsg 347:process_vm_readv 348:process_vm_writev 353:renameat2 355:getrandom 356:memfd_create 357:bpf 358:execveat 359:socket 360:socketpair 361:bind 362:connect 363:listen 364:accept4 365:getsockopt 366:setsockopt 367:getsockname 368:getpeername 369:sendto 370:sendmsg 371:recvfrom 372:recvmsg 373:shutdown 383:statx 386:rseq 395:shmget 396:shmctl 397:shmat 403:clock_gettime64 406:clock_getres_time64 407:clock_nanosleep_time64 412:utimensat_time64 413:pselect6_time64 421:sigtimedwait_time64 422:futex_time64 435:clone3 439:faccessat2'.split(' ').map((x) => x.split(':')));
  const Z = { SLEEP: 0, LATE: 1, YIELD: 2, START: 3, TRACKER: 4, THREAD: 32, COUNTER: 96, SYSCALL: 128, X11: 568, JS: 1024, GL: 2048, MAX: 8192 };
  const ZONES = {
    0: 'waiting: the game sleeps until its next timer (page work that the tracker has no hook for would hide here)', 1: 'waiting: that timer is due, the browser comes back late',
    2: 'handed to the browser for a moment while the game has work', 3: 'before the engine first ran',
    4: 'the tracker itself', 5: 'engine: main loop', 6: 'engine: switching between threads', 7: 'engine: running due timers',
    8: 'engine: drawing windows (X11)', 9: 'engine: looking for key presses', 10: 'engine: translating new code',
    11: 'browser: compiling or starting translated code', 12: 'engine: decoding new code', 13: 'engine: loading a page of a file into memory',
    14: 'engine: once a second title and MIPS', 15: 'engine: sound queue check',
  };
  const COUNTERS = {
    96: 'slow memory reads', 97: 'slow memory writes', 98: 'checked memory writes', 99: 'jumps looked up by the engine', 100: 'single instructions emulated',
    101: 'flag helpers', 102: 'condition helpers', 103: 'x87 helpers', 104: 'SSE helpers', 105: 'movsd helpers', 106: 'block entries',
    110: 'instructions (as the engine counts them)', 111: 'pieces of code run', 112: 'of these not yet translated', 113: 'thread turns', 114: 'pieces timed', 115: 'clock readings by the tracker',
    116: 'clock readings by the scheduler', 117: 'returns to the dispatcher', 118: 'pieces seen for the first time', 119: 'engine memory in MB', 120: 'speed check: nanoseconds for a fixed piece of work', 121: 'speed check: picoseconds for one change of part',
  };

  // ======== reading the record (also runs in Node: node anytouhou-tracker.js file.zip-contents-folder) ========
  function* records(bytes) {
    let p = 0;
    const n = () => {
      let v = 0, m = 1, b;
      do { b = bytes[p++]; v += (b & 127) * m; m *= 128; } while (b & 128);
      return v;
    };
    while (p < bytes.length) {
      const type = n();
      if (type === 1) {
        const r = { type, no: n(), start: n() / 1000, ms: n() / 10000, zones: [], groups: [] };
        for (let id = 0, gap; (gap = n());) { id += gap; r.zones.push(id - 1, n() / 10000, n()); }
        for (let id = 0, gap; (gap = n());) { id += gap; r.groups.push(id - 1, n()); }
        yield r;
      } else if (type === 2) {
        const r = { type, at: n() / 1000, blocks: [] };
        for (let id = 0, gap; (gap = n());) { id += gap; r.blocks.push(id - 1, n()); }
        yield r;
      } else if (type === 3) {
        const at = n() / 1000, len = n();
        yield { type, at, text: new TextDecoder().decode(bytes.subarray(p, p + len)) };
        p += len;
      } else throw new Error(`the record is damaged at byte ${p}`);
    }
  }

  function readNames(text) {
    const x = { info: {}, cost: {}, zones: new Map(), processes: new Map(), modules: [], instances: [], groups: [], blocks: [] };
    const pairs = (line) => { const w = line.split(' '), o = {}; for (let i = 1; i + 1 < w.length; i += 2) o[w[i]] = parseFloat(w[i + 1]); return o; };
    for (const line of text.split('\n')) {
      const w = line.split(' ');
      switch (w[0]) {
        case 'I': x.info = { frames: +w[2], bytes: +w[4], room: +w[6], full: +w[8], lengthMs: +w[14], heapMb: +w[16] }; break;
        case 'C': x.cost = pairs(line); break;
        case 'K': x.step = +w[1]; break; // smallest step of the clock, ms
        case 'P': x.processes.set(+w[1], w.slice(2).join(' ')); break;
        case 'Z': x.zones.set(+w[1], w.slice(2).join(' ').replace(/of process (\d+)/g, (all, p) => `of ${x.processes.get(+p) || 'process'} (process ${p})`)); break;
        case 'M': x.modules.push({ name: w[2], size: +w[3], path: w.slice(4).join(' '), symbols: [] }); break;
        case 'S': x.modules[x.modules.length - 1].symbols.push([parseInt(w[1], 16), w[2]]); break;
        case 'N': x.instances.push({ pid: +w[2], base: parseInt(w[3], 16), module: +w[4] }); break;
        case 'G': x.groups.push({ block: +w[1] }); break;
        case 'B': x.blocks.push({ rva: parseInt(w[1], 16), instance: +w[2], group: +w[3], ops: +w[4], interpreted: +w[5], runs: +w[6], n: +w[7], ms: +w[8] }); break;
      }
    }
    // What one run of each piece costs: its own timings when there are enough of them, else the average of its module per instruction.
    // A timing with nothing in it was made next to every real one; its average is what a timing adds by itself.
    const empty = x.cost.emptyN ? x.cost.emptyMs / x.cost.emptyN : 0;
    x.jump = x.cost.gapN ? Math.max(0, x.cost.gapMs / x.cost.gapN - empty - x.cost.block) : 0;
    x.empty = empty;
    const per = new Map();
    const all = { ms: 0, ops: 0 };
    for (const b of x.blocks) {
      b.ms -= b.n * empty;
      const m = x.instances[b.instance].module, s = per.get(m) || { ms: 0, ops: 0 };
      s.ms += b.ms; s.ops += b.n * (b.ops + 4); all.ms += b.ms; all.ops += b.n * (b.ops + 4); per.set(m, s);
    }
    for (const b of x.blocks) {
      const s = per.get(x.instances[b.instance].module), rate = s.ops > 5000 ? Math.max(0, s.ms / s.ops) : all.ops ? all.ms / all.ops : 0;
      b.each = b.n >= 200 ? Math.max(0, b.ms / b.n) : (Math.max(0, b.ms) + rate * (b.ops + 4) * 50) / (b.n + 50);
    }
    const near = (symbols, rva) => {
      let lo = 0, hi = symbols.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (symbols[mid][0] <= rva) lo = mid + 1; else hi = mid; }
      return lo ? symbols[lo - 1] : null;
    };
    for (const g of x.groups) {
      const b = x.blocks[g.block], i = x.instances[b.instance], m = x.modules[i.module], s = near(m.symbols, b.rva);
      g.module = i.module; g.pid = i.pid; g.rva = b.rva;
      g.name = `${m.name}+0x${b.rva.toString(16)}${s ? (s[0] === b.rva ? ` ${s[1]}` : b.rva - s[0] < 0x4000 ? ` (after ${s[1]})` : '') : ''}`;
    }
    for (const b of x.blocks) b.each += x.jump;
    addUp(x);
    return x;
  }
  function addUp(x) {
    for (const g of x.groups) { g.runs = 0; g.ms = 0; g.n = 0; }
    for (const b of x.blocks) { const g = x.groups[b.group]; g.runs += b.runs; g.ms += b.runs * b.each; g.n += b.n; }
    for (const g of x.groups) g.each = g.runs ? g.ms / g.runs : 0;
  }

  // A processor works on many things at once, and reading the clock interrupts that, so one small piece timed alone looks
  // slower than it is in the flow (found 2026-12-28: the single timings added up to twice the real total). The fully recorded
  // pictures have the cure: between two clock readings lie whole stretches of pieces whose real time and exact contents are
  // both known. The cost of each function is moved until the stretches come out right, starting from the single timings
  // (a function with little evidence stays near them). To check it, half of the stretches is held back and predicted.
  function calibrate(x, moments) {
    const step = (x.step || 0.005) * 1000, stretches = []; // microseconds from here on
    for (const m of moments) {
      if (m.reason !== 1) continue; // the slowest pictures are slow for other reasons too, so they would give too high costs
      const w = m.words;
      let zone = -1, t0 = 0, ids = [];
      for (let i = 0; i < w.length; i++) {
        const v = w[i];
        if (v === 0xF000) {
          const next = w[i + 1], t = (w[i + 2] + w[i + 3] * 65536) / 10; i += 3;
          if (zone >= Z.THREAD && zone < Z.COUNTER && ids.length >= 8) stretches.push({ us: t - t0 - x.cost.switch * 1000 - ids.length * x.cost.block * 1000, ids });
          zone = next; t0 = t; ids = [];
        } else { const id = v >= 0xE000 ? ((v & 0xFFF) << 16) | w[++i] : v; if (x.blocks[id]) ids.push(id); }
      }
    }
    if (stretches.length < 400) { x.rough = true; return; }
    const base = x.blocks.map((b) => Math.max(b.each * 1000, 0.002)), n = x.groups.length;
    for (const s of stretches) { // each function once, with everything it did in the stretch: the fitting then has far less to go through
      const sums = new Map();
      for (const i of s.ids) { const g = x.blocks[i].group; sums.set(g, (sums.get(g) || 0) + base[i]); }
      s.g = Uint32Array.from(sums.keys()); s.w = Float64Array.from(sums.values());
    }
    const guess = (s, f) => { let sum = 0; for (let k = 0; k < s.g.length; k++) sum += s.w[k] * f[s.g[k]]; return sum; };
    const odd = (s, sum) => s.us > 6 * sum + 3 * step; // the device did something else in the middle of it
    const fit = (set) => {
      let real = 0, first = 0;
      const f = new Float64Array(n).fill(1);
      for (const s of set) { const g = guess(s, f); if (!odd(s, g)) { real += s.us; first += g; } }
      const scale = first ? real / first : 1; f.fill(scale);
      for (let round = 0; round < 40; round++) {
        const up = new Float64Array(n), down = new Float64Array(n);
        for (const s of set) {
          const sum = guess(s, f); if (odd(s, sum)) continue;
          const ratio = s.us / sum;
          for (let k = 0; k < s.g.length; k++) { const g = s.g[k]; up[g] += s.w[k] * f[g] * ratio; down[g] += s.w[k]; }
        }
        for (let g = 0; g < n; g++) if (down[g]) f[g] = (up[g] + 300 * scale) / (down[g] + 300); // 300 us of evidence count for the single timings
      }
      return f;
    };
    const known = fit(stretches.filter((_, i) => i % 2)), check = new Map();
    let real = 0, said = 0;
    stretches.forEach((s, i) => {
      if (i % 2) return;
      const sum = guess(s, known); if (odd(s, sum)) return;
      real += s.us; said += sum;
      const count = new Map();
      for (const id of s.ids) { const m = x.instances[x.blocks[id].instance].module; count.set(m, (count.get(m) || 0) + 1); }
      const [m, most] = [...count].sort((a, b) => b[1] - a[1])[0];
      if (most > s.ids.length * 0.8) { const c = check.get(m) || [0, 0, 0]; c[0] += s.us; c[1] += sum; c[2] += s.ids.length; check.set(m, c); }
    });
    const f = fit(stretches);
    x.blocks.forEach((b, i) => { b.each = base[i] * f[b.group] / 1000; });
    addUp(x);
    x.check = `Check: costs worked out from one half of ${stretches.length} recorded stretches of code predict the other half's total time to ${((said / real - 1) * 100).toFixed(1)}%. By file (really measured / predicted, ns per piece): `
      + `${[...check].filter((c) => c[1][2] > 3000).sort((a, b) => b[1][0] - a[1][0]).slice(0, 12).map(([m, c]) => `${x.modules[m].name} ${(c[0] / c[2] * 1000).toFixed(0)}/${(c[1] / c[2] * 1000).toFixed(0)}`).join(', ')}.\n`;
  }

  // Second step for the costs: every picture says how long the emulated code really took and how often each function ran.
  // Each picture is compared with the one 20 pictures before it, so that slow changes of the device's own speed cancel out:
  // where a function ran more often than a moment ago, the extra time says what one run costs. The costs from the first step
  // are the starting point and are only left as far as the pictures ask for it; the average picture has to come out right too.
  // Added 2026-12-28, after the test with hidden problems showed single functions at up to 3.7 times their real cost.
  function fitPictures(x, bytes) {
    const LAG = 20, n = x.groups.length, start = x.groups.map((g) => g.each), weight = new Float64Array(n);
    const use = (r) => r.type === 1 && r.no > 0 && r.ms < 100 && r.zones.length;
    let total = 0;
    for (const r of records(bytes)) if (use(r)) { total++; for (let i = 0; i < r.groups.length; i += 2) weight[r.groups[i]] += r.groups[i + 1] * start[r.groups[i]]; }
    if (total < 600) return;
    const top = [...weight.keys()].filter((g) => weight[g] > 0).sort((a, b) => weight[b] - weight[a]).slice(0, 300), at = new Int32Array(n).fill(-1), m = top.length;
    top.forEach((g, i) => { at[g] = i; });
    const cost = Float64Array.from(top, (g) => start[g]), prior = cost.slice(), mean = new Float64Array(m);
    let meanTime = 0, meanCount = 0, noise = 0, used = 0;
    const middle = (a) => a.sort((p, q) => p - q)[a.length >> 1];
    const rows = [];
    for (const r of records(bytes)) {
      if (!use(r)) continue;
      let t = 0, fresh = 0;
      for (let i = 0; i < r.zones.length; i += 3) { const z = r.zones[i]; if (z >= Z.THREAD && z < Z.COUNTER) t += r.zones[i + 1]; else if (z === 10) fresh = r.zones[i + 2]; }
      const runs = new Float32Array(m);
      for (let i = 0; i < r.groups.length; i += 2) { const j = at[r.groups[i]]; if (j < 0) t -= r.groups[i + 1] * start[r.groups[i]]; else runs[j] = r.groups[i + 1]; }
      if (fresh <= 3) { meanCount++; meanTime += t; for (let j = 0; j < m; j++) mean[j] += runs[j]; }
      rows.push({ t, runs, fresh });
    }
    for (let round = 0; round < 4; round++) {
      const G = new Float64Array(m * m), h = new Float64Array(m), left = [];
      used = 0;
      for (let q = LAG; q < rows.length; q++) {
        const { t, runs, fresh } = rows[q], old = rows[q - LAG];
        if (fresh > 3 || old.fresh > 3) continue;
        const ids = [], more = [];
        let rest = t - old.t;
        for (let j = 0; j < m; j++) { const d = runs[j] - old.runs[j]; if (d) { ids.push(j); more.push(d); rest -= d * cost[j]; } }
        left.push(Math.abs(rest));
        if (!round || Math.abs(rest) > 4 * noise) continue; // the device was busy with something else
        used++;
        for (let i = 0; i < ids.length; i++) { const row = ids[i] * m, u = more[i]; h[ids[i]] += u * (t - old.t); for (let j = 0; j <= i; j++) G[row + ids[j]] += u * more[j]; } // ids go up, so this is one half of the table
      }
      noise = Math.max(0.01, 1.4826 * middle(left));
      if (!round) { meanTime /= meanCount || 1; for (let j = 0; j < m; j++) mean[j] /= meanCount || 1; continue; }
      for (let a = 0; a < m; a++) for (let j = 0; j < a; j++) G[j * m + a] = G[a * m + j];
      const s2 = noise * noise * 4, level = s2 / (0.01 * meanTime) ** 2; // the average picture: to about 1%
      for (let a = 0; a < m; a++) { h[a] += level * mean[a] * meanTime; for (let j = 0; j < m; j++) G[a * m + j] += level * mean[a] * mean[j]; }
      for (let sweep = 0; sweep < 400; sweep++) for (let a = 0; a < m; a++) {
        const pull = s2 / (0.7 * prior[a] + 1e-7) ** 2;
        let sum = h[a] + pull * prior[a];
        for (let j = 0; j < m; j++) if (j !== a) sum -= G[a * m + j] * cost[j];
        cost[a] = Math.max(0.03 * prior[a], sum / (G[a * m + a] + pull));
      }
    }
    const factor = new Float64Array(n).fill(1);
    top.forEach((g, i) => { if (start[g] > 0) factor[g] = cost[i] / start[g]; });
    x.blocks.forEach((b) => { b.each *= factor[b.group]; });
    addUp(x);
    x.fitted = `Then the costs of the ${m} biggest functions were fitted to ${used} comparisons of a picture with one a third of a second earlier; two thirds of these differences are explained to within ${(noise * 1000).toFixed(0)} us.\n`;
  }

  function zoneName(x, z) {
    if (ZONES[z]) return ZONES[z];
    if (COUNTERS[z]) return COUNTERS[z];
    const own = x.zones.get(z);
    if (z >= Z.GL) return `graphics, engine side: ${own || `call ${z - Z.GL}`}`;
    if (z >= Z.JS) return own || `page job ${z - Z.JS}`;
    if (z >= Z.X11) return `window system call ${z - Z.X11}`;
    if (z >= Z.SYSCALL) return `system call: ${SYSCALLS[z - Z.SYSCALL] || z - Z.SYSCALL}`;
    return `emulated code: ${own || `thread ${z - Z.THREAD}`}`;
  }
  const isWait = (z) => z < 3;
  const bigPart = (x, z) => {
    if (z < 3) return ZONES[z];
    if (z === 3) return 'not explained';
    if (z === 4) return ZONES[4];
    if (z < Z.THREAD) return z >= 10 && z <= 13 ? 'new code: decoding, translating, compiling, loading' : 'engine: main loop, threads, timers, keys, windows';
    if (z < Z.COUNTER) return 'emulated code (the game, the wrapper, Wine)';
    if (z < Z.X11) return 'system calls (files, waiting, sound, memory)';
    if (z < Z.JS) return 'window system calls';
    if (z >= Z.GL) return 'graphics: engine side of the calls';
    return /^WebGL/.test(x.zones.get(z) || '') ? 'graphics: WebGL functions of the browser' : 'page jobs';
  };
  const f3 = (v) => v.toFixed(3), pad = (s, n) => String(s).padStart(n), line = (...c) => c.join('') + '\n';

  // Everything the text files need from the pictures, collected in one pass.
  function survey(x, bytes) {
    const frames = [];
    for (const r of records(bytes)) if (r.type === 1) {
      let wait = 0;
      for (let i = 0; i < r.zones.length; i += 3) if (isWait(r.zones[i])) wait += r.zones[i + 1];
      frames.push({ no: r.no, start: r.start, ms: r.ms, work: r.ms - wait, detail: r.zones.length > 0 });
    }
    const usable = frames.filter((f) => f.no > 0 && f.detail);
    const steady = usable.filter((f) => f.ms < 100);
    const sorted = steady.map((f) => f.work).sort((a, b) => a - b), at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;
    const half = at(0.5), top = at(0.9);
    const classes = [
      ['all', (f) => f.no > 0 && f.ms < 100], ['lighter half', (f) => f.no > 0 && f.ms < 100 && f.work <= half],
      ['heavy 10%', (f) => f.no > 0 && f.ms < 100 && f.work > top], ['work>16.7', (f) => f.no > 0 && f.ms < 100 && f.work > 1000 / 60],
      ['>=100 ms', (f) => f.no > 0 && f.ms >= 100],
    ].map(([name, test]) => ({ name, test, n: 0, ms: 0, work: 0, time: new Float64Array(Z.MAX), count: new Float64Array(Z.MAX), runs: new Float64Array(x.groups.length) }));
    for (const r of records(bytes)) if (r.type === 1 && r.zones.length) {
      const f = frames[r.no] && frames[r.no].no === r.no ? frames[r.no] : frames.find((g) => g.no === r.no);
      for (const c of classes) if (c.test(f)) {
        c.n++; c.ms += r.ms; c.work += f.work;
        for (let i = 0; i < r.zones.length; i += 3) { c.time[r.zones[i]] += r.zones[i + 1]; c.count[r.zones[i]] += r.zones[i + 2]; }
        for (let i = 0; i < r.groups.length; i += 2) c.runs[r.groups[i]] += r.groups[i + 1];
      }
    }
    fitPictures(x, bytes);
    // A last common factor makes the average picture right.
    const c = classes[0];
    let real = 0, said = 0;
    for (let z = Z.THREAD; z < Z.COUNTER; z++) real += c.time[z];
    x.groups.forEach((g, i) => { said += c.runs[i] * g.each; });
    if (said > 0 && real > 0) { x.factor = real / said; x.blocks.forEach((b) => { b.each *= x.factor; }); addUp(x); }
    return { frames, classes, half, top };
  }

  function* summaryText(x, bytes, about, view) {
    const { frames, classes } = view;
    const cols = (get) => classes.map((c) => pad(c.n ? get(c) : '-', 13)).join('');
    const head = `${' '.repeat(13 - 8)}  average per picture, in milliseconds\n${classes.map((c) => pad(c.name, 13)).join('')}   part\n`;
    yield line('AnyTouhou tracker'), yield about;
    const seconds = x.info.lengthMs / 1000, all = classes[0];
    yield `Recorded ${frames.length} pictures in ${seconds.toFixed(1)} s, ${(x.info.bytes / 1048576).toFixed(1)} MB of record${x.info.full ? ' (THE RECORD WAS FULL: the end has only picture lengths)' : ''}; engine memory at the end ${x.info.heapMb} MB.\n`;
    if (!all.n) {
      const list = frames.filter((f) => f.no > 0).map((f) => f.ms).sort((a, b) => a - b);
      if (list.length) {
        const total = list.reduce((a, b) => a + b, 0), q = (v) => list[Math.floor(v * (list.length - 1))].toFixed(1);
        yield `Only picture lengths were recorded. ${(list.length * 1000 / total).toFixed(2)} pictures per second; length in ms: half are under ${q(0.5)}, 90% under ${q(0.9)}, 99% under ${q(0.99)}, longest ${q(1)}.\n`;
      }
      return;
    }
    yield 'How to read it: every moment belongs to exactly one part, so the parts of a picture add up to its whole length. "Work" is the length without the three waiting parts. '
      + 'The clock moves in steps (0.005 ms in Chrome, about 0.02 ms on an iPad), so a tiny part of one single picture is rough, while averages over many pictures are right.\n';
    yield `The tracker's own steps on this device: one clock reading ${(x.cost.clock * 1000).toFixed(3)} us, one change of part ${(x.cost.switch * 1000).toFixed(3)} us in the engine and ${(x.cost.js * 1000).toFixed(3)} us on the page, one piece of code counted ${(x.cost.block * 1e6).toFixed(1)} ns. These are taken out of the other parts and shown as "the tracker itself". Measuring also slows the measured code a little, which no reading can show: in the lab pictures got 1.2 ms longer in Chrome (7.9 to 9.1) and 2.0 ms in Safari's engine (8.5 to 10.5), while that line said 0.8 and 0.7. Play the same stage with ?track=times to see the difference on this device.\n\n`;
    yield line('PICTURES'), yield `${classes.map((c) => pad(c.name, 13)).join('')}\n${cols((c) => c.n)}   pictures\n${cols((c) => f3(c.ms / c.n))}   length\n${cols((c) => f3(c.work / c.n))}   work\n`;
    const steps = [0, 6, 8, 10, 12, 14, 16.7, 18, 20, 25, 33, 50, 100, 250, 1e9];
    yield '\nWork per picture     pictures\n';
    for (let i = 0; i + 1 < steps.length; i++) {
      const n = frames.filter((f) => f.no > 0 && f.detail && f.work >= steps[i] && f.work < steps[i + 1]).length;
      yield `${pad(steps[i], 6)} to ${steps[i + 1] > 1e8 ? '  more' : pad(steps[i + 1], 6)} ms  ${pad(n, 7)}\n`;
    }
    // 1. the big parts
    const parts = new Map();
    for (let z = 0; z < Z.MAX; z++) if (classes.some((c) => c.time[z])) {
      const name = bigPart(x, z), t = parts.get(name) || classes.map(() => 0);
      classes.forEach((c, i) => { t[i] += c.time[z]; }); parts.set(name, t);
    }
    yield '\n1. BIG PARTS\n' + head;
    for (const [name, t] of [...parts].sort((a, b) => b[1][0] - a[1][0])) yield `${classes.map((c, i) => pad(c.n ? f3(t[i] / c.n) : '-', 13)).join('')}   ${name}\n`;
    yield `${classes.map((c, i) => pad(c.n ? f3([...parts.values()].reduce((s, t) => s + t[i], 0) / c.n) : '-', 13)).join('')}   = sum\n`;
    // 2. emulated code by module: runs times the measured cost of one run
    const threads = classes.map((c) => { let s = 0; for (let z = Z.THREAD; z < Z.COUNTER; z++) s += c.time[z]; return s; });
    const byModule = new Map();
    x.groups.forEach((g, i) => {
      const key = x.modules[g.module].name, t = byModule.get(key) || { ms: classes.map(() => 0), runs: classes.map(() => 0) };
      classes.forEach((c, k) => { t.ms[k] += c.runs[i] * g.each; t.runs[k] += c.runs[i]; }); byModule.set(key, t);
    });
    yield '\n2. EMULATED CODE BY FILE (times are estimates: how often each piece ran, times what one run costs, with the way to the next piece)\n' + (x.check || 'Too few recorded stretches to correct the single timings, so differences between functions are rough.\n') + (x.fitted || '') + `All costs were then multiplied by ${(x.factor || 1).toFixed(3)}, which makes the average picture come out right.\nHow far to trust one function: in a test with hidden problems of known size, 25 of 41 functions came out within 20% of the truth and 35 within 35%; the worst were at 0.4 and 1.8 times. The parts in 1 and 3 are measured, not estimated: 124 of 128 were within 5%, all within 9%.\n` + head.replace('part\n', 'file (pieces of code run per picture: all / heavy 10%)\n');
    const found = classes.map(() => 0), row = (get, name) => `${classes.map((c, i) => pad(c.n ? f3(get(c, i) / c.n) : '-', 13)).join('')}   ${name}\n`;
    for (const [name, t] of [...byModule].sort((a, b) => b[1].ms[0] - a[1].ms[0])) {
      t.ms.forEach((v, i) => { found[i] += v; });
      if (!classes.some((c, i) => c.n && t.ms[i] / c.n >= 0.0005)) continue;
      yield `${classes.map((c, i) => pad(c.n ? f3(t.ms[i] / c.n) : '-', 13)).join('')}   ${name} (${(t.runs[0] / all.n).toFixed(0)} / ${classes[2].n ? (t.runs[2] / classes[2].n).toFixed(0) : '-'})\n`;
    }
    yield row((c, i) => found[i], '= sum of these estimates');
    yield row((c, i) => threads[i], 'emulated code as really measured (part 1); the difference is the error of the estimates');
    // 3. every part
    yield '\n3. EVERY PART\n' + head.replace('part\n', 'times per picture  part\n');
    const list = [];
    for (let z = 0; z < Z.MAX; z++) if ((z < Z.COUNTER || z >= Z.SYSCALL) && classes.some((c) => c.time[z] || c.count[z])) list.push(z);
    list.sort((a, b) => classes.reduce((s, c) => s + c.time[b], 0) - classes.reduce((s, c) => s + c.time[a], 0));
    for (const z of list) yield `${cols((c) => f3(c.time[z] / c.n))}${pad((all.count[z] / all.n).toFixed(2), 12)}  ${zoneName(x, z)}\n`;
    yield '\n4. COUNTS PER PICTURE\n' + classes.map((c) => pad(c.name, 13)).join('') + '\n';
    for (const z of Object.keys(COUNTERS).map(Number)) if (z < 120 && classes.some((c) => c.count[z])) yield `${cols((c) => (c.count[z] / c.n).toFixed(1))}   ${COUNTERS[z]}\n`;
    yield `${cols((c) => f3(c.count[116] / c.n * x.cost.clock))}   ms per picture that the scheduler's own clock readings cost (inside the emulated code's time)\n`;
    // the device's own speed: the same small piece of work, about four times a second
    const speed = new Map();
    for (const r of records(bytes)) if (r.type === 1 && r.no > 0) for (let i = 0; i < r.zones.length; i += 3) if (r.zones[i] === 120 || r.zones[i] === 121) {
      const slot = Math.floor(r.start / 10000), s = speed.get(slot) || [[], []];
      s[r.zones[i] - 120].push(r.zones[i + 2]); speed.set(slot, s);
    }
    if (speed.size) {
      const mid = (a) => [...a].sort((p, q) => p - q)[a.length >> 1] || 0, fastest = Math.min(...[...speed.values()].map((s) => mid(s[0])));
      yield `\nSPEED OF THE DEVICE ITSELF, every 10 seconds: time for the same fixed piece of work, 100% = fastest (${(fastest / 1000).toFixed(0)} us). Higher later on = the device got slower (hot, or busy with something else).\n`;
      yield `${[...speed].map(([k, s]) => `${k * 10} s ${(mid(s[0]) / fastest * 100).toFixed(0)}%`).join('; ')}\n`;
      yield `One change of part then cost, in ns: ${[...speed].map(([, s]) => (mid(s[1]) / 1000).toFixed(0)).join(' ')}\n`;
    }
    // 5. functions
    const order = x.groups.map((g, i) => i).sort((a, b) => all.runs[b] * x.groups[b].each - all.runs[a] * x.groups[a].each).slice(0, 300);
    yield '\n5. THE 300 MOST EXPENSIVE FUNCTIONS (estimates as in 2; all of them are in functions.txt)\n' + head.replace('part\n', 'runs per picture  timed  function\n');
    for (const i of order) yield `${cols((c) => f3(c.runs[i] * x.groups[i].each / c.n))}${pad((all.runs[i] / all.n).toFixed(1), 11)}${pad(x.groups[i].n, 8)}  ${x.groups[i].name}\n`;
    // 6. what the slow pictures had more of
    const mean = new Float64Array(Z.MAX);
    for (let z = 0; z < Z.MAX; z++) mean[z] = classes[1].n ? classes[1].time[z] / classes[1].n : 0;
    const slow = new Set(frames.filter((f) => f.no > 0 && f.detail).sort((a, b) => b.work - a.work).slice(0, 200).map((f) => f.no));
    yield '\n6. THE 200 PICTURES WITH THE MOST WORK, and what they had more of than an average picture of the lighter half\n';
    for (const r of records(bytes)) if (r.type === 1 && slow.has(r.no)) {
      const more = [];
      for (let i = 0; i < r.zones.length; i += 3) if (!isWait(r.zones[i])) more.push([r.zones[i + 1] - mean[r.zones[i]], r.zones[i]]);
      more.sort((a, b) => b[0] - a[0]);
      const f = frames.find((g) => g.no === r.no);
      yield `${pad((r.start / 1000).toFixed(3), 9)} s  picture ${pad(r.no, 6)}  length ${pad(r.ms.toFixed(1), 7)}  work ${pad(f.work.toFixed(1), 7)}  ${more.slice(0, 6).filter((m) => m[0] > 0.05).map((m) => `+${m[0].toFixed(2)} ${zoneName(x, m[1])}`).join('; ')}\n`;
    }
  }

  function* picturesText(x, bytes) {
    yield 'One line per picture: number, start (s), length (ms), then every part as time in microseconds x how often; # = counts; functions with their number of runs (f = number in functions.txt).\nParts:\n';
    const used = new Set();
    for (const r of records(bytes)) if (r.type === 1) for (let i = 0; i < r.zones.length; i += 3) used.add(r.zones[i]);
    for (const z of [...used].sort((a, b) => a - b)) yield `  ${z} = ${zoneName(x, z)}\n`;
    for (const r of records(bytes)) {
      if (r.type === 3) { yield `          ${(r.at / 1000).toFixed(3)} s  LOG  ${r.text}\n`; continue; }
      if (r.type !== 1) continue;
      let s = `${r.no} ${(r.start / 1000).toFixed(4)} ${r.ms.toFixed(3)} |`;
      for (let i = 0; i < r.zones.length; i += 3) { const z = r.zones[i]; s += z >= Z.COUNTER && z < Z.SYSCALL ? ` #${z}:${r.zones[i + 2]}` : ` ${z}:${(r.zones[i + 1] * 1000).toFixed(1)}x${r.zones[i + 2]}`; }
      s += ' |';
      for (let i = 0; i < r.groups.length; i += 2) s += ` f${r.groups[i]}:${r.groups[i + 1]}`;
      yield s + '\n';
    }
  }

  function* secondsText(x, bytes, view) {
    yield 'One block per second: pictures, work, the biggest parts, then the 40 pieces of code that cost most (estimate) with their runs. LOG lines are the page log.\n';
    let time = new Map(), n = 0, work = 0, worst = 0, k = 0;
    for (const r of records(bytes)) {
      if (r.type === 1) {
        n++; worst = Math.max(worst, r.ms); work += view.frames[k++].work;
        for (let i = 0; i < r.zones.length; i += 3) time.set(r.zones[i], (time.get(r.zones[i]) || 0) + r.zones[i + 1]);
      } else if (r.type === 3) yield `  ${(r.at / 1000).toFixed(3)} s  LOG  ${r.text}\n`;
      else {
        yield `\nup to ${(r.at / 1000).toFixed(1)} s: ${n} pictures, work ${n ? (work / n).toFixed(2) : '-'} ms on average, longest picture ${worst.toFixed(1)} ms\n`;
        yield `  parts (ms in this second): ${[...time].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([z, t]) => `${t.toFixed(1)} ${zoneName(x, z)}`).join('; ')}\n`;
        const top = [];
        for (let i = 0; i < r.blocks.length; i += 2) top.push([r.blocks[i + 1] * x.blocks[r.blocks[i]].each, r.blocks[i], r.blocks[i + 1]]);
        top.sort((a, b) => b[0] - a[0]);
        yield `  code: ${top.length} different pieces ran; ${top.slice(0, 40).map(([ms, b, runs]) => `${ms.toFixed(1)} ms ${x.modules[x.instances[x.blocks[b].instance].module].name}+0x${x.blocks[b].rva.toString(16)} x${runs}`).join('; ')}\n`;
        time = new Map(); n = 0; work = 0; worst = 0;
      }
    }
  }

  function* functionsText(x) {
    yield 'f number, estimated ms in the whole run, runs, microseconds per run, times it was timed, process, function; then its pieces: address, instructions, runs, microseconds per run (n = timed), * = not translated\n';
    const pieces = x.groups.map(() => []);
    x.blocks.forEach((b) => pieces[b.group].push(b));
    for (const i of x.groups.map((g, k) => k).sort((a, b) => x.groups[b].ms - x.groups[a].ms)) {
      const g = x.groups[i];
      yield `f${i} ${g.ms.toFixed(2)} ${g.runs} ${(g.each * 1000).toFixed(3)} n${g.n} ${x.processes.get(g.pid) || g.pid} ${g.name}\n`;
      let s = '   ';
      for (const b of pieces[i].sort((a, c) => a.rva - c.rva)) s += ` ${b.rva.toString(16)}/${b.ops}/${b.runs}/${(b.each * 1000).toFixed(3)}n${b.n}${b.interpreted ? '*' : ''}`;
      yield s + '\n';
    }
  }

  function* momentsText(x, moments) {
    yield 'The full order of what happened inside single pictures. Time is microseconds since the picture began; between two lines: which functions ran and how many pieces of them. The exact order piece by piece is in the raw file.\n';
    const why = { 1: 'taken every few seconds, whatever its speed', 2: 'one of the 20 longest under 250 ms', 4: 'one of the 8 longest with much new code to translate', 3: 'one of the 8 longest freezes' };
    for (const m of moments) {
      yield `\n===== picture ${m.frame}, ${m.ms.toFixed(2)} ms, ${why[m.reason]}${m.lost ? `, its first ${m.lost} entries did not fit` : ''} =====\n`;
      let run = [], pieces = 0, zone = -1;
      const w = m.words;
      let text = '';
      const flushRun = () => {
        if (!pieces) return;
        const shown = run.length > 24 ? [...run.slice(0, 16), [`... ${run.length - 24} more changes ...`, 0], ...run.slice(-8)] : run;
        text += `             ${pieces} pieces: ${shown.map(([g, n]) => (n ? `${typeof g === 'number' ? x.groups[g].name : g} x${n}` : g)).join(' > ')}\n`;
        run = []; pieces = 0;
      };
      for (let i = 0; i < w.length; i++) {
        const v = w[i];
        if (v === 0xF000) {
          const z = w[i + 1], t = (w[i + 2] + w[i + 3] * 65536) / 10; i += 3;
          if (z === zone) continue; // a timing inside the same part
          flushRun(); zone = z;
          text += `${pad(t.toFixed(1), 11)}  ${zoneName(x, z)}\n`;
        } else {
          let id = v;
          if (v >= 0xE000) id = ((v & 0xFFF) << 16) | w[++i];
          const b = x.blocks[id];
          if (!b) { if (m.lost && !pieces) continue; id = -1; }
          pieces++;
          const g = b ? b.group : 'unknown';
          if (run.length && run[run.length - 1][0] === g) run[run.length - 1][1]++; else run.push([g, 1]);
        }
        if (text.length > 60000) { yield text; text = ''; }
      }
      flushRun();
      yield text;
    }
  }

  const reader = { records, readNames, calibrate, survey, summaryText, picturesText, secondsText, functionsText, momentsText, zoneName, Z };

  // The raw file: "ATRK1", then sections of (name length, name, byte length, bytes); all little-endian 32-bit.
  function readRaw(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Map();
    let p = 8;
    while (p < bytes.length) {
      const n = v.getUint32(p, true), name = new TextDecoder().decode(bytes.subarray(p + 4, p + 4 + n)), len = v.getUint32(p + 4 + n, true);
      p += 8 + n; out.set(name, bytes.subarray(p, p + len)); p += len;
    }
    const names = readNames(new TextDecoder().decode(out.get('names')));
    const moments = [...out].filter(([k]) => k.startsWith('moment ')).map(([k, b]) => { const w = k.split(' ').map(Number); return { frame: w[1], reason: w[2], lost: w[3], ms: w[4], words: new Uint16Array(b.slice().buffer) }; });
    return { names, record: out.get('record'), moments };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { ...reader, readRaw }; return; }

  // ======== measuring on the page ========
  const params = new URLSearchParams(location.search), wanted = params.get('track');
  if (wanted !== '1' && wanted !== 'times') return;
  const engine = () => (typeof Module !== 'undefined' && Module) || null;
  let enter = null, leave = null, stopped = false, wallStart = '', heldFile = null, clockStep = 0;
  const names = new Map(); // zone number -> name
  const byName = new Map();
  const pending = [];
  function zoneFor(name) {
    let z = byName.get(name);
    if (!z) { z = { id: -1, name }; byName.set(name, z); if (enter) give(z); else pending.push(z); }
    return z;
  }
  function give(z) { z.id = engine()._at_new_zone(); names.set(z.id, z.name); }
  function run(z, f, self, args) {
    if (!enter || z.id < 0) return f.apply(self, args);
    const before = enter(z.id);
    try { return f.apply(self, args); } finally { leave(before); }
  }
  const wrapped = new WeakMap(); // callback -> its measuring version
  function where() { // the first place in the call stack outside this file
    for (const s of (new Error().stack || '').split('\n').slice(2)) {
      const m = /([\w.-]+\.js|[\w.-]*\/)(?:\?[^:]*)?:(\d+):(\d+)/.exec(s);
      if (m && m[1] !== 'anytouhou-tracker.js') return `${m[1]}:${m[2]}${m[2] === '1' ? `:${m[3]}` : ''}`;
    }
    return 'unknown place';
  }
  function wrap(f, kind) {
    if (typeof f !== 'function') return f;
    let w = wrapped.get(f);
    if (!w) {
      const place = where(), z = zoneFor(`page: ${kind} (${f.name ? `${f.name}, ` : ''}${place})`), ofEngine = place.startsWith('boxedwine-jit');
      const tail = ofEngine ? null : zoneFor(`page: after an await or promise in ${kind} (${f.name ? `${f.name}, ` : ''}${place})`);
      w = function () {
        if (stopped && ofEngine && /timer|message/.test(kind)) return undefined;
        if (!enter || !tail || z.id < 0) return run(z, f, this, arguments);
        const before = enter(z.id);
        try { return f.apply(this, arguments); } finally {
          leave(before);
          // The code behind an await runs right after the callback has returned, before the browser does anything else.
          if (before >= 0 && before < 4) { const back = enter(tail.id); let steps = 8; const step = () => { if (--steps) queueMicrotask(step); else if (leave) leave(back); }; queueMicrotask(step); }
        }
      };
      wrapped.set(f, w); wrapped.set(w, w);
    }
    return w;
  }
  if (wanted === '1') wrapPage(); // with track=times nothing on the page is touched
  function wrapPage() {
  for (const name of ['setTimeout', 'setInterval']) {
    const original = root[name];
    root[name] = function (f, ms, ...rest) { return original.call(root, wrap(f, name === 'setTimeout' ? 'timer' : `timer every ${ms} ms`), ms, ...rest); };
  }
  const raf = root.requestAnimationFrame;
  root.requestAnimationFrame = (f) => raf.call(root, wrap(f, 'before drawing'));
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, f, options) { return add.call(this, type, wrap(f, `event ${type}`), options); };
  EventTarget.prototype.removeEventListener = function (type, f, options) { return remove.call(this, type, (typeof f === 'function' && wrapped.get(f)) || f, options); };
  for (const [Type, list] of [['IDBRequest', ['onsuccess', 'onerror']], ['IDBOpenDBRequest', ['onupgradeneeded']], ['IDBTransaction', ['oncomplete', 'onerror', 'onabort']], ['MessagePort', ['onmessage']], ['BroadcastChannel', ['onmessage']], ['Worker', ['onmessage']]]) {
    for (const name of list) {
      const p = root[Type]?.prototype, d = p && Object.getOwnPropertyDescriptor(p, name);
      if (!d?.set) continue;
      const originals = new WeakMap();
      Object.defineProperty(p, name, { ...d, get() { return originals.get(this) || d.get.call(this); }, set(f) { if (typeof f === 'function') originals.set(this, f); else originals.delete(this); d.set.call(this, wrap(f, `${Type} ${name}`)); } });
    }
  }
  {
    for (const Context of [root.WebGLRenderingContext, root.WebGL2RenderingContext]) {
      if (!Context) continue;
      for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(Context.prototype))) {
        if (typeof d.value !== 'function' || name === 'constructor') continue;
        const f = d.value, z = zoneFor(`WebGL ${name}`);
        // Fixed argument lists are faster than apply; WebGL's longest call has 11.
        Context.prototype[name] = function () { return run(z, f, this, arguments); };
      }
    }
  }
  }
  // Sound: the audio thread counts how often it ran out of samples; that count is shared memory, so it can be read here.
  const sound = [];
  if (root.AudioWorkletNode) {
    const Node = root.AudioWorkletNode;
    root.AudioWorkletNode = class extends Node {
      constructor(context, name, options) { super(context, name, options); const c = options?.processorOptions?.control; if (c) sound.push({ c: new Int32Array(c), gaps: 0 }); }
    };
  }

  function start() {
    const M = engine();
    if (!M || !M._at_start) { console.log('[track] this engine build has no tracker'); return; }
    const mb = Math.min(512, Math.max(4, parseInt(params.get('trackmb'), 10) || 64)), every = Math.max(2, parseInt(params.get('trackevery'), 10) || 512);
    if (!M._at_start(wanted === '1' ? 2 : 1, mb, every, (parseFloat(params.get('trackorder')) || 5) * 1000)) { console.log('[track] not enough memory for the record'); return; }
    wallStart = new Date().toString();
    clockStep = 1;
    for (let i = 0, last = performance.now(); i < 200; i++) { let t; while ((t = performance.now()) === last); clockStep = Math.min(clockStep, t - last); last = t; }
    if (wanted === '1') {
      enter = M._at_enter; leave = M._at_leave;
      for (const z of pending.splice(0)) give(z);
      const z = { id: Z.TRACKER }, nothing = () => 0, n = 20000, t0 = performance.now();
      for (let i = 0; i < n; i++) run(z, nothing, null, []);
      M._at_js_cost((performance.now() - t0) / n / 2);
    }
    if (wanted === '1') setInterval(function trackerSoundCheck() {
      for (const s of sound) { const gaps = Atomics.load(s.c, 4); if (gaps !== s.gaps) { mark(`[sound] the audio thread ran dry ${gaps - s.gaps} times (${Atomics.load(s.c, 3)} samples so far)`); s.gaps = gaps; } }
    }, 250);
    if (params.get('tracktest') === '1') plant();
    console.log(`[track] ${wanted === '1' ? 'measuring everything' : 'measuring only the length of every picture'}; room for ${mb} MB`);
  }
  function mark(text) {
    const M = engine();
    if (!enter || stopped || !M?.ccall) return;
    M.ccall('at_mark', null, ['string'], [text.slice(0, 1500)]);
  }

  // Known delays, to test the tracker against: it must find each one with the right length in the right part.
  function plant() {
    const busy = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };
    setInterval(function plantedPageJob() { busy(3); }, 100); // 30 ms per second in a page timer
    const P = root.WebGL2RenderingContext.prototype, original = P.flush;
    let n = 0;
    const z = zoneFor('page: planted 2 ms in every flush'); if (z.id < 0) give(z);
    P.flush = function () { run(z, busy, null, [++n % 300 === 0 ? 40 : 2]); return original.call(this); };
  }

  // ---- the file ----
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  async function entry(name, chunks) { // compresses while the text is being made, so the whole text is never in memory
    let crc = 0xffffffff, raw = 0, packed = 0;
    const stream = new CompressionStream('deflate-raw'), writer = stream.writable.getWriter(), parts = [], encoder = new TextEncoder();
    const reading = (async () => { const r = stream.readable.getReader(); for (;;) { const { value, done } = await r.read(); if (done) return; packed += value.length; parts.push(value); } })();
    const send = async (bytes) => { for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8); raw += bytes.length; await writer.ready; await writer.write(bytes); };
    let text = '';
    for (const c of chunks) {
      if (typeof c !== 'string') { await send(c); continue; }
      text += c;
      if (text.length > 262144) { await send(encoder.encode(text)); text = ''; }
    }
    if (text) await send(encoder.encode(text));
    await writer.close(); await reading;
    return { name: encoder.encode(name), crc: (crc ^ 0xffffffff) >>> 0, raw, packed, parts };
  }
  function zip(entries) {
    const body = [], central = [];
    let offset = 0, size = 0;
    for (const e of entries) {
      const h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x04034b50, true); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true);
      for (const [d, at] of [[h, 4], [c, 6]]) {
        d.setUint16(at, 20, true); d.setUint16(at + 2, 0x0800, true); d.setUint16(at + 4, 8, true); d.setUint16(at + 8, 0x21, true);
        d.setUint32(at + 10, e.crc, true); d.setUint32(at + 14, e.packed, true); d.setUint32(at + 18, e.raw, true); d.setUint16(at + 22, e.name.length, true);
      }
      c.setUint32(42, offset, true);
      body.push(h, e.name, ...e.parts); central.push(c, e.name);
      offset += 30 + e.name.length + e.packed; size += 46 + e.name.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
    return new Blob([...body, ...central, end], { type: 'application/zip' });
  }
  async function finish(logText, about, say) {
    const M = engine();
    if (!M?._at_stop || stopped || !wallStart) return null;
    const zoneNames = [...names].map(([id, name]) => `Z ${id} ${name}\n`).join('');
    M._at_stop(); stopped = true; enter = null;
    // Copies: the engine's memory may move when it grows, and it is not needed as a whole again.
    const heap = () => new Uint8Array((M.HEAPU32 || M.HEAPU8).buffer);
    const take = (p, n) => heap().slice(p, p + n);
    const bytesOfNames = take(M._at_get(0) >>> 0, M._at_get(1) >>> 0), record = take(M._at_get(2) >>> 0, M._at_get(3) >>> 0);
    const text = new TextDecoder().decode(bytesOfNames) + zoneNames + `K ${clockStep}\n`, moments = [];
    for (let i = 0; i < M._at_get(4); i++) {
      const g = (k) => M._at_capture(i, k), words = g(2);
      moments.push({ frame: g(0), reason: g(1), lost: g(3), ms: g(4), words: new Uint16Array(take(g(5) >>> 0, words * 2).buffer) });
    }
    moments.sort((a, b) => a.frame - b.frame);
    const breathe = async (what) => { say(what); await new Promise((r) => setTimeout(r, 30)); };
    await breathe('Working out the tracker\'s results (1 of 3)…');
    const x = readNames(text);
    await breathe('Working out the tracker\'s results (2 of 3)…');
    calibrate(x, moments);
    await breathe('Working out the tracker\'s results (3 of 3)…');
    const view = survey(x, record), intro = `${about}\nStarted ${wallStart}\n`, short = [...summaryText(x, record, intro, view)].join('');
    const files = [], step = async (name, chunks) => { say(`Making the tracker file: ${name}…`); await new Promise((r) => setTimeout(r, 20)); files.push(await entry(name, chunks)); };
    await step('summary.txt', [short]);
    await step('log.txt', [logText]);
    if (view.classes[0].n) {
      await step('seconds.txt', secondsText(x, record, view));
      await step('functions.txt', functionsText(x));
      await step('moments.txt', momentsText(x, moments));
    }
    await step('pictures.txt', picturesText(x, record));
    const encoder = new TextEncoder(), section = function* (name, bytes) { const n = encoder.encode(name), h = new Uint8Array(8 + n.length), v = new DataView(h.buffer); v.setUint32(0, n.length, true); h.set(n, 4); v.setUint32(4 + n.length, bytes.length, true); yield h; yield bytes; };
    await step('raw.bin', (function* () {
      yield encoder.encode('ATRK1\0\0\0');
      yield* section('names', encoder.encode(text));
      yield* section('record', record);
      for (const m of moments) yield* section(`moment ${m.frame} ${m.reason} ${m.lost} ${m.ms}`, new Uint8Array(m.words.buffer));
    })());
    // Always one file: on 2026-12-28 an iPad showed no save prompt for the first of two, and it was lost. Over 25 MB the long
    // list of pictures is left out; raw.bin holds the same numbers.
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-'), size = files.reduce((n, f) => n + f.packed, 0);
    if (size > 25 * 1048576) files.splice(files.findIndex((f) => new TextDecoder().decode(f.name) === 'pictures.txt'), 1);
    heldFile = { blob: zip(files), name: `anytouhou-tracker-${stamp}.zip`, summary: short };
    return heldFile;
  }
  root.AnyTouhouTracker = { mode: wanted, start, mark, finish, get running() { return !!wallStart && !stopped; } };
})(typeof window !== 'undefined' ? window : globalThis);
