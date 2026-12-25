// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Rewrites the recorded one-block modules of a flat JIT cache into the form that patch 0002 (compact cold paths) makes
// the engine generate: the same work, but slow memory paths and exits call the shared helpers fn_63..fn_74.
// Usage: node compact_jit_cache.mjs <folder with the unpacked flat cache> <output folder>
import fs from 'node:fs';
import path from 'node:path';

const OLD_HELPERS = 63, NEW_HELPERS = 75;
const H = { BAIL: 63, BRANCH: 64, UNLINKED: 65, READ: 66, RW: 69, WRITE: 72 };
const O = { active: 148, addr: 120, bail: 152, eip: 112, next: 784, value: 124 }; // offsets in CPU, the same in both engines
const READS = { 0: 0, 2: 1, 4: 2 }, RWS = { 36: 0, 37: 1, 38: 2 }, WRITES = { 29: 0, 30: 1, 31: 2 };

const uleb = (n) => { const o = []; do { let c = n & 127; n = Math.floor(n / 128); if (n) c |= 128; o.push(c); } while (n); return o; };
const sleb = (n) => { const o = []; n |= 0; for (;;) { const c = n & 127; n >>= 7; if ((n === 0 && !(c & 64)) || (n === -1 && (c & 64))) { o.push(c); return o; } o.push(c | 128); } };

export function parse(b) {
  let p = 8;
  const u = () => { let r = 0, s = 1, c; do { c = b[p++]; r += (c & 127) * s; s *= 128; } while (c & 128); return r; };
  const s = () => { let r = 0, k = 0, c; do { c = b[p++]; r |= (c & 127) << k; k += 7; } while (c & 128); if (k < 32 && (c & 64)) r |= -1 << k; return r; };
  const m = { sections: [], code: null, locals: null };
  while (p < b.length) {
    const id = b[p++], size = u(), end = p + size;
    if (id === 10) {
      if (u() !== 1) throw new Error('one function expected');
      const bodyEnd = u() + p; const groups = u(); m.locals = [];
      for (let i = 0; i < groups; i++) m.locals.push([u(), b[p++]]);
      const ins = [];
      while (p < bodyEnd) {
        const at = p, op = b[p++]; let a, c;
        if (op === 0x02 || op === 0x03 || op === 0x04) p++; // block types are all empty or one value type
        else if (op === 0x41) a = s();
        else if (op === 0x42) { do { c = b[p++]; } while (c & 128); }
        else if (op === 0x43) p += 4; else if (op === 0x44) p += 8;
        else if (op === 0x0c || op === 0x0d || op === 0x10 || (op >= 0x20 && op <= 0x24)) a = u();
        else if (op >= 0x28 && op <= 0x3e) { c = u(); a = u(); }
        else if (op === 0x11) throw new Error('call_indirect');
        else if (op === 0x0e) { const n = u(); for (let i = 0; i <= n; i++) u(); }
        else if (op === 0xfc) { const x = u(); if (x > 7) { u(); if (x !== 11) u(); } }
        else if (op === 0xfd) { const x = u(); if (x <= 11 || x === 92 || x === 93) { u(); u(); } else if (x === 12 || x === 13) p += 16; else if (x >= 21 && x <= 34) p++; else if (x >= 84 && x <= 91) { u(); u(); p++; } }
        else if (op === 0xfe) { const x = u(); if (x === 3) p++; else { u(); u(); } }
        ins.push({ op, a, raw: b.subarray(at, p) });
      }
      m.code = ins;
    } else m.sections.push([id, b.subarray(p, end)]);
    p = end;
  }
  return m;
}
const get = (n) => ({ op: 0x20, a: n, raw: [0x20, ...uleb(n)] });
const konst = (n) => ({ op: 0x41, a: n | 0, raw: [0x41, ...sleb(n)] });
const call = (n) => ({ op: 0x10, a: n, raw: [0x10, ...uleb(n)] });
const store = (off) => ({ op: 0x36, a: off, raw: [0x36, 2, ...uleb(off)] });
const IF = { op: 4, raw: [4, 0x40] }, END = { op: 0x0b, raw: [0x0b] }, RET = { op: 0x0f, raw: [0x0f] };

