// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Runs every block of a flat JIT cache in its recorded and its rewritten form from the same random state and compares
// all memory accesses, helper calls, the CPU state at each of them, and the final state.
// Usage: node test_compact_jit_cache.mjs <old folder> <new folder> [rounds] [every Nth block]
import fs from 'node:fs';
const [oldDir, newDir, rounds = '4', step = '1'] = process.argv.slice(2);
const memory = new WebAssembly.Memory({ initial: 8192, maximum: 49152 });
const u8 = new Uint8Array(memory.buffer), u32 = new Uint32Array(memory.buffer);
const CPU = 0x10000, SIZE = 2304, RELOC = 0x20000, AREA = 0x100000, AREA_SIZE = 0x80000, HOST = 0x200000, HOST_PAGES = 16, READ = 0x1000000, WRITE = 0x2000000;
let seed = 1; const rnd = () => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x297a2d39 | 0; let x = seed; x ^= x >>> 12; x = Math.imul(x, 0x5bd1e995); return (x ^ (x >>> 15)) >>> 0; };
const pointer = () => AREA + (rnd() % (AREA_SIZE - 0x9000) & ~3);
for (let i = 0; i < 1 << 20; i++) { const r = rnd(); u32[(READ >> 2) + i] = r & 1 ? HOST + ((r >>> 8) % HOST_PAGES) * 4096 : 0; u32[(WRITE >> 2) + i] = r & 2 ? HOST + ((r >>> 16) % HOST_PAGES) * 4096 : 0; }
for (let i = 0; i < AREA_SIZE >> 2; i++) u32[(AREA >> 2) + i] = rnd() % 5 ? pointer() : 0;
let log, calls, rngAt;
const field = (o) => u32[(CPU + o) >> 2]; const put = (o, v) => { u32[(CPU + o) >> 2] = v; };
const hash = (from, bytes, skip) => { let h = 0x811c9dc5; for (let i = from >> 2, e = (from + bytes) >> 2; i < e; i++) { if (skip && (i === (CPU + 120) >> 2 || i === (CPU + 124) >> 2)) continue; h = Math.imul(h ^ u32[i], 0x01000193); h ^= h >>> 13; } return h >>> 0; };
const snap = (...x) => log.push(`${x.map((v) => typeof v === 'number' ? (v >>> 0).toString(16) : v).join(' ')} cpu=${hash(CPU, SIZE, true).toString(16)}`);
const value = () => { rngAt = Math.imul(rngAt ^ ++calls, 0x9e3779b1) >>> 0; return (rngAt ^ (rngAt >>> 16)) >>> 0; };
const readOf = (w) => (a) => { snap(`r${w}`, a); return w === 4 ? value() : value() & (w === 1 ? 255 : 65535); };
const writeOf = (w) => (a, v) => { snap(`w${w}`, a, w === 4 ? v : v & (w === 1 ? 255 : 65535)); const k = value() % 6; if (k === 1) put(152, 1); if (k === 2) { put(152, 2); put(112, value()); } };
const fetchNext = () => { snap('next', field(112)); put(784, value()); };
// The helpers that take operands from the two scratch fields. For all others these fields are leftovers of an earlier
// memory access, which the new form no longer writes. (Helper 28: a guest OpenGL call, selector 3,
// takes only the value; FXSAVE and FXRSTOR take only the address.)
const TAKES_FIELDS = new Set([28, 32, 33, 34, 35, 39, 40, 47]);
const helpers = {};
for (let i = 0; i < 75; i++) helpers[`fn_${i}`] = i >= 48 ? (c, x) => { snap(`h${i}`, x); if (value() % 5 === 1) put(152, 1 + value() % 2); } : () => { if (TAKES_FIELDS.has(i)) { const gl = (field(144) & 255) === 3; snap(`h${i}`, i === 28 && gl ? 0 : field(120), i === 28 && !gl ? 0 : field(124)); } else snap(`h${i}`); put(124, value()); if (value() % 5 === 1) put(152, 1 + value() % 2); };
[1, 2, 4].forEach((w, k) => {
  const r = readOf(w), wr = writeOf(w);
  helpers[`fn_${k * 2}`] = () => put(124, r(field(120)));
  helpers[`fn_${36 + k}`] = () => { const v = r(field(120)); snap('preflight', field(120)); put(124, v); };
  helpers[`fn_${29 + k}`] = () => wr(field(120), field(124));
  helpers[`fn_${66 + k}`] = (c, a, eip) => { put(112, eip); return r(a) | 0; };
  helpers[`fn_${69 + k}`] = (c, a, eip) => { put(112, eip); const v = r(a); snap('preflight', a); return v | 0; };
  helpers[`fn_${72 + k}`] = (c, block, a, v, eip, len) => {
    put(112, eip); if (block) put(148, block & 1 ? block & ~1 : u32[block >>> 2]); else { put(148, 0); put(152, 1); }
    wr(a, v); if (!field(152)) return 0; helpers.fn_63(c, eip + len); return 1;
  };
});
helpers.fn_6 = fetchNext;
helpers.fn_63 = (c, next) => { put(148, 0); if (field(152) === 1) put(112, next); put(152, 0); fetchNext(); };
helpers.fn_64 = (c, eip) => { put(148, 0); put(152, 0); put(112, eip); fetchNext(); };
helpers.fn_65 = () => { put(784, 0); fetchNext(); };
['sin', 'cos', 'tan', 'log', 'pow', 'atan2'].forEach((n, k) => { helpers[`fn_${41 + k}`] = Math[n]; });

