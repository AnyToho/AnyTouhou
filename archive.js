// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Archive readers. Knows nothing about games, storage or the emulator.
//
// Every reader returns the same shape:
//   { kind, files: [entry], dirs: [path], warnings: [text], validate(signal) }
// and every entry has { path, size, packedSize, method, crc, chunks(options) }.
// A future format only needs another function that returns this shape.
(() => {
  'use strict';
  const Dock = (globalThis.Dock ||= {});

  // Compressed bytes read at a time. A read from a file the user picked can cost tens of milliseconds
  // however small it is (seen on Android: about 70 ms each), so many small reads were the slow part.
  const READ_SIZE = 4 * 1024 * 1024;
  const MAX_DIRECTORY = 256 * 1024 * 1024; // a central directory this big is not a game
  const MAX_RATIO = 1032;              // the most deflate can ever expand

  class ArchiveError extends Error {
    constructor(message, { entry = null, stage = 'validate' } = {}) {
      super(entry ? `${entry}: ${message}` : message);
      this.name = 'ArchiveError';
      this.entry = entry;
      this.stage = stage;
    }
  }

  const checkAbort = (signal) => {
    if (signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');
  };
  const now = () => performance.now();

  // ---------- CRC-32 ----------

  const TABLES = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    TABLES[0][n] = c;
  }
  for (let n = 0; n < 256; n++) {
    for (let t = 1; t < 8; t++) {
      TABLES[t][n] = (TABLES[t - 1][n] >>> 8) ^ TABLES[0][TABLES[t - 1][n] & 255];
    }
  }

  // crc32(bytes) or crc32(nextBytes, previousResult). Eight bytes per step.
  function crc32(bytes, previous = 0) {
    const [t0, t1, t2, t3, t4, t5, t6, t7] = TABLES;
    let c = ~previous;
    let i = 0;
    for (const end = bytes.length - 7; i < end; i += 8) {
      c ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
      c = t7[c & 255] ^ t6[(c >>> 8) & 255] ^ t5[(c >>> 16) & 255] ^ t4[c >>> 24]
        ^ t3[bytes[i + 4]] ^ t2[bytes[i + 5]] ^ t1[bytes[i + 6]] ^ t0[bytes[i + 7]];
    }
    for (; i < bytes.length; i++) c = (c >>> 8) ^ t0[(c ^ bytes[i]) & 255];
    return ~c >>> 0;
  }

  // ---------- Filename encodings ----------

  // Bytes 0x80-0xFF of code page 437, the ZIP default. Browsers have no decoder for it.
  const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»'
    + '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀'
    + 'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

  const decodeCp437 = (bytes) =>
    Array.from(bytes, (b) => (b < 128 ? String.fromCharCode(b) : CP437[b - 128])).join('');

  function tryDecode(bytes, encoding) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }

  // Kana or kanji. Full-width Latin letters alone do not count, because ordinary
  // CP437 accented names often happen to decode into them.
  const JAPANESE = /[ぁ-ヿ㐀-鿿]/;
  const isAscii = (bytes) => bytes.every((b) => b < 128);

  // One choice for all unmarked names in an archive, since one tool wrote them all.
  function chooseLegacyEncoding(rawNames) {
    const names = rawNames.filter((bytes) => !isAscii(bytes));
    if (!names.length) return 'ascii';
    if (names.every((bytes) => tryDecode(bytes, 'utf-8') !== null)) return 'utf-8';
    const japanese = names.map((bytes) => tryDecode(bytes, 'shift_jis'));
    if (japanese.every((text) => text !== null) && japanese.some((text) => JAPANESE.test(text))) {
      return 'shift_jis';
    }
    return 'cp437';
  }

  // Info-ZIP Unicode Path: only valid if its CRC matches the header's own name.
  function unicodePath(extra, rawName) {
    const field = extra.get(0x7075);
    if (!field || field.length < 5 || field[0] !== 1) return null;
    const view = new DataView(field.buffer, field.byteOffset, field.byteLength);
    if (view.getUint32(1, true) !== crc32(rawName)) return null;
    return tryDecode(field.subarray(5), 'utf-8');
  }

  // ---------- Paths ----------

  const encoder = new TextEncoder();

  // Returns a clean relative path with "/" separators, or throws.
  function cleanPath(name) {
    const fail = (why) => { throw new ArchiveError(why, { entry: JSON.stringify(name).slice(1, -1) }); };
    const slashed = name.replace(/\\/g, '/');
    if (/^[A-Za-z]:/.test(slashed)) fail('Windows drive-letter paths are not allowed.');
    if (slashed.startsWith('/')) fail('Absolute paths are not allowed.');
    const parts = slashed.split('/').filter((part) => part !== '' && part !== '.');
    for (const part of parts) {
      if (part === '..') fail('The path tries to leave the game folder ("..").');
      if (/[\u0000-\u001f]/.test(part)) fail('The name contains control characters.');
      if (/[<>:"|?*]/.test(part)) fail('The name contains a character Windows does not allow.');
      if (/[. ]$/.test(part)) fail('Windows does not allow names ending in a dot or space.');
      if (encoder.encode(part).length > 255) fail('The name is too long.');
    }
    return parts.join('/');
  }

  const isJunk = (path) => /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|Thumbs\.db$|\._[^/]*$)/i.test(path);

  // How Windows (and so the game) compares names.
  const foldCase = (path) => path.normalize('NFC').toUpperCase();

  // Removes harmless repeats and rejects names that cannot coexist on Windows.
  function resolveCollisions(files, dirs, warnings) {
    const seen = new Map(); // folded path -> { path, type, entry }
    const claim = (path, type, entry) => {
      const key = foldCase(path);
      const old = seen.get(key);
      if (!old) {
        seen.set(key, { path, type, entry });
        return true;
      }
      if (old.path !== path) {
        throw new ArchiveError(`"${old.path}" and "${path}" are the same name on Windows.`, { entry: path });
      }
      if (old.type !== type) throw new ArchiveError('The same path is both a file and a folder.', { entry: path });
      if (type === 'file') {
        if (old.entry.size !== entry.size || old.entry.crc === null || old.entry.crc !== entry.crc) {
          throw new ArchiveError('The archive has two different files with this name.', { entry: path });
        }
        warnings.push(`Ignored an identical duplicate of ${path}.`);
      }
      return false;
    };
    const claimParents = (path) => {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) claim(parts.slice(0, i).join('/'), 'dir', null);
    };

    const keptDirs = new Set();
    for (const dir of dirs) {
      claimParents(dir);
      claim(dir, 'dir', null);
      keptDirs.add(dir);
    }
    const keptFiles = files.filter((entry) => {
      claimParents(entry.path);
      return claim(entry.path, 'file', entry);
    });
    return { files: keptFiles, dirs: [...keptDirs] };
  }

  // ---------- ZIP ----------

  async function readBytes(blob, start, end, entry = null) {
    if (start < 0 || end > blob.size || end < start) {
      throw new ArchiveError('The archive is truncated or an offset is wrong.', { entry, stage: 'read' });
    }
    let bytes;
    try {
      bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    } catch (error) {
      throw new ArchiveError(`The browser could not read the file (${error.name}: ${error.message}).`, { entry, stage: 'read' });
    }
    if (bytes.length !== end - start) throw new ArchiveError('The file ended early.', { entry, stage: 'read' });
    return bytes;
  }

  const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  function uint64(view, at) {
    const value = view.getUint32(at + 4, true) * 2 ** 32 + view.getUint32(at, true);
    if (!Number.isSafeInteger(value)) throw new ArchiveError('A ZIP64 number is too large.');
    return value;
  }

  function parseExtra(bytes) {
    const fields = new Map();
    const view = viewOf(bytes);
    for (let at = 0; at + 4 <= bytes.length;) {
      const id = view.getUint16(at, true);
      const length = view.getUint16(at + 2, true);
      if (at + 4 + length > bytes.length) break; // some tools pad this area
      fields.set(id, bytes.subarray(at + 4, at + 4 + length));
      at += 4 + length;
    }
    return fields;
  }

  // Finds the central directory, using the ZIP64 records when there are any.
  async function locateDirectory(blob) {
    if (blob.size < 22) throw new ArchiveError('This is too small to be a zip file.');
    const tailStart = Math.max(0, blob.size - (65535 + 22));
    const tail = await readBytes(blob, tailStart, blob.size);
    const view = viewOf(tail);
    let at = tail.length - 22;
    // The comment length must reach exactly to the end of the file.
    while (at >= 0 && !(view.getUint32(at, true) === 0x06054b50
        && at + 22 + view.getUint16(at + 20, true) === tail.length)) at--;
    if (at < 0) throw new ArchiveError('No zip end record was found. The file is not a zip, or it is truncated.');

    const eocd = tailStart + at;
    let disk = view.getUint16(at + 4, true);
    let directoryDisk = view.getUint16(at + 6, true);
    let count = view.getUint16(at + 10, true);
    let size = view.getUint32(at + 12, true);
    let offset = view.getUint32(at + 16, true);
    let directoryEnd = eocd;
    let zip64 = false;

    if (eocd >= 20) {
      const locator = await readBytes(blob, eocd - 20, eocd);
      const l = viewOf(locator);
      if (l.getUint32(0, true) === 0x07064b50) {
        if (l.getUint32(16, true) > 1) throw new ArchiveError('Multi-part zip files are not supported.');
        // The recorded position is wrong if data was added in front, so try both.
        let recordAt = uint64(l, 8);
        const isRecord = async (position) => position >= 0 && position + 56 <= eocd - 20
          && viewOf(await readBytes(blob, position, position + 4)).getUint32(0, true) === 0x06064b50;
        if (!(await isRecord(recordAt))) recordAt = eocd - 20 - 56;
        if (!(await isRecord(recordAt))) throw new ArchiveError('The ZIP64 end record is missing or damaged.');
        const record = viewOf(await readBytes(blob, recordAt, recordAt + 56));
        disk = record.getUint32(16, true);
        directoryDisk = record.getUint32(20, true);
        count = uint64(record, 32);
        size = uint64(record, 40);
        offset = uint64(record, 48);
        directoryEnd = recordAt;
        zip64 = true;
      }
    }
    if (!zip64 && (size === 0xffffffff || offset === 0xffffffff)) {
      throw new ArchiveError('The zip says it needs ZIP64 records, but has none.');
    }
    if (disk !== 0 || directoryDisk !== 0) throw new ArchiveError('Multi-part zip files are not supported.');

    const shift = directoryEnd - size - offset; // non-zero if data was prepended
    if (shift < 0 || size > MAX_DIRECTORY || count * 46 > size) {
      throw new ArchiveError('The zip directory has impossible sizes. The archive is damaged.');
    }
    return { count, size, start: offset + shift, shift, zip64 };
  }

  async function openZip(blob, { signal } = {}) {
    const where = await locateDirectory(blob);
    const directory = await readBytes(blob, where.start, where.start + where.size);
    const view = viewOf(directory);
    const records = [];
    let at = 0;
    for (let i = 0; i < where.count; i++) {
      if (i % 500 === 0) checkAbort(signal);
      if (at + 46 > directory.length || view.getUint32(at, true) !== 0x02014b50) {
        throw new ArchiveError(`Central directory record ${i + 1} of ${where.count} is damaged.`);
      }
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const next = at + 46 + nameLength + extraLength + view.getUint16(at + 32, true);
      if (next > directory.length) throw new ArchiveError(`Central directory record ${i + 1} is truncated.`);
      records.push({
        madeBy: view.getUint8(at + 5),
        flags: view.getUint16(at + 8, true),
        method: view.getUint16(at + 10, true),
        crc: view.getUint32(at + 16, true),
        packedSize: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        diskStart: view.getUint16(at + 34, true),
        attributes: view.getUint32(at + 38, true),
        headerOffset: view.getUint32(at + 42, true),
        rawName: directory.slice(at + 46, at + 46 + nameLength),
        extra: parseExtra(directory.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength)),
      });
      at = next;
    }
    if (at !== directory.length) throw new ArchiveError('The zip directory does not match its record count.');

    const legacy = chooseLegacyEncoding(records
      .filter((r) => !(r.flags & 0x800) && !unicodePath(r.extra, r.rawName))
      .map((r) => r.rawName));

    const warnings = [];
    const files = [];
    const dirs = [];
    for (const record of records) {
      let name = unicodePath(record.extra, record.rawName);
      if (name === null && (record.flags & 0x800)) {
        name = tryDecode(record.rawName, 'utf-8');
        if (name === null) {
          throw new ArchiveError('A name is marked as UTF-8 but is not valid UTF-8.', { entry: decodeCp437(record.rawName) });
        }
      }
      if (name === null) {
        name = legacy === 'cp437' ? decodeCp437(record.rawName)
          : new TextDecoder(legacy === 'shift_jis' ? 'shift_jis' : 'utf-8').decode(record.rawName);
      }

      // ZIP64: only the fields that overflowed are present, in this fixed order.
      const big = record.extra.get(0x0001);
      let used = 0;
      const wide = () => {
        if (!big || used + 8 > big.length) throw new ArchiveError('ZIP64 size information is missing.', { entry: name });
        const value = uint64(viewOf(big), used);
        used += 8;
        return value;
      };
      if (record.size === 0xffffffff) record.size = wide();
      if (record.packedSize === 0xffffffff) record.packedSize = wide();
      if (record.headerOffset === 0xffffffff) record.headerOffset = wide();
      if (record.diskStart !== 0 && record.diskStart !== 0xffff) {
        throw new ArchiveError('Multi-part zip files are not supported.', { entry: name });
      }
      record.headerOffset += where.shift;

      const isDir = /[\\/]$/.test(name);
      if (isJunk(name.replace(/\\/g, '/'))) continue;
      const path = cleanPath(name);
      const unixType = record.madeBy === 3 ? (record.attributes >>> 16) & 0xf000 : 0;
      if (unixType === 0xa000) {
        warnings.push(`Skipped a symbolic link: ${path}`);
        continue;
      }
      if (!path) continue;
      if (isDir) {
        if (record.size !== 0) throw new ArchiveError('A folder entry contains data.', { entry: path });
        dirs.push(path);
        continue;
      }
      files.push(zipEntry(blob, path, record));
    }

    const resolved = resolveCollisions(files, dirs, warnings);
    return {
      kind: 'zip',
      zip64: where.zip64,
      nameEncoding: legacy,
      warnings,
      ...resolved,
      // Checks every local header and data range before anything is extracted.
      async validate(options = {}) {
        const ranges = [];
        for (const [index, entry] of resolved.files.entries()) {
          checkAbort(options.signal);
          options.onProgress?.(index, resolved.files.length, entry.path);
          await entry.prepare(where.start);
          ranges.push(entry.range);
        }
        ranges.sort((a, b) => a.start - b.start);
        for (let i = 1; i < ranges.length; i++) {
          if (ranges[i].start < ranges[i - 1].end) {
            throw new ArchiveError('Its data overlaps another entry. The zip is damaged or malicious.', { entry: ranges[i].path });
          }
        }
      },
    };
  }

  function zipEntry(blob, path, record) {
    return {
      path,
      size: record.size,
      packedSize: record.packedSize,
      method: record.method,
      crc: record.crc,
      range: null,

      async prepare(directoryStart) {
        if (record.flags & 0x2041) throw new ArchiveError('Password-protected or encrypted entries are not supported.', { entry: path });
        if (record.method !== 0 && record.method !== 8) {
          const names = { 1: 'Shrink', 6: 'Implode', 9: 'Deflate64', 12: 'BZip2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 98: 'PPMd', 99: 'AES encryption' };
          throw new ArchiveError(`Unsupported compression: ${names[record.method] || 'unknown'} (method ${record.method}). `
            + 'Make the zip again with normal (Deflate) compression.', { entry: path });
        }
        if (record.method === 0 && record.size !== record.packedSize) {
          throw new ArchiveError('A stored entry has two different sizes.', { entry: path });
        }
        if (record.method === 8 && record.size > record.packedSize * MAX_RATIO + 1024) {
          throw new ArchiveError('The declared size is impossible for its compressed size.', { entry: path });
        }
        if (record.method === 8 && !globalThis.DecompressionStream) {
          throw new ArchiveError('This browser cannot unzip (no DecompressionStream). Update it, or choose an extracted folder.', { entry: path });
        }
        // One read for the fixed header and the name: every read has a delay, and this runs once per file.
        const head = await readBytes(blob, record.headerOffset, record.headerOffset + 30 + record.rawName.length, path);
        const header = head.subarray(0, 30);
        const view = viewOf(header);
        if (view.getUint32(0, true) !== 0x04034b50) throw new ArchiveError('Its local header is missing or damaged.', { entry: path });
        if (view.getUint16(8, true) !== record.method) throw new ArchiveError('The two zip headers disagree about compression.', { entry: path });
        const nameLength = view.getUint16(26, true);
        const nameStart = record.headerOffset + 30;
        const localName = nameLength === record.rawName.length ? head.subarray(30) : new Uint8Array(0);
        if (localName.length !== record.rawName.length || localName.some((b, i) => b !== record.rawName[i])) {
          throw new ArchiveError('The two zip headers disagree about the name.', { entry: path });
        }
        const dataStart = nameStart + nameLength + view.getUint16(28, true);
        const dataEnd = dataStart + record.packedSize;
        if (dataEnd > directoryStart) throw new ArchiveError('Its data runs past the end. The zip is truncated or damaged.', { entry: path });
        this.dataStart = dataStart;
        this.range = { path, start: record.headerOffset, end: dataEnd };
      },

      // Yields the file piece by piece. Size and CRC are checked before it finishes.
      async *chunks({ signal, timing = {} } = {}) {
        if (!this.range) throw new ArchiveError('Entry was not validated.', { entry: path });
        let position = this.dataStart;
        const end = position + this.packedSize;
        let readError = null;
        let ahead = null; // the next read, started while the current piece is being unpacked
        const startRead = (from) => {
          if (from >= end) return null;
          const stop = Math.min(end, from + READ_SIZE);
          const promise = readBytes(blob, from, stop, path);
          promise.catch(() => {}); // a failure is reported when the read is used
          return { promise, stop };
        };
        const readNext = async () => {
          const started = now();
          try {
            const current = ahead || startRead(position);
            ahead = null;
            const bytes = await current.promise;
            position = current.stop;
            ahead = startRead(position);
            return bytes;
          } catch (error) {
            readError = error;
            throw error;
          } finally {
            timing.read = (timing.read || 0) + now() - started;
          }
        };

        let total = 0;
        let crc = 0;
        const account = (bytes) => {
          total += bytes.length;
          if (total > this.size) throw new ArchiveError('It unpacks to more than its declared size.', { entry: path, stage: 'decompress' });
          const started = now();
          crc = crc32(bytes, crc);
          timing.check = (timing.check || 0) + now() - started;
        };

        if (this.method === 0) {
          while (position < end) {
            checkAbort(signal);
            const bytes = await readNext();
            account(bytes);
            yield bytes;
          }
        } else {
          const source = new ReadableStream({
            async pull(controller) {
              if (position >= end) controller.close();
              else controller.enqueue(await readNext());
            },
          });
          const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
          let finished = false;
          try {
            for (;;) {
              checkAbort(signal);
              const started = now();
              let step;
              try {
                step = await reader.read();
              } catch (error) {
                if (readError) throw readError;
                throw new ArchiveError(`The compressed data is damaged or truncated (${error.message}).`, { entry: path, stage: 'decompress' });
              }
              // Includes time spent waiting for reads, which "read" also counts.
              timing.decompressWait = (timing.decompressWait || 0) + now() - started;
              if (step.done) break;
              account(step.value);
              yield step.value;
            }
            finished = true;
          } finally {
            if (!finished) reader.cancel().catch(() => {});
          }
        }

        if (total !== this.size) {
          throw new ArchiveError(`Wrong size after unpacking: expected ${this.size} bytes, got ${total}.`, { entry: path, stage: 'verify' });
        }
        if (crc !== this.crc) throw new ArchiveError('CRC-32 check failed. The file is corrupted.', { entry: path, stage: 'verify' });
      },
    };
  }

  // ---------- Already-extracted folder ----------

  // items: [{ file: File, path: 'relative/path' }]. Pickers do not list empty folders.
  async function openFolder(items) {
    const warnings = [];
    const files = [];
    for (const { file, path: rawPath } of items) {
      if (isJunk(rawPath)) continue;
      const path = cleanPath(rawPath);
      files.push({
        path,
        size: file.size,
        packedSize: file.size,
        method: null,
        crc: null, // computed while copying
        async *chunks({ signal, timing = {} } = {}) {
          for (let at = 0; at < file.size; at += READ_SIZE) {
            checkAbort(signal);
            const started = now();
            const bytes = await readBytes(file, at, Math.min(file.size, at + READ_SIZE), path);
            timing.read = (timing.read || 0) + now() - started;
            yield bytes;
          }
        },
      });
    }
    return { kind: 'folder', warnings, ...resolveCollisions(files, [], warnings), async validate() {} };
  }

  Dock.archive = { openZip, openFolder, crc32, cleanPath, chooseLegacyEncoding, decodeCp437, ArchiveError };
})();
