// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
/*
 * AnyTouhou — install-time English patch for TH06 ("thcrap bake").
 *
 * What this does: it applies the data half of the thcrap English patch to the
 * player's OWN copy of the game while it is being installed, in the browser.
 * Nothing is uploaded and nothing runs per frame afterwards: the game simply
 * reads English dialogue out of its normal .DAT archives.
 *
 * Covered here: PBG3 (.DAT) read/repack, th06 dialogue (msg*.dat) and ending
 * (*.end) text patches (.jdiff files from thpatch/lang_en).
 * Not covered here (thcrap does these with native hooks): spell card names,
 * stage titles, music titles, text alignment.
 *
 * Format references: thtk (thdat06.c, thlzss.c, bits.c) and thcrap
 * (thcrap_tsa/src/th06_msg.cpp, layout.cpp). This is a re-implementation in
 * JavaScript, not a copy of their code.
 *
 * Works in a window, a Web Worker, or Node (module.exports).
 */
(function (root) {
  'use strict';

  const DICT_SIZE = 0x2000;
  const DICT_MASK = 0x1fff;
  const MIN_MATCH = 3;
  const MAX_MATCH = 18;

  // ---------------------------------------------------------------- bits ---
  class BitReader {
    constructor(u8, bytePos) {
      this.u8 = u8;
      this.pos = bytePos;
      this.acc = 0;
      this.nbits = 0;
    }
    read(n) {
      // n <= 32. Most significant bit first, like thtk's bitstream.
      let out = 0;
      while (n > 0) {
        if (this.nbits === 0) {
          this.acc = this.pos < this.u8.length ? this.u8[this.pos] : 0;
          this.pos++;
          this.nbits = 8;
        }
        const take = Math.min(n, this.nbits);
        const shift = this.nbits - take;
        const bits = (this.acc >> shift) & ((1 << take) - 1);
        out = out * (1 << take) + bits; // avoid 32-bit overflow
        this.nbits -= take;
        n -= take;
      }
      return out;
    }
    readVar() {
      const size = this.read(2) + 1;
      return this.read(size * 8);
    }
  }

  class BitWriter {
    constructor() {
      this.bytes = [];
      this.acc = 0;
      this.nbits = 0;
    }
    write(n, value) {
      for (let i = n - 1; i >= 0; i--) {
        const bit = Math.floor(value / Math.pow(2, i)) & 1;
        this.acc = (this.acc << 1) | bit;
        this.nbits++;
        if (this.nbits === 8) {
          this.bytes.push(this.acc & 0xff);
          this.acc = 0;
          this.nbits = 0;
        }
      }
    }
    writeVar(v) {
      let size = 1;
      if (v >= 0x100) size = 2;
      if (v >= 0x10000) size = 3;
      if (v >= 0x1000000) size = 4;
      this.write(2, size - 1);
      this.write(size * 8, v);
    }
    finish() {
      while (this.nbits !== 0) this.write(1, 0);
      return Uint8Array.from(this.bytes);
    }
  }

  // ---------------------------------------------------------------- lzss ---
  function unlzss(u8, start, outSize) {
    const out = new Uint8Array(outSize);
    const dict = new Uint8Array(DICT_SIZE);
    let head = 1;
    let w = 0;
    const br = new BitReader(u8, start);
    while (w < outSize) {
      if (br.read(1)) {
        const c = br.read(8);
        out[w++] = c;
        dict[head] = c;
        head = (head + 1) & DICT_MASK;
      } else {
        const off = br.read(13);
        if (off === 0) break;
        const len = br.read(4) + MIN_MATCH;
        for (let i = 0; i < len && w < outSize; i++) {
          const c = dict[(off + i) & DICT_MASK];
          out[w++] = c;
          dict[head] = c;
          head = (head + 1) & DICT_MASK;
        }
      }
    }
    return { data: out, written: w };
  }

  // Greedy LZSS with a hash chain. The stream format is what the game reads;
  // the encoder only has to be valid, not identical to thtk's output.
  function lzss(input, maxSteps) {
    const n = input.length;
    const limit = maxSteps || 48;
    const bw = new BitWriter();
    const HSIZE = 1 << 14;
    const headTab = new Int32Array(HSIZE).fill(-1);
    const prev = new Int32Array(Math.max(n, 1)).fill(-1);
    const hashAt = (p) => ((input[p] << 6) ^ (input[p + 1] << 3) ^ input[p + 2]) & (HSIZE - 1);
    const insert = (p) => {
      if (p + 2 < n) {
        const h = hashAt(p);
        prev[p] = headTab[h];
        headTab[h] = p;
      }
    };
    let pos = 0;
    let inserted = 0;
    while (pos < n) {
      let bestLen = 0;
      let bestOff = 0;
      if (pos + MIN_MATCH <= n) {
        let cand = headTab[hashAt(pos)];
        let steps = 0;
        const maxLen = Math.min(MAX_MATCH, n - pos);
        while (cand >= 0 && steps++ < limit) {
          const d = pos - cand;
          if (d >= 1 && d <= DICT_SIZE - MAX_MATCH - 2) {
            const ringOff = (1 + cand) & DICT_MASK;
            if (ringOff !== 0) {
              let l = 0;
              while (l < maxLen && input[cand + l] === input[pos + l]) l++;
              if (l > bestLen) {
                bestLen = l;
                bestOff = ringOff;
                if (l === maxLen) break;
              }
            }
          } else if (d > DICT_SIZE) {
            break;
          }
          cand = prev[cand];
        }
      }
      let step;
      if (bestLen >= MIN_MATCH) {
        bw.write(1, 0);
        bw.write(13, bestOff);
        bw.write(4, bestLen - MIN_MATCH);
        step = bestLen;
      } else {
        bw.write(1, 1);
        bw.write(8, input[pos]);
        step = 1;
      }
      for (let i = 0; i < step; i++) {
        insert(pos + i);
        inserted++;
      }
      pos += step;
    }
    bw.write(1, 0);
    bw.write(13, 0);
    bw.write(4, 0);
    return bw.finish();
  }

  // ---------------------------------------------------------------- pbg3 ---
  function parsePBG3(u8) {
    if (u8.length < 8 || u8[0] !== 0x50 || u8[1] !== 0x42 || u8[2] !== 0x47 || u8[3] !== 0x33) {
      return null; // not "PBG3"
    }
    const br = new BitReader(u8, 4);
    const count = br.readVar();
    const dirOffset = br.readVar();
    if (dirOffset >= u8.length || count > 100000) return null;
    const dr = new BitReader(u8, dirOffset);
    const entries = [];
    for (let i = 0; i < count; i++) {
      const unk1 = dr.readVar();
      const unk2 = dr.readVar();
      const extra = dr.readVar();
      const offset = dr.readVar();
      const size = dr.readVar();
      let name = '';
      for (let k = 0; k < 255; k++) {
        const c = dr.read(8);
        if (c === 0) break;
        name += String.fromCharCode(c);
      }
      entries.push({ index: i, name, unk1, unk2, extra, offset, size, zsize: 0 });
    }
    const sorted = entries.slice().sort((a, b) => a.offset - b.offset);
    for (let i = 0; i < sorted.length; i++) {
      const next = i + 1 < sorted.length ? sorted[i + 1].offset : dirOffset;
      sorted[i].zsize = Math.max(0, next - sorted[i].offset);
    }
    return { entries, dirOffset };
  }

  function entryRaw(u8, e) {
    return u8.subarray(e.offset, e.offset + e.zsize);
  }

  function entryData(u8, e) {
    return unlzss(u8, e.offset, e.size).data;
  }

  // entries: [{name, size, extra, z: Uint8Array}] in the order to be listed.
  function buildPBG3(entries) {
    const HEADER = 13;
    let offset = HEADER;
    const placed = entries.map((e) => {
      const p = { name: e.name, size: e.size, extra: e.extra, z: e.z, offset };
      offset += e.z.length;
      return p;
    });
    const dirOffset = offset;
    const hw = new BitWriter();
    hw.writeVar(entries.length);
    hw.writeVar(dirOffset);
    const head = hw.finish();
    const dw = new BitWriter();
    for (const p of placed) {
      dw.writeVar(0);
      dw.writeVar(0);
      dw.writeVar(p.extra >>> 0);
      dw.writeVar(p.offset);
      dw.writeVar(p.size);
      for (let i = 0; i < p.name.length; i++) dw.write(8, p.name.charCodeAt(i) & 0xff);
      dw.write(8, 0);
    }
    const dir = dw.finish();
    const out = new Uint8Array(dirOffset + dir.length);
    out[0] = 0x50; out[1] = 0x42; out[2] = 0x47; out[3] = 0x33;
    out.set(head, 4);
    for (const p of placed) out.set(p.z, p.offset);
    out.set(dir, dirOffset);
    return out;
  }

  let crcTable = null;
  function crc32(u8) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function sumBytes(u8) {
    let s = 0;
    for (let i = 0; i < u8.length; i++) s = (s + u8[i]) >>> 0;
    return s;
  }

  // ---------------------------------------------------------------- text ---
  // The jdiff files are UTF-8 and contain thcrap layout markup. The stock game
  // has no layout code, so we flatten it to plain ASCII text.
  const PUNCT = {
    '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"',
    '–': '-', '—': '-', '―': '-', '…': '...', ' ': ' ',
    '　': ' ', '×': 'x', '☆': '*', '★': '*', '♪': '~',
    'é': 'e', 'è': 'e', 'ê': 'e', 'á': 'a', 'à': 'a',
    'ó': 'o', 'ö': 'o', 'ü': 'u', 'í': 'i', 'ñ': 'n',
    'É': 'E', 'ß': 'ss', 'ç': 'c', 'â': 'a', 'ô': 'o',
  };

  function layoutMatch(s, i) {
    // Same scan as thcrap's layout_match(): "<cmd$a$b>"; needs a closing '>'.
    let n = 0;
    let start = i + 1;
    const parts = [];
    for (let p = i + 1; p < s.length; p++) {
      const c = s[p];
      if (c === '<') n++;
      else if (c === '>') n--;
      if ((n === 0 && c === '$') || (n === -1 && c === '>')) {
        parts.push(s.slice(start, p));
        start = p + 1;
        if (n === -1) return { parts, end: p + 1 };
      }
    }
    return null;
  }

  function stripLayout(s) {
    let out = '';
    let i = 0;
    while (i < s.length) {
      if (s[i] === '<') {
        const m = layoutMatch(s, i);
        if (m && m.parts.length > 1) {
          const cmd = m.parts[0];
          if (cmd.indexOf('s') < 0) out += stripLayout(m.parts[1]);
          i = m.end;
          continue;
        }
      }
      out += s[i];
      i++;
    }
    return out;
  }

  function toGameText(str, stats) {
    // thcrap translator notes: text after U+0014 is the note, not the line.
    const cut = str.search(/[\u0012\u0014]/);
    if (cut >= 0) str = str.slice(0, cut);
    str = stripLayout(str);
    let out = '';
    for (const ch of str) {
      const code = ch.codePointAt(0);
      if (code >= 0x20 && code < 0x7f) out += ch;
      else if (code === 0x09) out += ' ';
      else if (PUNCT[ch] !== undefined) out += PUNCT[ch];
      else {
        out += '?';
        if (stats) stats.replacedChars++;
      }
    }
    return out;
  }

  function asciiBytes(str) {
    const b = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0x7f;
    return b;
  }

  // The game draws a dialogue line at double size into a strip of 510 pixels; what is wider is cut off on the right.
  // 19 English lines are wider in our font (18 lost letters, 1 only part of its shadow). Every dialogue box has two lines, so the words of such a box are shared
  // out over both. The box and its black background stay as the game draws them.
  // Widths: MS Gothic of our Wine image (Noto Sans CJK JP), height 30, bold, for the characters 0x20 to 0x7e, read
  // with GetTextExtentPoint32 inside the emulator.
  const LINE_PIXELS = 511;
  const CHAR_PIXELS = [
    6, 8, 11, 13, 13, 20, 15, 7, 8, 8, 11, 13, 7, 8, 7, 9, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 7, 7, 13, 13, 13, 11,
    21, 14, 15, 14, 15, 13, 13, 15, 16, 7, 12, 15, 12, 18, 16, 17, 14, 17, 14, 14, 14, 16, 13, 19, 13, 12, 14, 8, 9, 8, 13, 13,
    14, 13, 14, 12, 14, 13, 8, 13, 14, 7, 7, 13, 7, 20, 14, 14, 14, 14, 9, 11, 9, 14, 12, 18, 11, 12, 11, 8, 7, 8, 13,
  ];
  const linePixels = (text) => {
    let sum = 0;
    for (let i = 0; i < text.length; i++) sum += CHAR_PIXELS[text.charCodeAt(i) - 32] || 13;
    return sum;
  };
  // Its two lines are both nearly full, so sharing out cannot help; "somewhere" is left out.
  const SHORTER = { "Wasn't there an island somewhere around here?": "Wasn't there an island around here?" };

  function fitLines(lines, stats) {
    if (!Array.isArray(lines) || lines.length > 2 || lines.some((l) => typeof l !== 'string' || l[0] === '|')) return lines;
    const texts = lines.map((l) => toGameText(l, newStats()));
    if (texts.every((t) => linePixels(t) <= LINE_PIXELS)) return lines;
    const words = texts.join(' ').split(' ').filter(Boolean);
    let best = null;
    for (let cut = 1; cut < words.length; cut++) {
      const pair = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
      const widest = Math.max(linePixels(pair[0]), linePixels(pair[1]));
      if (widest > LINE_PIXELS) continue;
      const sentence = /[.?!]["')]*$/.test(pair[0]) ? 0 : 1; // a break after a sentence reads best, else equal halves
      if (!best || sentence < best.sentence || (sentence === best.sentence && widest < best.widest)) best = { pair, widest, sentence };
    }
    if (best) { stats.linesFitted++; return best.pair; }
    const shorter = texts.map((t) => (linePixels(t) > LINE_PIXELS && SHORTER[t]) || t);
    if (shorter.every((t) => linePixels(t) <= LINE_PIXELS)) { stats.linesFitted++; return shorter; }
    stats.linesTooWide++;
    return lines;
  }

  // ----------------------------------------------------------- msg (th06) --
  // Entry layout: u16 time, u8 type, u8 length, data[length].
  // Header: u32 entry_count, then entry_count u32 offsets, then the commands.
  const MSG_OPS = { 3: { type: null }, 8: { type: 'h1' } }; // both are "hard lines"

  function patchMsg(msg, patch, stats) {
    const size = msg.length;
    const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
    const entryCount = dv.getUint32(0, true);
    if (entryCount === 0 || entryCount > 4096 || 4 + entryCount * 4 > size) {
      throw new Error('msg: implausible entry count ' + entryCount);
    }
    const offsetsIn = [];
    for (let i = 0; i < entryCount; i++) offsetsIn.push(dv.getUint32(4 + i * 4, true));

    const out = []; // output commands
    const entryStart = new Array(entryCount).fill(null);
    const used = new Set(); // consumed jdiff keys: "<entry>/<key>"

    const st = {
      entry: -1, diffEntry: null, time: -1, ind: -1, curLine: 0,
      diffLines: null, lastLineCmd: null, lastLineOp: null,
    };

    const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

    function diffLineCur() {
      const line = Array.isArray(st.diffLines) ? st.diffLines[st.curLine] : undefined;
      if (typeof line !== 'string') return null;
      if (line[0] === '|') {
        const p2 = line.indexOf(',', 1);
        if (p2 < 0 || line.indexOf(',', p2 + 1) < 0) return null;
      }
      let text = toGameText(line, stats);
      if (text.length > 0xff - 1 - 4) text = text.slice(0, 0xff - 1 - 4);
      return text;
    }

    function writeLine(cmd, text) {
      const body = asciiBytes(text);
      const d = new Uint8Array(4 + body.length + 1);
      d[0] = cmd.data[0] | 0; d[1] = cmd.data[1] | 0; // side
      d[2] = st.curLine & 0xff; d[3] = (st.curLine >> 8) & 0xff; // line number
      d.set(body, 4);
      cmd.data = d;
      st.lastLineCmd = cmd;
    }

    function boxEnd() {
      if (!st.lastLineOp) return;
      while (Array.isArray(st.diffLines) && st.curLine < st.diffLines.length) {
        const text = diffLineCur();
        if (text !== null) {
          const base = st.lastLineCmd;
          const nc = { time: base.time, type: base.type, data: base.data.slice(0, 4) };
          writeLine(nc, text);
          const idx = out.indexOf(base);
          out.splice(idx + 1, 0, nc); // goes right after the previous line
          stats.linesAdded++;
        }
        st.curLine++;
      }
      st.curLine = 0;
      st.diffLines = null;
    }

    function replaceNext(cmd, op) {
      if (!Array.isArray(st.diffLines)) {
        st.ind++;
        const key = op.type ? st.time + '_' + op.type + '_' + st.ind : st.time + '_' + st.ind;
        let v = st.diffEntry[key];
        if (v !== undefined) used.add(st.entry + '/' + key);
        if (isObj(v)) v = v.lines;
        st.diffLines = op.type ? v : fitLines(v, stats); // titles (h1) are short
      }
      if (Array.isArray(st.diffLines)) {
        const text = diffLineCur();
        const ok = text !== null;
        if (ok) {
          writeLine(cmd, text);
          st.lastLineOp = op;
          stats.linesReplaced++;
        } else {
          stats.linesDropped++;
        }
        st.curLine++;
        return ok;
      }
      return true; // no patch for this box: keep the original line
    }

    function processOp(op, cmd) {
      const linenum = cmd.data[2] | (cmd.data[3] << 8);
      if (linenum === 0) {
        boxEnd();
        if (st.lastLineOp) {
          const a = st.lastLineOp.type;
          const b = op.type;
          if ((!a && b) || (a && !b) || (a && b && a === b)) st.ind = -1;
        }
      }
      st.curLine = linenum;
      return replaceNext(cmd, op);
    }

    let entryNew = true;
    let pendingEntry = -1;
    let pos = 4 + entryCount * 4;
    while (pos + 4 <= size) {
      const time = dv.getUint16(pos, true);
      const type = msg[pos + 2];
      const length = msg[pos + 3];
      const data = msg.slice(pos + 4, pos + 4 + length);
      if (time === 0 && type === 0) {
        entryNew = true;
        boxEnd();
      }
      if (entryNew && type !== 0) {
        for (let i = 0; i < entryCount; i++) {
          if (offsetsIn[i] === pos) {
            st.entry = i;
            st.diffEntry = patch[String(i)];
            stats.entriesSeen++;
            if (isObj(st.diffEntry)) stats.entriesPatched++;
            pendingEntry = i;
            break;
          }
        }
        entryNew = false;
        st.time = -1;
      }
      if (time !== st.time) {
        st.time = time;
        st.ind = -1;
      }
      const cur = { time, type, data };
      out.push(cur);
      if (pendingEntry >= 0) {
        entryStart[pendingEntry] = cur;
        pendingEntry = -1;
      }
      const op = MSG_OPS[type];
      let advance = true;
      if (op && isObj(st.diffEntry)) advance = processOp(op, cur);
      if (!advance) {
        out.pop();
        for (let i = 0; i < entryCount; i++) if (entryStart[i] === cur) { entryStart[i] = null; pendingEntry = i; }
      }
      pos += 4 + length;
    }

    // Serialise.
    let total = 4 + entryCount * 4;
    for (const c of out) total += 4 + c.data.length;
    const res = new Uint8Array(total);
    const rv = new DataView(res.buffer);
    rv.setUint32(0, entryCount, true);
    for (let i = 0; i < entryCount; i++) rv.setUint32(4 + i * 4, offsetsIn[i], true);
    let w = 4 + entryCount * 4;
    const posOf = new Map();
    for (const c of out) {
      posOf.set(c, w);
      rv.setUint16(w, c.time, true);
      res[w + 2] = c.type;
      res[w + 3] = c.data.length;
      res.set(c.data, w + 4);
      w += 4 + c.data.length;
    }
    for (let i = 0; i < entryCount; i++) {
      const s = entryStart[i];
      if (s && posOf.has(s)) rv.setUint32(4 + i * 4, posOf.get(s), true);
    }
    // Which patch keys never matched anything?
    for (const ek of Object.keys(patch)) {
      if (ek[0] === '#' || !isObj(patch[ek])) continue;
      for (const k of Object.keys(patch[ek])) {
        if (k[0] === '#') continue;
        stats.keysTotal++;
        if (!used.has(ek + '/' + k)) stats.keysUnused.push(ek + '/' + k);
      }
    }
    return res;
  }

  // ------------------------------------------------------ ending (*.end) ---
  // Text file, each line is "text\0\n". Lines starting with '@' are script
  // commands. Patch keys are line numbers.
  function patchEnd(file, patch, stats) {
    const size = file.length;
    const isAt = (p) => file[p] === 0x40 && (p === 0 || (file[p - 1] & 0x80) === 0);
    const out = [];
    const used = new Set();
    let lc = 0;
    let p = 0;
    const strlen = (q) => { let n = 0; while (q + n < size && file[q + n] !== 0) n++; return n; };
    while (p < size) {
      if (!isAt(p)) {
        const patched = patch[String(lc)];
        const lines = patched && patched.lines;
        if (!Array.isArray(lines)) {
          while (p < size && !isAt(p)) {
            const len = strlen(p);
            for (let i = 0; i <= len; i++) out.push(i < len ? file[p + i] : 0);
            out.push(0x0a);
            p += len + 2;
            lc++;
          }
          continue;
        }
        used.add(String(lc));
        for (const l of lines) {
          if (typeof l !== 'string') continue;
          const body = asciiBytes(toGameText(l, stats));
          for (let i = 0; i < body.length; i++) out.push(body[i]);
          out.push(0, 0x0a);
          stats.linesReplaced++;
        }
        // Skip the original text up to the next '@' that is not a 2nd byte.
        let q = p;
        for (;;) {
          while (q < size && file[q] !== 0x40) q++;
          if (q >= size) break;
          if (q > 0 && (file[q - 1] & 0x80)) { q++; continue; }
          break;
        }
        for (; p < q; p++) if (file[p] === 0x0a) lc++;
      } else {
        let q = p;
        while (q < size && file[q] !== 0x0a) q++;
        if (q < size) q++;
        for (let i = p; i < q; i++) out.push(file[i]);
        p = q;
        lc++;
      }
    }
    for (const k of Object.keys(patch)) {
      if (k[0] === '#') continue;
      stats.keysTotal++;
      if (!used.has(k)) stats.keysUnused.push(k);
    }
    return Uint8Array.from(out);
  }

  // ------------------------------------------------------------- driver ----
  // ------------------------------------------------------- inflate + png ---
  // A small synchronous inflate (the installer runs synchronously and the browser's
  // DecompressionStream is async), a PNG reader and a PNG writer. thcrap turns every
  // patch PNG of TH06 into two plain 24-bit RGB PNGs: the colours, and an alpha mask
  // (alpha copied into R, G and B). The writer below makes exactly those two files.
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function huffTable(lengths, n) {
    const count = new Uint16Array(16);
    const symbols = new Uint16Array(n);
    const offs = new Uint16Array(16);
    for (let i = 0; i < n; i++) count[lengths[i]]++;
    count[0] = 0;
    for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
    for (let s = 0; s < n; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
    return { count, symbols };
  }

  let fixedTables = null;
  function getFixedTables() {
    if (!fixedTables) {
      const l = new Uint8Array(288);
      for (let i = 0; i < 144; i++) l[i] = 8;
      for (let i = 144; i < 256; i++) l[i] = 9;
      for (let i = 256; i < 280; i++) l[i] = 7;
      for (let i = 280; i < 288; i++) l[i] = 8;
      const d = new Uint8Array(30).fill(5);
      fixedTables = { lit: huffTable(l, 288), dist: huffTable(d, 30) };
    }
    return fixedTables;
  }

  // Raw deflate data from src[pos...]; outLen is the exact size the caller expects.
  function inflateRaw(src, pos, outLen) {
    const out = new Uint8Array(outLen);
    let op = 0;
    let bitbuf = 0;
    let bitcnt = 0;
    const bits = (need) => {
      while (bitcnt < need) {
        if (pos >= src.length) throw new Error('inflate: ran out of data');
        bitbuf |= src[pos++] << bitcnt;
        bitcnt += 8;
      }
      const v = bitbuf & ((1 << need) - 1);
      bitbuf >>>= need;
      bitcnt -= need;
      return v;
    };
    const sym = (h) => {
      let code = 0;
      let first = 0;
      let index = 0;
      for (let len = 1; len < 16; len++) {
        code |= bits(1);
        const c = h.count[len];
        if (code - c < first) return h.symbols[index + (code - first)];
        index += c;
        first += c;
        first <<= 1;
        code <<= 1;
      }
      throw new Error('inflate: bad code');
    };
    let last;
    do {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitbuf = 0;
        bitcnt = 0;
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        if (pos + len > src.length || op + len > outLen) throw new Error('inflate: stored block overflow');
        out.set(src.subarray(pos, pos + len), op);
        op += len;
        pos += len;
        continue;
      }
      let lit;
      let dist;
      if (type === 1) {
        const f = getFixedTables();
        lit = f.lit;
        dist = f.dist;
      } else if (type === 2) {
        const nlen = bits(5) + 257;
        const ndist = bits(5) + 1;
        const ncode = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < ncode; i++) cl[CLORDER[i]] = bits(3);
        const clTable = huffTable(cl, 19);
        const lengths = new Uint8Array(nlen + ndist);
        let idx = 0;
        while (idx < nlen + ndist) {
          const s = sym(clTable);
          if (s < 16) {
            lengths[idx++] = s;
          } else {
            let rep;
            let val = 0;
            if (s === 16) {
              if (idx === 0) throw new Error('inflate: bad repeat');
              val = lengths[idx - 1];
              rep = 3 + bits(2);
            } else if (s === 17) {
              rep = 3 + bits(3);
            } else {
              rep = 11 + bits(7);
            }
            if (idx + rep > nlen + ndist) throw new Error('inflate: bad lengths');
            while (rep--) lengths[idx++] = val;
          }
        }
        lit = huffTable(lengths.subarray(0, nlen), nlen);
        dist = huffTable(lengths.subarray(nlen), ndist);
      } else {
        throw new Error('inflate: bad block type');
      }
      for (;;) {
        const s = sym(lit);
        if (s < 256) {
          if (op >= outLen) throw new Error('inflate: output overflow');
          out[op++] = s;
        } else if (s === 256) {
          break;
        } else {
          const li = s - 257;
          if (li >= 29) throw new Error('inflate: bad length');
          const len = LBASE[li] + bits(LEXT[li]);
          const di = sym(dist);
          if (di >= 30) throw new Error('inflate: bad distance');
          const d = DBASE[di] + bits(DEXT[di]);
          if (d > op || op + len > outLen) throw new Error('inflate: bad match');
          for (let k = 0; k < len; k++, op++) out[op] = out[op - d];
        }
      }
    } while (!last);
    return op === outLen ? out : out.subarray(0, op);
  }

  const u32be = (b, p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;

  function pngSize(u8) {
    if (!u8 || u8.length < 24 || u8[1] !== 0x50 || u8[2] !== 0x4e || u8[3] !== 0x47) return null;
    return { width: u32be(u8, 16), height: u32be(u8, 20) };
  }

  // Any non-interlaced PNG -> { width, height, rgba } (8 bits per channel, straight alpha).
  function decodePng(u8) {
    if (!pngSize(u8) || u8[0] !== 0x89) throw new Error('not a PNG');
    let pos = 8;
    let width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
    let palette = null;
    let trns = null;
    const idat = [];
    let idatLen = 0;
    while (pos + 8 <= u8.length) {
      const len = u32be(u8, pos);
      const type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      const data = u8.subarray(pos + 8, pos + 8 + len);
      pos += 12 + len;
      if (type === 'IHDR') {
        width = u32be(data, 0);
        height = u32be(data, 4);
        depth = data[8];
        ctype = data[9];
        interlace = data[12];
      } else if (type === 'PLTE') palette = data;
      else if (type === 'tRNS') trns = data;
      else if (type === 'IDAT') { idat.push(data); idatLen += data.length; }
      else if (type === 'IEND') break;
    }
    if (interlace) throw new Error('interlaced PNG is not supported');
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
    if (!channels || !width || !height || width * height > 16e6) throw new Error('unsupported PNG');
    const joined = new Uint8Array(idatLen);
    let o = 0;
    for (const part of idat) { joined.set(part, o); o += part.length; }
    const bitsPP = channels * depth;
    const rowBytes = Math.ceil((width * bitsPP) / 8);
    const bpp = Math.max(1, bitsPP >> 3);
    const raw = inflateRaw(joined, 2, height * (rowBytes + 1));
    if (raw.length < height * (rowBytes + 1)) throw new Error('PNG data is short');
    const px = new Uint8Array(height * rowBytes);
    for (let y = 0; y < height; y++) {
      const f = raw[y * (rowBytes + 1)];
      const src = y * (rowBytes + 1) + 1;
      const dst = y * rowBytes;
      const up = dst - rowBytes;
      for (let i = 0; i < rowBytes; i++) {
        const x = raw[src + i];
        const a = i >= bpp ? px[dst + i - bpp] : 0;
        const b = y > 0 ? px[up + i] : 0;
        const c = i >= bpp && y > 0 ? px[up + i - bpp] : 0;
        let v;
        if (f === 0) v = x;
        else if (f === 1) v = x + a;
        else if (f === 2) v = x + b;
        else if (f === 3) v = x + ((a + b) >> 1);
        else {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
        px[dst + i] = v & 255;
      }
    }
    const rgba = new Uint8Array(width * height * 4);
    const maxv = (1 << Math.min(depth, 8)) - 1;
    const sample = (rowStart, idx) => {
      if (depth === 8) return px[rowStart + idx];
      if (depth === 16) return px[rowStart + idx * 2];
      const bit = idx * depth;
      return (px[rowStart + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxv;
    };
    const trnsGray = trns && ctype === 0 && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
    for (let y = 0; y < height; y++) {
      const rs = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const d = (y * width + x) * 4;
        if (ctype === 3) {
          const i = sample(rs, x);
          const pal = palette ? i * 3 : -1;
          rgba[d] = pal >= 0 ? palette[pal] : 0;
          rgba[d + 1] = pal >= 0 ? palette[pal + 1] : 0;
          rgba[d + 2] = pal >= 0 ? palette[pal + 2] : 0;
          rgba[d + 3] = trns && i < trns.length ? trns[i] : 255;
        } else if (ctype === 0 || ctype === 4) {
          const g = sample(rs, x * channels);
          const g8 = depth < 8 ? Math.round((g * 255) / maxv) : g;
          rgba[d] = rgba[d + 1] = rgba[d + 2] = g8;
          rgba[d + 3] = ctype === 4 ? sample(rs, x * 2 + 1) : (depth <= 8 && g === trnsGray ? 0 : 255);
        } else {
          rgba[d] = sample(rs, x * channels);
          rgba[d + 1] = sample(rs, x * channels + 1);
          rgba[d + 2] = sample(rs, x * channels + 2);
          rgba[d + 3] = ctype === 6 ? sample(rs, x * 4 + 3) : 255;
        }
      }
    }
    return { width, height, rgba };
  }

  function adler32(u8) {
    let a = 1, b = 0;
    for (let i = 0; i < u8.length;) {
      const end = Math.min(i + 5552, u8.length);
      for (; i < end; i++) { a += u8[i]; b += a; }
      a %= 65521;
      b %= 65521;
    }
    return ((b << 16) | a) >>> 0;
  }

  function pngChunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    out[0] = data.length >>> 24; out[1] = data.length >>> 16; out[2] = data.length >>> 8; out[3] = data.length;
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    const crc = crc32(out.subarray(4, 8 + data.length));
    out[8 + data.length] = crc >>> 24; out[9 + data.length] = crc >>> 16; out[10 + data.length] = crc >>> 8; out[11 + data.length] = crc;
    return out;
  }

  // 24-bit RGB PNG. mask=false: colours. mask=true: alpha copied into R, G and B.
  // The data is stored without compression: it is valid PNG, fast to write, and the
  // LZSS pass of the game archive squeezes the long runs afterwards.
  function encodeRgbPng(rgba, width, height, mask) {
    const rb = width * 3;
    const raw = new Uint8Array(height * (rb + 1));
    for (let y = 0; y < height; y++) {
      let o = y * (rb + 1);
      raw[o++] = 0;
      let s = y * width * 4;
      for (let x = 0; x < width; x++, s += 4) {
        if (mask) {
          raw[o++] = rgba[s + 3]; raw[o++] = rgba[s + 3]; raw[o++] = rgba[s + 3];
        } else {
          raw[o++] = rgba[s]; raw[o++] = rgba[s + 1]; raw[o++] = rgba[s + 2];
        }
      }
    }
    const blocks = Math.max(1, Math.ceil(raw.length / 65535));
    const z = new Uint8Array(2 + raw.length + blocks * 5 + 4);
    z[0] = 0x78; z[1] = 0x01;
    let zp = 2;
    for (let b = 0; b < blocks; b++) {
      const start = b * 65535;
      const len = Math.min(65535, raw.length - start);
      z[zp++] = b === blocks - 1 ? 1 : 0;
      z[zp++] = len & 255; z[zp++] = len >> 8;
      z[zp++] = ~len & 255; z[zp++] = (~len >> 8) & 255;
      z.set(raw.subarray(start, start + len), zp);
      zp += len;
    }
    const ad = adler32(raw);
    z[zp++] = ad >>> 24; z[zp++] = ad >>> 16; z[zp++] = ad >>> 8; z[zp++] = ad;
    const ihdr = new Uint8Array(13);
    ihdr[0] = width >>> 24; ihdr[1] = width >>> 16; ihdr[2] = width >>> 8; ihdr[3] = width;
    ihdr[4] = height >>> 24; ihdr[5] = height >>> 16; ihdr[6] = height >>> 8; ihdr[7] = height;
    ihdr[8] = 8; ihdr[9] = 2;
    const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', z), pngChunk('IEND', new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let p = 0;
    for (const part of parts) { out.set(part, p); p += part.length; }
    return out;
  }

  function newStats() {
    return {
      entriesSeen: 0, entriesPatched: 0, linesReplaced: 0, linesAdded: 0,
      linesDropped: 0, linesFitted: 0, linesTooWide: 0, replacedChars: 0, keysTotal: 0, keysUnused: [],
    };
  }

  function baseName(n) {
    const i = Math.max(n.lastIndexOf('/'), n.lastIndexOf('\\'));
    return n.slice(i + 1).toLowerCase();
  }

  function patcherFor(name) {
    if (/^msg\d*\.dat$/.test(name)) return patchMsg;
    if (/\.end$/.test(name)) return patchEnd;
    return null;
  }

  /*
   * datFiles: { 'archive name': Uint8Array }
   * patches:  { 'msg1.dat': <parsed jdiff object>, 'end00.end': {...}, ... }
   * images:   optional { 'front.png': Uint8Array, 'front.anm': Uint8Array, 'th06logo.jpg': ... }
   *           PNGs are split into colour + alpha-mask PNGs like thcrap does; other files replace the original as they are.
   * Returns { files: { 'archive name': Uint8Array }, report: {...} }.
   * Only archives that actually changed are returned in `files`.
   */
  function applyEnglish(datFiles, patches, log, images) {
    const say = log || function () {};
    const wanted = {};
    for (const k of Object.keys(patches || {})) wanted[k.toLowerCase()] = patches[k];
    const pics = {};
    for (const k of Object.keys(images || {})) pics[k.toLowerCase()] = images[k];
    const decoded = {};
    const report = { archives: [], patched: [], missing: [], notDat: [], images: [], imagesMissing: [], imagesFailed: [] };
    const seenPics = new Set();
    const skippedPics = new Set();
    // A sprite layout (.anm) whose texture is named '@' describes a surface the game draws its own text into
    // (dialogue, music room comments). thcrap's patched layouts for those assume its in-game hooks (a wider
    // text surface); without the hooks the game's text goes missing, so such layouts are left as the game has them.
    const runtimeSurfaceAnm = (b) => {
      if (!b || b.length < 64) return false;
      const off = (b[28] | (b[29] << 8) | (b[30] << 16) | (b[31] << 24)) >>> 0;
      return off > 0 && off < b.length && b[off] === 0x40;
    };
    // Which patch file (if any) belongs to a game file name.
    const imageFor = (key) => {
      if (!Object.keys(pics).length) return null;
      if (/_a\.png$/.test(key)) {
        if (pics[key]) return { source: key, mode: 'raw' };
        const base = key.replace(/_a\.png$/, '.png');
        if (pics[base]) return { source: base, mode: 'mask' };
        return null;
      }
      if (/\.png$/.test(key)) return pics[key] ? { source: key, mode: 'rgb' } : null;
      if (!pics[key]) return null;
      if (/\.anm$/.test(key) && runtimeSurfaceAnm(pics[key])) return { source: key, mode: 'skip' };
      return { source: key, mode: 'raw' };
    };
    const buildImage = (pic, e, u8) => {
      const src = pics[pic.source];
      if (pic.mode === 'raw') return { bytes: src, kind: 'file' };
      if (!decoded[pic.source]) decoded[pic.source] = decodePng(src);
      const img = decoded[pic.source];
      let dims = img.width + 'x' + img.height;
      try {
        const was = pngSize(entryData(u8, e));
        if (was && (was.width !== img.width || was.height !== img.height)) dims += ' (game file is ' + was.width + 'x' + was.height + ')';
      } catch (err) { /* the size note is only informational */ }
      return { bytes: encodeRgbPng(img.rgba, img.width, img.height, pic.mode === 'mask'), kind: pic.mode === 'mask' ? 'alpha mask' : 'colour', dims };
    };
    const files = {};
    const seen = new Set();
    for (const arcName of Object.keys(datFiles)) {
      const u8 = datFiles[arcName];
      const pbg = parsePBG3(u8);
      if (!pbg) {
        report.notDat.push(arcName);
        continue;
      }
      report.archives.push({ name: arcName, entries: pbg.entries.length });
      let changed = false;
      const newEntries = [];
      for (const e of pbg.entries) {
        const key = baseName(e.name);
        const patch = wanted[key];
        const fn = patcherFor(key);
        if (patch && fn) {
          seen.add(key);
          const stats = newStats();
          let raw;
          try {
            raw = entryData(u8, e);
            const res = fn(raw, patch, stats);
            const z = lzss(res);
            newEntries.push({ name: e.name, size: res.length, extra: sumBytes(z), z, touched: true, expectCrc: crc32(res) });
            changed = true;
            report.patched.push({ archive: arcName, file: e.name, before: raw.length, after: res.length, stats });
            say('patched ' + arcName + ':' + e.name + ' ' + raw.length + ' -> ' + res.length + ' bytes, ' + stats.linesReplaced + ' lines replaced, ' + stats.linesAdded + ' added, ' + stats.linesDropped + ' dropped, ' + stats.linesFitted + ' boxes re-divided to fit' + (stats.linesTooWide ? ', ' + stats.linesTooWide + ' STILL TOO WIDE' : '') + ', unused keys ' + stats.keysUnused.length + '/' + stats.keysTotal);
            continue;
          } catch (err) {
            say('FAILED ' + arcName + ':' + e.name + ': ' + (err && err.message));
          }
        }
        const pic = imageFor(key);
        if (pic && pic.mode === 'skip') {
          if (!skippedPics.has(pic.source)) say('layout ' + arcName + ':' + e.name + ' left as the game has it (text surface that needs thcrap\'s in-game hooks)');
          skippedPics.add(pic.source);
        } else if (pic) {
          try {
            const res = buildImage(pic, e, u8);
            const z = lzss(res.bytes, 12);
            newEntries.push({ name: e.name, size: res.bytes.length, extra: sumBytes(z), z, touched: true, expectCrc: crc32(res.bytes) });
            changed = true;
            seenPics.add(pic.source);
            report.images.push({ archive: arcName, file: e.name, kind: res.kind, after: res.bytes.length });
            say('image ' + arcName + ':' + e.name + ' <- ' + pic.source + ' (' + res.kind + (res.dims ? ', ' + res.dims : '') + ')');
            continue;
          } catch (err) {
            report.imagesFailed.push(e.name);
            say('IMAGE FAILED ' + arcName + ':' + e.name + ': ' + (err && err.message));
          }
        }
        newEntries.push({ name: e.name, size: e.size, extra: e.extra, z: entryRaw(u8, e) });
      }
      if (changed) {
        const built = buildPBG3(newEntries);
        // Self-check: read the new archive back and compare every entry with what we meant to write.
        let good = false;
        try {
          const back = parsePBG3(built);
          good = !!back && back.entries.length === newEntries.length;
          for (let i = 0; good && i < newEntries.length; i++) {
            const e = back.entries[i];
            const mine = newEntries[i];
            if (e.name !== mine.name || e.size !== mine.size) { good = false; break; }
            if (!mine.touched) continue;
            const data = entryData(built, e);
            good = data.length === mine.size;
            if (good && mine.expectCrc !== undefined && crc32(data) !== mine.expectCrc) good = false;
          }
        } catch (err) {
          good = false;
        }
        if (good) files[arcName] = built;
        else say('SELF-CHECK FAILED for ' + arcName + ': the original archive is used instead');
        report.archives[report.archives.length - 1].selfCheck = good ? 'ok' : 'failed';
      }
    }
    for (const k of Object.keys(wanted)) if (!seen.has(k) && patcherFor(k)) report.missing.push(k);
    for (const k of Object.keys(pics)) if (!seenPics.has(k) && !skippedPics.has(k) && !/_a\.png$/.test(k)) report.imagesMissing.push(k);
    report.imagesUsed = Array.from(seenPics);
    report.imagesSkipped = Array.from(skippedPics);
    return { files, report };
  }

  const api = {
    parsePBG3, entryData, entryRaw, buildPBG3, lzss, unlzss, patchMsg, patchEnd,
    applyEnglish, toGameText, stripLayout, newStats, inflateRaw, decodePng, encodeRgbPng, pngSize,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AnyTouhouEnglish = api;
})(typeof self !== 'undefined' ? self : this);
