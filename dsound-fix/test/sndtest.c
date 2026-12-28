// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// Sound test: plays like Touhou 6 (a looping silent buffer, 44.1 kHz stereo music, 22.05 kHz mono effects) while the main
// thread counts how much work it gets done, which shows what the sound costs. The tones are pure, so a recording can be checked.
#include "common.h"
typedef struct { u32 style; void* proc; s32 a, b; HANDLE inst, icon, cursor, brush; const char* menu; const char* cls; } WNDCLASSA;
typedef struct { HANDLE hwnd; u32 msg, w, l, time; s32 x, y; } MSG;
__declspec(dllimport) u32 WINAPI RegisterClassA(const WNDCLASSA*);
__declspec(dllimport) HANDLE WINAPI CreateWindowExA(u32, const char*, const char*, u32, s32, s32, s32, s32, HANDLE, HANDLE, HANDLE, void*);
__declspec(dllimport) int WINAPI ShowWindow(HANDLE, s32);
__declspec(dllimport) int WINAPI PeekMessageA(MSG*, HANDLE, u32, u32, u32);
__declspec(dllimport) s32 WINAPI DispatchMessageA(const MSG*);
__declspec(dllimport) s32 WINAPI DefWindowProcA(HANDLE, u32, u32, s32);
__declspec(dllimport) s32 WINAPI DirectSoundCreate(void*, void**, void*);
typedef s32 HR;
#define V(o, i) ((*(void***)(o))[i])
typedef HR (WINAPI *F1)(void*); typedef HR (WINAPI *F2)(void*, u32); typedef HR (WINAPI *F3)(void*, u32, u32);
typedef HR (WINAPI *F4)(void*, u32, u32, u32); typedef HR (WINAPI *F5)(void*, u32, u32, u32, u32); typedef HR (WINAPI *F8)(void*, u32, u32, u32, u32, u32, u32, u32);
static s32 WINAPI wndProc(HANDLE h, u32 m, u32 w, s32 l) { return DefWindowProcA(h, m, w, l); }
static void fail(const char* what, HR hr) { ps("[bench] FAILED "); ps(what); ps(" hr="); pu((u32)hr); nl(); Sleep(3000); ExitProcess(1); }
#pragma pack(push, 1)
typedef struct { unsigned short tag, ch; u32 rate, avg; unsigned short align, bits, cb; } WFX;
#pragma pack(pop)
typedef struct { u32 size, flags, bytes, res; WFX* fmt; u32 guid[4]; } DESC;
static void* ds;
static void setfmt(WFX* f, u32 rate, u32 ch) { f->tag = 1; f->ch = ch; f->rate = rate; f->bits = 16; f->align = ch * 2; f->avg = rate * f->align; f->cb = 0; }
// freq in Hz has to fit the buffer length a whole number of times, so that the loop has no click
static void* mk(u32 rate, u32 ch, u32 frames, const u32* hz, s32 amp) {
  WFX f; setfmt(&f, rate, ch); DESC d; memset(&d, 0, sizeof d); d.size = sizeof d; d.flags = 0x80E8; d.bytes = frames * f.align; d.fmt = &f; void* b = 0;
  HR hr = ((F4)V(ds, 3))(ds, (u32)&d, (u32)&b, 0); if (hr) fail("CreateSoundBuffer", hr);
  short* p; u32 n; void* p2; u32 n2; hr = ((F8)V(b, 11))(b, 0, 0, (u32)&p, (u32)&n, (u32)&p2, (u32)&n2, 2); if (hr) fail("Lock", hr);
  for (u32 c = 0; c < ch; c++) {
    double w = 6.283185307179586 * hz[c] / rate, s1, c1 = 1, t = w, x2 = w * w, s = 0, co = 1; u32 i;
    for (s1 = w, i = 1; i < 12; i++) { t *= -x2 / ((2 * i) * (2 * i + 1)); s1 += t; }
    for (t = 1, i = 1; i < 12; i++) { t *= -x2 / ((2 * i - 1) * (2 * i)); c1 += t; }
    for (i = 0; i < frames; i++) { double v = s * amp; p[i * ch + c] = (short)(s32)(v < 0 ? v - 0.5 : v + 0.5); double ns = s * c1 + co * s1; co = co * c1 - s * s1; s = ns; }
  }
  ((F5)V(b, 19))(b, (u32)p, n, 0, 0); return b;
}
static void play(void* b) { HR hr = ((F4)V(b, 12))(b, 0, 0, 1); if (hr) fail("Play", hr); }
static volatile u32 sink;
void start(void) {
  initClock();
  WNDCLASSA wc; memset(&wc, 0, sizeof wc); wc.proc = (void*)wndProc; wc.inst = GetModuleHandleA(0); wc.cls = "snd"; RegisterClassA(&wc);
  HANDLE hwnd = CreateWindowExA(0, "snd", "snd", 0x10CF0000u, 0, 0, 640, 480, 0, 0, wc.inst, 0); if (!hwnd) fail("CreateWindowExA", 0); ShowWindow(hwnd, 5);
  HR hr = DirectSoundCreate(0, &ds, 0); if (hr) fail("DirectSoundCreate", hr);
  hr = ((F3)V(ds, 6))(ds, (u32)hwnd, 2); if (hr) fail("SetCooperativeLevel", hr);
  DESC d; memset(&d, 0, sizeof d); d.size = sizeof d; d.flags = 1; void* prim = 0; hr = ((F4)V(ds, 3))(ds, (u32)&d, (u32)&prim, 0); if (hr) fail("primary", hr);
  WFX f; setfmt(&f, 44100, 2); hr = ((F2)V(prim, 14))(prim, (u32)&f); ps("[bench] SetFormat hr="); pu((u32)hr); nl();
#if MODE & 1
  { u32 z[2] = { 0, 0 }; play(mk(44100, 2, 0x2000, z, 0)); }
#endif
#if MODE & 2
  { u32 z[2] = { 1000, 3000 }; play(mk(44100, 2, 44100, z, 8000)); }
#endif
#if MODE & 4
  { u32 a[1] = { 500 }, b[1] = { 1500 }, c[1] = { 2000 }; void* e = mk(22050, 1, 22050, a, 6000); ((F2)V(e, 15))(e, (u32)-600); play(e);
    e = mk(22050, 1, 22050, b, 6000); ((F2)V(e, 15))(e, (u32)-1000); ((F2)V(e, 16))(e, (u32)-500); play(e); e = mk(22050, 1, 22050, c, 5000); ((F2)V(e, 16))(e, 800); play(e); }
#endif
  MSG m; double t0 = nowMs(), last = t0; u32 units = 0, x = 1;
  while (last - t0 < 45000) {
    for (u32 i = 0; i < 20000; i++) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; } sink = x; units++;
    if (!(units & 15)) { while (PeekMessageA(&m, 0, 0, 0, 1)) DispatchMessageA(&m); double n = nowMs(); if (n - last >= 5000) { ps("[bench] units per second="); pf(units * 1000.0 / (n - last), 1); nl(); units = 0; last = nowMs(); } }
  }
  ps("[bench] finished"); nl(); Sleep(500); ExitProcess(0);
}