export function rewrite(ins, count) {
  const is = (i, op, a) => i < ins.length && ins[i].op === op && (a === undefined || ins[i].a === a);
  const closing = (i) => { let d = 0; for (;; i++) { const o = ins[i].op; if (o >= 2 && o <= 4) d++; else if (o === 0x0b && --d === 0) return i; } };
  const eipStore = (i) => is(i, 0x20, 0) && is(i + 1, 0x41) && is(i + 2, 0x36, O.eip);
  const zero = (i, off) => is(i, 0x20, 0) && is(i + 1, 0x41, 0) && is(i + 2, 0x36, off);
  const sets = (from, to, local) => { for (let i = from; i < to; i++) if ((ins[i].op === 0x21 || ins[i].op === 0x22) && ins[i].a === local) return true; return false; };
  const leaves = (from, to) => { for (let i = from; i < to; i++) if ([0x10, 0x0f, 0x0c, 0x0d].includes(ins[i].op)) return true; return false; };
  const fetchReturn = (i) => is(i, 0x20, 0) && is(i + 1, 0x10, 6) && is(i + 2, 0x0f);

  // get0 X store(addr) [get0 Y store(value)] M get0 E store(eip) S get0 ... with X, Y plain locals
  const slowHead = (i, withValue) => {
    if (!(is(i, 0x20, 0) && is(i + 1, 0x20) && is(i + 2, 0x36, O.addr))) return null;
    const h = { x: ins[i + 1].a }; let j = i + 3;
    if (withValue) {
      const y = []; if (!is(j, 0x20, 0)) return null; j++;
      while (!is(j, 0x36, O.value)) { if (y.length > 3 || ![0x20, 0x41, 0x71].includes(ins[j].op)) return null; y.push(ins[j++]); }
      if (!y.length) return null; j++; h.y = y;
    }
    h.m = j; return h;
  };
  const out = [];
  for (let i = 0; i < ins.length; i++) {
    // --- slow reads ---
    let h = slowHead(i, false);
    if (h) {
      let c = h.m; while (c < ins.length && ins[c].op !== 0x10 && ins[c].op !== 0x0f) c++;
      const kind = is(c, 0x10) ? (READS[ins[c].a] !== undefined ? H.READ + READS[ins[c].a] : RWS[ins[c].a] !== undefined ? H.RW + RWS[ins[c].a] : 0) : 0;
      if (kind && is(c - 1, 0x20, 0) && is(c + 1, 0x20, 0) && is(c + 2, 0x28, O.value)) {
        let e = -1; for (let j = h.m; j < c - 1; j++) if (eipStore(j)) { e = e < 0 ? j : -2; }
        if (e >= 0 && !sets(h.m, c, h.x) && !leaves(h.m, c - 1)) {
          out.push(...ins.slice(h.m, e), ...ins.slice(e + 3, c - 1), get(0), get(h.x), konst(ins[e + 1].a), call(kind));
          count.read++; i = c + 2; continue;
        }
      }
    }
    // --- slow writes with their exit ---
    h = slowHead(i, true);
    if (h) {
      let r = h.m; while (r < ins.length && !(is(r, 0x20, 1) && is(r + 1, 4) && is(r + 2, 0x20, 0) && is(r + 3, 0x20, 1) && is(r + 4, 0x28, 0) && is(r + 5, 0x36, O.active) && is(r + 6, 5))) { if (ins[r].op === 0x10 || ins[r].op === 0x0f) { r = -1; break; } r++; }
      const w = r + 14; // after: else, active = 0, bailout = 1, end
      if (r > 0 && r < ins.length && is(r - 1, 0x20, 0) && zero(r + 7, O.active) && is(r + 10, 0x20, 0) && is(r + 11, 0x41, 1) && is(r + 12, 0x36, O.bail) && is(r + 13, 0x0b)
        && is(w, 0x10) && WRITES[ins[w].a] !== undefined && is(w + 1, 0x20, 0) && is(w + 2, 0x28, O.bail) && is(w + 3, 4)
        && zero(w + 4, O.active) && is(w + 7, 0x20, 0) && is(w + 8, 0x28, O.bail) && is(w + 9, 0x41, 1) && is(w + 10, 0x46) && is(w + 11, 4)
        && eipStore(w + 12) && is(w + 15, 0x0b) && zero(w + 16, O.bail)) {
        const end = closing(w + 3);
        let e = -1; for (let j = h.m; j < r - 1; j++) if (eipStore(j)) { e = e < 0 ? j : -2; }
        const ylocals = h.y.filter((k) => k.op === 0x20).map((k) => k.a);
        const len = e >= 0 ? (ins[w + 13].a - ins[e + 1].a) | 0 : -1;
        if (e >= 0 && len > 0 && len < 16 && fetchReturn(end - 3) && !leaves(h.m, r - 1) && ![h.x, ...ylocals].some((l) => sets(h.m, r, l)) && !leaves(w + 19, end - 3)) {
          out.push(...ins.slice(h.m, e), ...ins.slice(e + 3, r - 1), get(0), get(1), get(h.x), ...h.y, konst(ins[e + 1].a), konst(len), call(H.WRITE + WRITES[ins[w].a]), IF, RET, END);
          count.write++; i = end; continue;
        }
      }
    }
    // --- exits after other helpers, and in front of branches ---
    if (is(i, 0x20, 0) && is(i + 1, 0x28, O.bail) && is(i + 2, 4) && zero(i + 3, O.active)) {
      const end = closing(i + 2);
      if (fetchReturn(end - 3)) {
        if (is(i + 6, 0x20, 0) && is(i + 7, 0x28, O.bail) && is(i + 8, 0x41, 1) && is(i + 9, 0x46) && is(i + 10, 4) && eipStore(i + 11) && is(i + 14, 0x0b) && zero(i + 15, O.bail) && !leaves(i + 18, end - 3)) {
          out.push(...ins.slice(i, i + 3), ...ins.slice(i + 18, end - 3), get(0), konst(ins[i + 12].a), call(H.BAIL), RET, END);
          count.bail++; i = end; continue;
        }
        if (zero(i + 6, O.bail) && eipStore(i + 9) && !leaves(i + 12, end - 3)) {
          out.push(...ins.slice(i, i + 3), ...ins.slice(i + 12, end - 3), get(0), konst(ins[i + 10].a), call(H.BRANCH), RET, END);
          count.branch++; i = end; continue;
        }
      }
    }
    // --- exits without a linked successor ---
    if (zero(i, O.next)) {
      let j = i + 3; while (j < ins.length && ![0x10, 0x0f, 0x0c, 0x0d, 2, 3, 4, 5, 0x0b].includes(ins[j].op)) j++;
      if (is(j, 0x10, 6) && is(j - 1, 0x20, 0) && is(j + 1, 0x0f)) {
        out.push(...ins.slice(i + 3, j), call(H.UNLINKED), RET); count.unlinked++; i = j + 1; continue;
      }
    }
    out.push(ins[i]);
  }
  return out;
}