function run(instance, s) {
  seed = s; log = []; calls = 0; rngAt = s >>> 0;
  for (let o = 0; o < SIZE; o += 4) put(o, rnd() % 7 ? pointer() : rnd() % 3);
  for (let r = 0; r < 9; r++) put(4 * r, rnd() % 3 ? rnd() : rnd() % 64);
  put(160, READ); put(164, WRITE); put(152, rnd() % 8 ? 0 : 1); put(148, 0); put(120, 0); put(124, 0);
  for (let i = 0; i < 256; i++) u32[(RELOC >> 2) + i] = rnd() % 6 ? pointer() : 0;
  for (let i = 0; i < HOST_PAGES * 1024; i++) u32[(HOST >> 2) + i] = rnd();
  const before = seed; let end = 'returned';
  try { instance.exports.execute(CPU, before & 3 ? RELOC : 0); } catch (e) { end = `trap ${e.message}`; }
  log.push(end, `final ${hash(CPU, SIZE, true).toString(16)} ${hash(HOST, HOST_PAGES * 4096).toString(16)}`);
  return log;
}
const names = fs.readdirSync(oldDir).filter((n) => n.endsWith('.wasm')).filter((_, i) => i % Number(step) === 0);
let bad = 0, runs = 0, traps = 0, events = 0; const kinds = {};
for (const name of names) {
  const [a, b] = [oldDir, newDir].map((d) => new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(`${d}/${name}`)), { env: { memory }, helpers }));
  for (let k = 0; k < Number(rounds); k++) {
    const s = Math.imul(runs + 1, 0x6c078965) | 1;
    const x = run(a, s), y = run(b, s); runs++;
    if (x[x.length - 2] !== 'returned') traps++;
    events += x.length; for (const l of x) { const t = l.split(' ')[0]; kinds[t] = (kinds[t] || 0) + 1; }
    if (x.join('\n') !== y.join('\n')) { if (bad++ < 4) { const at = x.findIndex((l, i) => l !== y[i]); console.log(name, 'round', k, 'line', at, '\n  old', x.slice(at - 1, at + 2), '\n  new', y.slice(at - 1, at + 2)); } break; }
  }
}
console.log({ blocks: names.length, runs, different: bad, traps, events, kinds });
process.exitCode = bad ? 1 : 0;
