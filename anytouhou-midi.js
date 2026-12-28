// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
//
// MIDI music: Wine hands MIDI messages to the engine, the engine (engine-patches/0004) hands them to
// Module.anytouhouMidi, and this file plays them with a synthesizer (midi/anytouhou-midi.c, TinySoundFont) and the
// instruments of TimGM6mb.sf2. The synthesizer runs on the browser's sound thread, so it takes nothing from the game.
// Nothing is loaded before a game sends its first MIDI message.
(() => {
  const VERSION = '20261228i';
  const here = (name) => new URL(`${name}?v=${VERSION}`, document.currentScript ? document.currentScript.src : location.href).href;
  const FILES = { wasm: here('anytouhou-midi.wasm'), font: here('TimGM6mb.sf2') };

  // Reads the instruments away from the page's own thread (a frame would be lost otherwise) and returns the synthesizer's whole memory.
  const workerSource = () => {
    onmessage = async ({ data: { wasm, font, rate } }) => {
      try {
        const [code, bytes] = await Promise.all([wasm, font].map(async (url) => {
          const reply = await fetch(url);
          if (!reply.ok) throw new Error(`${url}: HTTP ${reply.status}`);
          return new Uint8Array(await reply.arrayBuffer());
        }));
        let at = 0, memory;
        const module = await WebAssembly.compile(code);
        const { exports } = await WebAssembly.instantiate(module, { env: {
          read: (to, n) => { const part = bytes.subarray(at, at + n); new Uint8Array(memory.buffer).set(part, to); at += part.length; return part.length; },
          skip: (n) => { if (at + n > bytes.length) return 0; at += n; return 1; },
          pow: Math.pow, log: Math.log, tan: Math.tan,
        } });
        memory = exports.memory;
        const presets = exports.load(rate);
        if (!presets) throw new Error('the instrument file could not be read');
        const image = memory.buffer.slice(0);
        postMessage({ code, image, presets }, [code.buffer, image]);
      } catch (error) { postMessage({ error: String(error && error.message || error) }); }
    };
  };

  const processorSource = () => {
    registerProcessor('anytouhou-midi', class extends AudioWorkletProcessor {
      constructor(options) {
        super();
        const { code, image } = options.processorOptions;
        const instance = new WebAssembly.Instance(new WebAssembly.Module(code), { env: { read: () => 0, skip: () => 0, pow: Math.pow, log: Math.log, tan: Math.tan } });
        const x = this.x = instance.exports;
        const missing = image.byteLength - x.memory.buffer.byteLength;
        if (missing > 0) x.memory.grow(missing / 65536);
        new Uint8Array(x.memory.buffer).set(new Uint8Array(image)); // everything the synthesizer knows is in its memory
        x.rate(sampleRate);
        this.quiet = 0;
        this.port.onmessage = ({ data }) => { for (const m of data) this.take(m); };
        this.port.postMessage('ready');
      }
      take(m) {
        const x = this.x;
        this.quiet = 0;
        if (m[0] !== 0xF0) { x.message(m[0], m[1] || 0, m[2] || 0); return; }
        const is = (...bytes) => bytes.every((b, i) => b < 0 || m[i] === b);
        if (is(0xF0, 0x7E, -1, 0x09)) x.reset(); // General MIDI on or off
        else if (is(0xF0, 0x7F, -1, 0x04, 0x01)) { const v = (m[5] | m[6] << 7) / 16383; x.volume(v * v); } // master volume
        else if (is(0xF0, 0x41, -1, 0x42, 0x12, 0x40, 0x00, 0x7F)) x.reset(); // Roland GS reset
        else if (is(0xF0, 0x43, -1, 0x4C, 0x00, 0x00, 0x7E)) x.reset(); // Yamaha XG on
        else if (is(0xF0, 0x41, -1, 0x42, 0x12, 0x40, 0x00, 0x04)) { const v = m[8] / 127; x.volume(v * v); } // Roland master volume
        else if (is(0xF0, 0x41, -1, 0x42, 0x12, 0x40, -1, 0x15) && (m[6] & 0xF0) === 0x10) { // Roland: a part becomes a drum part
          const part = m[6] & 15; x.drums(part === 0 ? 9 : part < 10 ? part - 1 : part, m[8] ? 1 : 0);
        }
      }
      process(inputs, [output]) {
        const n = output[0].length;
        if (!this.x.voices()) { if (this.quiet > 2) return true; this.quiet++; }
        const at = this.x.render(n) >> 2, heap = new Float32Array(this.x.memory.buffer);
        output[0].set(heap.subarray(at, at + n));
        if (output[1]) output[1].set(heap.subarray(at + n, at + 2 * n));
        return true;
      }
    });
  };
  const blob = (source) => URL.createObjectURL(new Blob([`(${source})();`], { type: 'text/javascript' }));

  // context(): the AudioContext to play on. log(text): the page's log.
  function create({ context, log }) {
    let node = null, starting = false, failed = false, waiting = [], batch = null, count = 0;
    async function start() {
      const since = performance.now(), audio = context();
      const loaded = await new Promise((resolve, reject) => {
        const url = blob(workerSource.toString()), worker = new Worker(url);
        worker.onmessage = ({ data }) => { worker.terminate(); URL.revokeObjectURL(url); data.error ? reject(new Error(data.error)) : resolve(data); };
        worker.onerror = (event) => { worker.terminate(); URL.revokeObjectURL(url); reject(new Error(event.message || 'worker failed')); };
        worker.postMessage({ ...FILES, rate: audio.sampleRate });
      });
      const url = blob(processorSource.toString());
      try { await audio.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const made = new AudioWorkletNode(audio, 'anytouhou-midi', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { code: loaded.code, image: loaded.image } });
      made.onprocessorerror = () => { failed = true; node = null; log('MIDI: the synthesizer stopped with an error, MIDI music is silent from here on.'); };
      made.connect(audio.destination);
      // What came in while the instruments were loading: settings are kept, notes would all sound at once.
      const settings = waiting.filter((m) => (m[0] & 0xF0) !== 0x80 && (m[0] & 0xF0) !== 0x90);
      if (settings.length) made.port.postMessage(settings);
      node = made; waiting = [];
      log(`MIDI: synthesizer ready after ${(performance.now() - since).toFixed(0)} ms, ${loaded.presets} instruments, ${(loaded.image.byteLength / 1048576).toFixed(1)} MB, ${audio.sampleRate} Hz.`);
    }
    function send(message) {
      if (failed) return;
      count++;
      if (!node) {
        if (waiting.length < 20000) waiting.push(message);
        // Resets, "all notes off" and the like are sent by programs that play no music at all: wait for something real.
        if (!starting && ((message[0] & 0xF0) === 0x90 || (message[0] & 0xF0) === 0xC0)) {
          starting = true;
          log('MIDI: the game plays MIDI music, loading the synthesizer and its instruments.');
          start().catch((error) => { failed = true; waiting = []; log(`MIDI: no sound, ${error.message || error}`); });
        }
        return;
      }
      if (!batch) { batch = []; queueMicrotask(() => { const all = batch; batch = null; if (node) node.port.postMessage(all); }); }
      batch.push(message);
    }
    return { send, get count() { return count; }, get ready() { return !!node; } };
  }

  if (typeof window !== 'undefined') window.AnyTouhouMidi = { create };
  if (typeof module !== 'undefined') module.exports = { workerSource, processorSource };
})();