export function build(m, ins) {
  const bytes = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const section = (id, body) => { bytes.push(id, ...uleb(body.length)); for (const c of body) bytes.push(c); };
  let types = 0;
  for (const [id, body] of m.sections) {
    if (id === 1) { // three more signatures: read, write, and (cpu) which already exists as the second one
      let p = 0, n = 0, s = 1, c; do { c = body[p++]; n += (c & 127) * s; s *= 128; } while (c & 128);
      types = n;
      section(1, [...uleb(n + 2), ...body.subarray(p), 0x60, 3, 0x7f, 0x7f, 0x7f, 1, 0x7f, 0x60, 6, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]);
    } else if (id === 2) {
      let p = 0, n = 0, s = 1, c; do { c = body[p++]; n += (c & 127) * s; s *= 128; } while (c & 128);
      const extra = [];
      for (let i = OLD_HELPERS; i < NEW_HELPERS; i++) {
        const name = [...`fn_${i}`].map((x) => x.charCodeAt(0));
        const type = i >= H.WRITE ? types + 1 : i >= H.READ ? types : i === H.UNLINKED ? 1 : 4;
        extra.push(7, ...[...'helpers'].map((x) => x.charCodeAt(0)), name.length, ...name, 0, ...uleb(type));
      }
      if (n !== OLD_HELPERS + 1) throw new Error(`import count ${n}`);
      section(2, [...uleb(n + NEW_HELPERS - OLD_HELPERS), ...body.subarray(p), ...extra]);
    } else if (id === 7) { // the only export is the function, whose index moves up
      const old = uleb(OLD_HELPERS); if (body[body.length - 1] !== old[0]) throw new Error('export');
      section(7, [...body.subarray(0, body.length - 1), ...uleb(NEW_HELPERS)]);
    } else if (id !== 0) section(id, body); // custom sections (branch hints) point at old offsets
  }
  const body = [...uleb(m.locals.length)];
  for (const [n, t] of m.locals) body.push(...uleb(n), t);
  for (const i of ins) for (const c of i.raw) body.push(c);
  section(10, [1, ...uleb(body.length), ...body]);
  return new Uint8Array(bytes);
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [from, to] = process.argv.slice(2);
  fs.mkdirSync(to, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(from, 'boxedwine-jit-manifest.json'), 'utf8'));
  const count = { read: 0, write: 0, bail: 0, branch: 0, unlinked: 0 }; let before = 0, after = 0, left = 0;
  for (const entry of manifest.entries) {
    const bytes = fs.readFileSync(path.join(from, `${entry.key}.wasm`));
    const m = parse(bytes);
    const ins = rewrite(m.code, count);
    left += ins.filter((x) => x.op === 0x10 && (READS[x.a] !== undefined || RWS[x.a] !== undefined || WRITES[x.a] !== undefined)).length;
    const out = build(m, ins);
    before += bytes.length; after += out.length;
    entry.wasmBytes = out.length;
    fs.writeFileSync(path.join(to, `${entry.key}.wasm`), out);
  }
  fs.writeFileSync(path.join(to, 'boxedwine-jit-manifest.json'), JSON.stringify(manifest));
  console.log({ blocks: manifest.entries.length, before, after, ...count, slowPathsLeft: left });
}
