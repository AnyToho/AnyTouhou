// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// The synthesizer of anytouhou-midi.js: TinySoundFont (tsf.h, MIT) compiled to a small WebAssembly file without a C library.
typedef unsigned long size_t;
__attribute__((import_name("read"))) int js_read(void* to, unsigned bytes); // the next bytes of the SoundFont file
__attribute__((import_name("skip"))) int js_skip(unsigned bytes);
__attribute__((import_name("pow"))) double js_pow(double, double);
__attribute__((import_name("log"))) double js_log(double);
__attribute__((import_name("tan"))) double js_tan(double);
extern unsigned char __heap_base;
_Static_assert(sizeof(long) == 4, "wasm32");
// Blocks carry their size in front. Freed memory is reused only if it is the last block or is big enough for the next request.
typedef struct Block { unsigned size; struct Block* next; unsigned pad[2]; double data[]; } Block; // 16 bytes in front of the data
static unsigned char* top; static Block* freed;
static int mem_room(unsigned char* end) {
	unsigned have = __builtin_wasm_memory_size(0) * 65536u;
	return (unsigned long)end <= have || __builtin_wasm_memory_grow(0, ((unsigned long)end - have + 65535) / 65536) != (size_t)-1;
}
static void* mem_alloc(unsigned n) {
	n = (n + 15) & ~15u;
	for (Block** p = &freed; *p; p = &(*p)->next) if ((*p)->size >= n && (*p)->size <= n * 2 + 64) { Block* b = *p; *p = b->next; return b->data; }
	if (!top) top = (unsigned char*)(((unsigned long)&__heap_base + 15) & ~15ul);
	Block* b = (Block*)top; unsigned char* end = top + 16 + n;
	if (!mem_room(end)) return 0;
	b->size = n; top = end; return b->data;
}
static void mem_free(void* p) { if (!p) return; Block* b = (Block*)((char*)p - 16); if ((unsigned char*)p + b->size == top) { top = (unsigned char*)b; return; } b->next = freed; freed = b; }
void* memcpy(void* d, const void* s, size_t n) { unsigned char* a = d; const unsigned char* b = s; while (n >= 4) { *(unsigned*)a = *(const unsigned*)b; a += 4; b += 4; n -= 4; } while (n--) *a++ = *b++; return d; }
void* memset(void* d, int c, size_t n) { unsigned char* a = d; unsigned v = (unsigned char)c * 0x01010101u; while (n >= 4) { *(unsigned*)a = v; a += 4; n -= 4; } while (n--) *a++ = (unsigned char)c; return d; }
static void* mem_realloc(void* p, unsigned n) {
	if (!p) return mem_alloc(n);
	Block* b = (Block*)((char*)p - 16);
	if (n <= b->size) return p; // never shrinks: nothing here asks for a lot less
	if ((unsigned char*)p + b->size == top) { // the last block grows in place
		n = (n + 15) & ~15u; if (!mem_room((unsigned char*)p + n)) return 0;
		b->size = n; top = (unsigned char*)p + n; return p;
	}
	void* q = mem_alloc(n); if (!q) return 0; memcpy(q, p, b->size); mem_free(p); return q;
}
#define TSF_NO_STDIO
#define TSF_MALLOC mem_alloc
#define TSF_REALLOC mem_realloc
#define TSF_FREE mem_free
#define TSF_MEMCPY memcpy
#define TSF_MEMSET memset
#define TSF_POW js_pow
#define TSF_POWF(a, b) (float)js_pow(a, b)
#define TSF_EXPF(a) (float)js_pow(2.718281828459045, a)
#define TSF_LOG js_log
#define TSF_TAN js_tan
#define TSF_LOG10(a) (js_log(a) * 0.4342944819032518)
#define TSF_SQRT __builtin_sqrt
#define TSF_SQRTF __builtin_sqrtf
#define TSF_IMPLEMENTATION
#include "tsf.h"

#define EXPORT(n) __attribute__((export_name(n)))
#define VOICES 96
static tsf* synth; static float out[2][128]; static float master = 1; static int gsDrums = 1 << 9;
static int streamRead(void* d, void* p, unsigned n) { return js_read(p, n); }
static int streamSkip(void* d, unsigned n) { return js_skip(n); }

EXPORT("reset") void reset(void) {
	tsf_reset(synth); master = 1; gsDrums = 1 << 9; tsf_set_volume(synth, 1);
	for (int c = 0; c < 16; c++) { tsf_channel_set_bank(synth, c, 0); tsf_channel_set_presetnumber(synth, c, 0, c == 9); tsf_channel_midi_control(synth, c, 121, 0); }
}
EXPORT("load") int load(int rate) {
	struct tsf_stream s = { 0, streamRead, streamSkip };
	synth = tsf_load(&s); if (!synth) return 0;
	tsf_set_output(synth, TSF_STEREO_UNWEAVED, rate, 0); tsf_set_max_voices(synth, VOICES); reset();
	return tsf_get_presetcount(synth);
}
// The memory is made in a worker and copied to the sound thread, which may run at another rate.
EXPORT("rate") void setRate(int rate) { tsf_set_output(synth, TSF_STEREO_UNWEAVED, rate, 0); }
EXPORT("message") void message(int a, int b, int c) {
	int ch = a & 15;
	switch (a & 0xF0) {
	case 0x80: tsf_channel_note_off(synth, ch, b); break;
	case 0x90: if (c) tsf_channel_note_on(synth, ch, b, c / 127.0f); else tsf_channel_note_off(synth, ch, b); break;
	case 0xB0: tsf_channel_midi_control(synth, ch, b, c); break;
	case 0xC0: tsf_channel_set_presetnumber(synth, ch, b, gsDrums >> ch & 1); break;
	case 0xE0: tsf_channel_set_pitchwheel(synth, ch, b | c << 7); break;
	case 0xF0: if (a == 0xFF) reset(); break;
	}
}
EXPORT("volume") void volume(float v) { master = v; tsf_set_volume(synth, v); }
EXPORT("drums") void drums(int ch, int on) { gsDrums = on ? gsDrums | 1 << ch : gsDrums & ~(1 << ch); tsf_channel_set_presetnumber(synth, ch, 0, on); }
EXPORT("voices") int voices(void) { return tsf_active_voice_count(synth); }
EXPORT("render") float* render(int frames) { tsf_render_float(synth, out[0], frames, 0); return out[0]; } // left, then right, `frames` each
