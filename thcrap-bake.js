// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
/*
 * AnyTouhou: English patch for TH06 and TH07 ("thcrap bake").
 *
 * What this does: it applies the data half of the thcrap English patch to the
 * copy of the player's OWN game that goes into the emulator, in the browser.
 * Nothing is uploaded and nothing runs per frame afterwards: the game simply
 * reads English out of its normal archives. The patch itself comes from the
 * Touhou Patch Center's servers (thcrap-stream.js), none of it is in this file.
 *
 * Covered here:
 *   TH06: archives (PBG3), dialogue (msg*.dat), endings (*.end), pictures (loose PNG files)
 *   TH07: archive (PBG4), dialogue and endings as in TH06, pictures (textures inside .anm files)
 * Not covered here (thcrap does these with native hooks): spell card names,
 * stage titles, music titles, text alignment.
 *
 * Format references: thtk (thdat06.c, thlzss.c, bits.c) and thcrap
 * (thcrap_tsa/src/th06_msg.cpp, layout.cpp, anm.cpp). This is a re-implementation in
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
      this.buf = new Uint8Array(4096);
      this.len = 0;
      this.acc = 0;
      this.nbits = 0;
    }
    write(n, value) { // n <= 32
      while (n > 0) {
        const take = Math.min(n, 8 - this.nbits);
        n -= take;
        this.acc = (this.acc << take) | (Math.floor(value / 2 ** n) & ((1 << take) - 1));
        this.nbits += take;
        if (this.nbits === 8) {
          if (this.len === this.buf.length) {
            const more = new Uint8Array(this.buf.length * 2);
            more.set(this.buf);
            this.buf = more;
          }
          this.buf[this.len++] = this.acc;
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
      if (this.nbits) this.write(8 - this.nbits, 0);
      return this.buf.slice(0, this.len);
    }
  }

  // ---------------------------------------------------------------- lzss ---
  function unlzss(u8, start, outSize) {
    const out = new Uint8Array(outSize);
    let w = 0;
    let pos = start;
    let acc = 0; // the next bits, `have` of them, most significant first
    let have = 0;
    while (w < outSize) {
      while (have < 18) { acc = ((acc << 8) | (pos < u8.length ? u8[pos] : 0)) & 0x3ffffff; pos++; have += 8; }
      if ((acc >> (have - 1)) & 1) {
        out[w++] = (acc >> (have - 9)) & 255;
        have -= 9;
      } else {
        const off = (acc >> (have - 14)) & DICT_MASK;
        if (off === 0) break;
        const len = ((acc >> (have - 18)) & 15) + MIN_MATCH;
        have -= 18;
        // The dictionary is the last 8192 bytes written, and the first byte goes to place 1.
        let back = (w + 1 - off) & DICT_MASK;
        if (back === 0) back = DICT_SIZE;
        for (let i = 0; i < len && w < outSize; i++, w++) out[w] = w >= back ? out[w - back] : 0;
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

  // ---------------------------------------------------------------- pbg4 ---
  // TH07's archive: the same compression, but the list of files is compressed as well.
  function parsePBG4(u8) {
    if (u8.length < 16 || u8[0] !== 0x50 || u8[1] !== 0x42 || u8[2] !== 0x47 || u8[3] !== 0x34) return null; // not "PBG4"
    const head = new DataView(u8.buffer, u8.byteOffset, 16);
    const count = head.getUint32(4, true);
    const dirOffset = head.getUint32(8, true);
    const dirSize = head.getUint32(12, true);
    if (dirOffset >= u8.length || count > 100000 || dirSize > 64 * 1048576) return null;
    const dir = unlzss(u8, dirOffset, dirSize).data;
    const dv = new DataView(dir.buffer);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      let name = '';
      while (p < dir.length && dir[p]) name += String.fromCharCode(dir[p++]);
      p++;
      if (p + 12 > dir.length) return null;
      entries.push({ index: i, name, offset: dv.getUint32(p, true), size: dv.getUint32(p + 4, true), extra: dv.getUint32(p + 8, true), zsize: 0 });
      p += 12;
    }
    const sorted = entries.slice().sort((a, b) => a.offset - b.offset);
    for (let i = 0; i < sorted.length; i++) {
      const next = i + 1 < sorted.length ? sorted[i + 1].offset : dirOffset;
      if (next > u8.length || next < sorted[i].offset) return null;
      sorted[i].zsize = next - sorted[i].offset;
    }
    return { entries, dirOffset };
  }

  function buildPBG4(entries) {
    const HEADER = 16;
    const dir = new Uint8Array(entries.reduce((n, e) => n + e.name.length + 13, 4)); // 4 zero bytes end the list
    const dv = new DataView(dir.buffer);
    let p = 0;
    let offset = HEADER;
    for (const e of entries) {
      for (let i = 0; i < e.name.length; i++) dir[p++] = e.name.charCodeAt(i) & 0xff;
      p++;
      dv.setUint32(p, offset, true);
      dv.setUint32(p + 4, e.size, true);
      dv.setUint32(p + 8, e.extra >>> 0, true);
      p += 12;
      offset += e.z.length;
    }
    const z = lzss(dir);
    const out = new Uint8Array(offset + z.length);
    const head = new DataView(out.buffer);
    out.set([0x50, 0x42, 0x47, 0x34]);
    head.setUint32(4, entries.length, true);
    head.setUint32(8, offset, true);
    head.setUint32(12, dir.length, true);
    let at = HEADER;
    for (const e of entries) { out.set(e.z, at); at += e.z.length; }
    out.set(z, at);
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
    'ï': 'i', '←': '<-', '→': '->',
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
      else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0); // full-width letters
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
  // 18 English lines are wider in our font. Every dialogue box has two lines, so in such a box the line break is
  // moved. Rule: every word and their order stay exactly as the translators wrote them; a box whose text cannot fit
  // that way is left alone. The box and its black background stay as the game draws them.
  // Widths: MS Gothic of our Wine image (Noto Sans CJK JP), height 30, bold, for the characters 0x20 to 0x7e, read
  // with GetTextExtentPoint32 inside the emulator.
  const LINE_PIXELS = 512; // letter widths; the last pixels of a letter are empty
  const CHAR_PIXELS = [
    6, 8, 11, 13, 13, 20, 15, 7, 8, 8, 11, 13, 7, 8, 7, 9, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 7, 7, 13, 13, 13, 11,
    21, 14, 15, 14, 15, 13, 13, 15, 16, 7, 12, 15, 12, 18, 16, 17, 14, 17, 14, 14, 14, 16, 13, 19, 13, 12, 14, 8, 9, 8, 13, 13,
    14, 13, 14, 12, 14, 13, 8, 13, 14, 7, 7, 13, 7, 20, 14, 14, 14, 14, 9, 11, 9, 14, 12, 18, 11, 12, 11, 8, 7, 8, 13,
  ];
  const linePixels = (text, fontHeight = 30) => {
    let sum = 0;
    for (let i = 0; i < text.length; i++) sum += CHAR_PIXELS[text.charCodeAt(i) - 32] || 13;
    return fontHeight === 30 ? sum : Math.ceil((sum * fontHeight) / 30);
  };
  // The games print every line into a buffer of 64 bytes, so a longer one would break the game.
  const LINE_BYTES = 63;
  const TH06_TEXT = { pixels: LINE_PIXELS, fontHeight: 30, screen: 8 };
  function fitLines(lines, stats, text = TH06_TEXT) {
    const tooWide = (t) => linePixels(t, text.fontHeight) > text.pixels || t.length > LINE_BYTES;
    if (!Array.isArray(lines) || lines.length > 2 || lines.some((l) => typeof l !== 'string' || l[0] === '|')) return lines;
    const texts = lines.map((l) => toGameText(l, newStats()));
    if (!texts.some(tooWide)) return lines;
    const words = texts.join(' ').split(' ').filter(Boolean);
    let best = null;
    for (let cut = 1; cut < words.length; cut++) {
      const pair = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
      if (pair.some(tooWide)) continue;
      const widest = Math.max(linePixels(pair[0]), linePixels(pair[1]));
      const sentence = /[.?!]["')]*$/.test(pair[0]) ? 0 : 1; // a break after a sentence reads best, else equal halves
      if (!best || sentence < best.sentence || (sentence === best.sentence && widest < best.widest)) best = { pair, widest, sentence };
    }
    if (best) { stats.linesFitted++; return best.pair; }
    stats.linesTooWide++;
    return lines;
  }

  // ----------------------------------------------------------- msg (th06) --
  // Entry layout: u16 time, u8 type, u8 length, data[length].
  // Header: u32 entry_count, then entry_count u32 offsets, then the commands.
  const MSG_OPS = { 3: { type: null }, 8: { type: 'h1' } }; // both are "hard lines"

  function patchMsg(msg, patch, stats, text) {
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
      let out = toGameText(line, stats);
      if (out.length > LINE_BYTES) { out = out.slice(0, LINE_BYTES); stats.linesCut++; }
      return out.replace(/%/g, '%%'); // the games use the line as a printf format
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
        st.diffLines = op.type ? v : fitLines(v, stats, text); // titles (h1) are short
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

  // Bytes of the longest dialogue line the game itself has. Its Japanese letters are twice as wide as they are
  // long in bytes, so this says how much of a line is certain to be seen.
  function longestLine(msg) {
    const dv = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
    const count = dv.getUint32(0, true);
    let longest = 0;
    for (let pos = 4 + count * 4; pos + 4 <= msg.length; pos += 4 + msg[pos + 3]) {
      if (msg[pos + 2] !== 3) continue;
      let n = 0;
      while (n < msg[pos + 3] - 4 && msg[pos + 8 + n]) n++;
      longest = Math.max(longest, n);
    }
    return longest;
  }

  // ------------------------------------------------------ ending (*.end) ---
  // The games draw an ending line as two pieces of 32 letters, the second at a fixed place. Japanese letters all have
  // the same width, English ones do not, so there is a gap between the pieces. Spaces put that gap between two words,
  // and a line of more than 64 letters goes on in the next line. The words and their order stay as they are.
  const END_PIECE = 32;
  function endingLines(text) {
    const out = [];
    let line = null;
    for (const word of text.replace(/\s+$/, '').split(' ')) {
      let next = line === null ? word : `${line} ${word}`;
      if (line && line.length < END_PIECE && next.length > END_PIECE) next = line.padEnd(END_PIECE) + word;
      if (line && next.length > END_PIECE * 2) { out.push(line); next = word; }
      line = next;
    }
    out.push(line);
    return out.map((l) => (l.length % 2 ? `${l} ` : l)); // read in pairs, so an odd line would swallow its end mark
  }

  // Text file, each line is "text\0\n". Lines starting with '@' are script
  // commands. Patch keys are line numbers.
  // `screen` is how many lines the game has room for before the next "@r" (wait, then clear the text). One more line
  // would be written over other memory, so where the English text needs more, an "@r" of the game is repeated.
  function patchEnd(file, patch, stats, text) {
    const size = file.length;
    const isAt = (p) => file[p] === 0x40 && (p === 0 || (file[p - 1] & 0x80) === 0);
    const out = []; // { lines: [bytes, ...] } a box of text, or { command: bytes }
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
            out.push({ lines: [file.slice(p, p + len)] });
            p += len + 2;
            lc++;
          }
          continue;
        }
        used.add(String(lc));
        const box = [];
        for (const l of lines) {
          if (typeof l !== 'string') continue;
          const pieces = endingLines(toGameText(l, stats));
          stats.linesAdded += pieces.length - 1;
          for (const piece of pieces) box.push(asciiBytes(piece.replace(/%/g, '%%')));
          stats.linesReplaced++;
        }
        out.push({ lines: box });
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
        out.push({ command: file.slice(p, q) });
        p = q;
        lc++;
      }
    }
    for (const k of Object.keys(patch)) {
      if (k[0] === '#') continue;
      stats.keysTotal++;
      if (!used.has(k)) stats.keysUnused.push(k);
    }
    const clears = (item) => Boolean(item.command) && item.command[1] === 0x72; // 'r'
    const screen = (text && text.screen) || 8;
    const parts = [];
    let count = 0;
    out.forEach((item, at) => {
      if (item.command) {
        parts.push(item.command);
        if (clears(item)) count = 0;
        return;
      }
      const again = out.slice(at).find(clears) || out.find(clears);
      const breakHere = () => { if (again) { parts.push(again.command); stats.screensAdded++; count = 0; } };
      if (count && count + item.lines.length > screen) breakHere();
      for (const line of item.lines) {
        if (count >= screen) breakHere();
        parts.push(line, new Uint8Array([0, 0x0a]));
        count++;
      }
    });
    const res = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let w = 0;
    for (const part of parts) { res.set(part, w); w += part.length; }
    return res;
  }

  // The most lines an ending of the game itself has on one screen.
  function endScreen(file) {
    let most = 0;
    let count = 0;
    for (let p = 0; p < file.length;) {
      const command = file[p] === 0x40;
      if (command) { if (file[p + 1] === 0x72) count = 0; } else most = Math.max(most, ++count);
      while (p < file.length && file[p] !== 0x0a) p++;
      p++;
    }
    return most;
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

  // -------------------------------------------------------- anm (th07) ---
  // In TH07 the pictures are inside the sprite files: an .anm is a chain of entries, and each entry has a header with
  // the name of its picture, a list of sprites (rectangles) and the picture itself ("THTX") in one of a few formats.
  // As in thcrap, only the sprites are replaced, each one whole or blended over the original.
  const THTX_BYTES = { 1: 4, 3: 2, 5: 2 }; // BGRA8888, RGB565, ARGB4444

  function toThtx(img, format) {
    const out = new Uint8Array(img.width * img.height * THTX_BYTES[format]);
    for (let s = 0, d = 0; s < img.rgba.length; s += 4) {
      const r = img.rgba[s], g = img.rgba[s + 1], b = img.rgba[s + 2], a = img.rgba[s + 3];
      if (format === 1) { out[d++] = b; out[d++] = g; out[d++] = r; out[d++] = a; }
      else if (format === 5) { out[d++] = (g & 0xf0) | (b >> 4); out[d++] = (a & 0xf0) | (r >> 4); }
      else { const v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3); out[d++] = v & 255; out[d++] = v >> 8; }
    }
    return out;
  }

  // 'empty', 'opaque' or 'mixed', judged row by row the way thcrap does it.
  function alphaKind(buf, start, stride, w, h, format) {
    if (format === 3) return 'opaque';
    let kind = null;
    for (let y = 0; y < h; y++) {
      let sum = 0;
      const row = start + y * stride;
      for (let x = 0; x < w; x++) sum += format === 1 ? buf[row + x * 4 + 3] : buf[row + x * 2 + 1] >> 4;
      if (sum === 0 && kind !== 'opaque') kind = 'empty';
      else if (sum === (format === 1 ? 255 : 15) * w && kind !== 'empty') kind = 'opaque';
      else return 'mixed';
    }
    return kind || 'mixed';
  }

  function blendRow(dst, d, src, s, w, format) {
    for (let x = 0; x < w; x++) {
      if (format === 1) {
        const a = src[s + 3];
        for (let c = 0; c < 3; c++) dst[d + c] = (dst[d + c] * (255 - a) + src[s + c] * a) >> 8;
        dst[d + 3] = Math.min(255, dst[d + 3] + a);
        d += 4; s += 4;
      } else {
        const a = src[s + 1] >> 4;
        const mix = (o, n) => (o * (15 - a) + n * a) >> 4;
        const r = mix(dst[d + 1] & 15, src[s + 1] & 15);
        const g = mix(dst[d] >> 4, src[s] >> 4);
        const b = mix(dst[d] & 15, src[s] & 15);
        dst[d + 1] = (Math.min(15, (dst[d + 1] >> 4) + a) << 4) | r;
        dst[d] = (g << 4) | b;
        d += 2; s += 2;
      }
    }
  }

  // The part of a sprite that lies on the picture; a sprite that goes over the edge continues on the other side.
  function spriteRects(x, y, w, h, width, height) {
    if (!width || !height || !w || !h) return [];
    x = Math.trunc(x) % width; y = Math.trunc(y) % height;
    w = Math.min(Math.trunc(w), width); h = Math.min(Math.trunc(h), height);
    const cols = x + w > width ? [[0, x + w - width], [x, width - x]] : [[x, w]];
    const rows = y + h > height ? [[0, y + h - height], [y, height - y]] : [[y, h]];
    return rows.flatMap(([ry, rh]) => cols.map(([rx, rw]) => [rx, ry, rw, rh]));
  }

  // Changes `anm` in place. pictureFor(name) -> { width, height, rgba } or null. Returns the names that were put in.
  function patchAnm(anm, pictureFor) {
    const dv = new DataView(anm.buffer, anm.byteOffset, anm.byteLength);
    const used = [];
    const nameAt = (p) => { let n = ''; while (p < anm.length && anm[p] && n.length < 260) n += String.fromCharCode(anm[p++]); return n; };
    for (let base = 0, entries = 0; base + 64 <= anm.length; entries++) {
      if (entries > 10000) throw new Error('anm: endless chain');
      const u = (i) => dv.getUint32(base + i * 4, true);
      const sprites = u(0);
      const nameOffset = u(7);
      const thtx = u(12) ? base + u(12) : 0;
      const next = u(14);
      const name = nameOffset ? nameAt(base + nameOffset).toLowerCase().replace(/\\/g, '/') : '';
      const picture = thtx && name[0] !== '@' ? pictureFor(name) : null;
      if (picture) {
        if (dv.getUint32(thtx, true) !== 0x58544854) throw new Error('anm: no THTX at ' + name);
        const format = dv.getUint16(thtx + 6, true);
        const width = dv.getUint16(thtx + 8, true);
        const height = dv.getUint16(thtx + 10, true);
        const bpp = THTX_BYTES[format];
        const data = thtx + 16;
        if (!bpp) throw new Error('anm: picture format ' + format + ' in ' + name + ' is not known');
        if (data + width * height * bpp > anm.length || sprites > 100000) throw new Error('anm: ' + name + ' does not fit its file');
        const src = toThtx(picture, format);
        const rects = [];
        if (sprites <= 1) rects.push([0, 0, width, height]);
        else {
          for (let i = 0; i < sprites; i++) {
            const at = base + dv.getUint32(base + 64 + i * 4, true) + 4;
            rects.push(...spriteRects(dv.getFloat32(at, true), dv.getFloat32(at + 4, true), dv.getFloat32(at + 8, true), dv.getFloat32(at + 12, true), width, height));
          }
        }
        for (const [x, y, rw, rh] of rects) {
          if (x >= picture.width || y >= picture.height) continue;
          const w = Math.min(rw, picture.width - x);
          const h = Math.min(rh, picture.height - y);
          const from = (y * picture.width + x) * bpp;
          const to = data + (y * width + x) * bpp;
          if (alphaKind(src, from, picture.width * bpp, w, h, format) === 'empty') continue;
          const blend = format !== 3 && alphaKind(anm, to, width * bpp, w, h, format) === 'opaque';
          for (let r = 0; r < h; r++) {
            const s = from + r * picture.width * bpp;
            const d = to + r * width * bpp;
            if (blend) blendRow(anm, d, src, s, w, format);
            else anm.set(src.subarray(s, s + w * bpp), d);
          }
        }
        used.push(name);
      }
      if (!next) break;
      base += next;
    }
    return used;
  }

  // Widths of the first sprites of the game's text surface (text.anm).
  function textSprites(anm) {
    const dv = new DataView(anm.buffer, anm.byteOffset, anm.byteLength);
    const widths = [];
    for (let i = 0; i < Math.min(dv.getUint32(0, true), 64); i++) widths.push(dv.getFloat32(dv.getUint32(64 + i * 4, true) + 12, true));
    return widths;
  }

  function newStats() {
    return {
      entriesSeen: 0, entriesPatched: 0, linesReplaced: 0, linesAdded: 0,
      linesDropped: 0, linesFitted: 0, linesTooWide: 0, linesCut: 0, screensAdded: 0, replacedChars: 0, keysTotal: 0, keysUnused: [],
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

  // How wide a TH07 dialogue line may be, in the pixels of the font it is drawn with. The longest line of the game
  // itself is certain to be seen whole; its text surface may have a little more room.
  function textRoom(u8, entries, say) {
    const fontHeight = 28;
    let bytes = 0;
    let widths = [];
    let screen = 0;
    for (const e of entries) {
      const key = baseName(e.name);
      try {
        if (/^msg\d*\.dat$/.test(key)) bytes = Math.max(bytes, longestLine(entryData(u8, e)));
        else if (/\.end$/.test(key)) screen = Math.max(screen, endScreen(entryData(u8, e)));
        else if (key === 'text.anm') widths = textSprites(entryData(u8, e));
      } catch (err) { /* only a measurement */ }
    }
    const seen = (bytes * fontHeight) / 2;
    const surface = widths.length > 1 ? Math.min(widths[0], widths[1]) * 2 : 0;
    const pixels = surface >= seen && surface <= seen * 1.25 ? surface : seen || LINE_PIXELS;
    say('dialogue line: ' + pixels + ' pixels (longest line of the game ' + bytes + ' bytes = ' + seen + '; text surface ' + widths.slice(0, 8).join(', ') + '); ending screen: ' + screen + ' lines');
    return { pixels, fontHeight, screen: screen || 8 };
  }

  /*
   * datFiles: { 'archive name': Uint8Array }
   * patches:  { 'msg1.dat': <parsed jdiff object>, 'end00.end': {...}, ... }
   * images:   optional { 'front.png': Uint8Array, 'front.anm': Uint8Array, 'th06logo.jpg': ... }
   *           TH06: PNGs are split into colour + alpha-mask PNGs like thcrap does; other files replace the original as they are.
   *           TH07: names with their folder, as the .anm files have them ('data/title/title02.png').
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
    const inAnm = Object.keys(pics).some((name) => name.includes('/'));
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
      const four = u8.length > 3 && u8[3] === 0x34; // TH07
      const parse = four ? parsePBG4 : parsePBG3;
      const pbg = parse(u8);
      if (!pbg) {
        report.notDat.push(arcName);
        continue;
      }
      const text = four ? textRoom(u8, pbg.entries, say) : TH06_TEXT;
      const checksum = (z) => (four ? 0 : sumBytes(z));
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
            const res = fn(raw, patch, stats, text);
            const z = lzss(res);
            newEntries.push({ name: e.name, size: res.length, extra: checksum(z), z, touched: true, expectCrc: crc32(res) });
            changed = true;
            report.patched.push({ archive: arcName, file: e.name, before: raw.length, after: res.length, stats });
            say('patched ' + arcName + ':' + e.name + ' ' + raw.length + ' -> ' + res.length + ' bytes, ' + stats.linesReplaced + ' lines replaced, ' + stats.linesAdded + ' added, ' + stats.linesDropped + ' dropped, ' + stats.linesFitted + ' boxes re-divided to fit' + (stats.linesTooWide ? ', ' + stats.linesTooWide + ' STILL TOO WIDE' : '') + (stats.linesCut ? ', ' + stats.linesCut + ' CUT at 63 letters' : '') + (stats.screensAdded ? ', ' + stats.screensAdded + ' screens added' : '') + ', unused keys ' + stats.keysUnused.length + '/' + stats.keysTotal);
            continue;
          } catch (err) {
            say('FAILED ' + arcName + ':' + e.name + ': ' + (err && err.message));
          }
        }
        if (four && inAnm && /\.anm$/.test(key)) {
          try {
            const anm = entryData(u8, e);
            const names = patchAnm(anm, (name) => {
              if (!Object.prototype.hasOwnProperty.call(pics, name)) return null;
              decoded[name] ||= decodePng(pics[name]);
              return decoded[name];
            });
            if (names.length) {
              const z = lzss(anm, 12);
              newEntries.push({ name: e.name, size: anm.length, extra: checksum(z), z, touched: true, expectCrc: crc32(anm) });
              changed = true;
              for (const name of names) seenPics.add(name);
              report.images.push({ archive: arcName, file: e.name, kind: 'sprites', after: anm.length });
              say('image ' + arcName + ':' + e.name + ' <- ' + Array.from(new Set(names)).join(', '));
              continue;
            }
          } catch (err) {
            report.imagesFailed.push(e.name);
            say('IMAGE FAILED ' + arcName + ':' + e.name + ': ' + (err && err.message));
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
            newEntries.push({ name: e.name, size: res.bytes.length, extra: checksum(z), z, touched: true, expectCrc: crc32(res.bytes) });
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
        const built = four ? buildPBG4(newEntries) : buildPBG3(newEntries);
        // Self-check: read the new archive back and compare every entry with what we meant to write.
        let good = false;
        try {
          const back = parse(built);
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

  // The archives with a game's text and pictures.
  const ARCHIVES = { th06: /\.dat$/i, th07: /(^|\/)th07\.dat$/i };
  const archiveName = (game) => ARCHIVES[game] || /$^/;
  const isArchive = (head) => head.length > 3 && head[0] === 0x50 && head[1] === 0x42 && head[2] === 0x47 && (head[3] === 0x33 || head[3] === 0x34);

  const api = {
    archiveName, isArchive,
    parsePBG3, parsePBG4, entryData, entryRaw, buildPBG3, buildPBG4, patchAnm, endingLines, fitLines, longestLine, lzss, unlzss, patchMsg, patchEnd,
    applyEnglish, toGameText, stripLayout, newStats, inflateRaw, decodePng, encodeRgbPng, pngSize,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AnyTouhouEnglish = api;
})(typeof self !== 'undefined' ? self : this);
