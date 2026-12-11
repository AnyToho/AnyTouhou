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
  function lzss(input) {
    const n = input.length;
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
        while (cand >= 0 && steps++ < 48) {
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
        st.diffLines = v;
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
  function newStats() {
    return {
      entriesSeen: 0, entriesPatched: 0, linesReplaced: 0, linesAdded: 0,
      linesDropped: 0, replacedChars: 0, keysTotal: 0, keysUnused: [],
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
   * Returns { files: { 'archive name': Uint8Array }, report: {...} }.
   * Only archives that actually changed are returned in `files`.
   */
  function applyEnglish(datFiles, patches, log) {
    const say = log || function () {};
    const wanted = {};
    for (const k of Object.keys(patches)) wanted[k.toLowerCase()] = patches[k];
    const report = { archives: [], patched: [], missing: [], notDat: [] };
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
            say('patched ' + arcName + ':' + e.name + ' ' + raw.length + ' -> ' + res.length + ' bytes, ' + stats.linesReplaced + ' lines replaced, ' + stats.linesAdded + ' added, ' + stats.linesDropped + ' dropped, unused keys ' + stats.keysUnused.length + '/' + stats.keysTotal);
            continue;
          } catch (err) {
            say('FAILED ' + arcName + ':' + e.name + ': ' + (err && err.message));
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
            const again = lzss(data);
            good = data.length === mine.size && again.length > 0;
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
    return { files, report };
  }

  const api = {
    parsePBG3, entryData, entryRaw, buildPBG3, lzss, unlzss, patchMsg, patchEnd,
    applyEnglish, toGameText, stripLayout, newStats,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AnyTouhouEnglish = api;
})(typeof self !== 'undefined' ? self : this);
