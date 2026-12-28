// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// MIDI test: opens Wine's first MIDI output and holds an A (440 Hz) and later a C (523 Hz) on the strings.
#include "common.h"
__declspec(dllimport) u32 WINAPI midiOutGetNumDevs(void); __declspec(dllimport) u32 WINAPI midiOutOpen(HANDLE*, u32, u32, u32, u32); __declspec(dllimport) u32 WINAPI midiOutShortMsg(HANDLE, u32); __declspec(dllimport) u32 WINAPI midiOutReset(HANDLE); __declspec(dllimport) u32 WINAPI midiOutClose(HANDLE);
__declspec(dllimport) HANDLE WINAPI CreateWindowExA(u32, const char*, const char*, u32, s32, s32, s32, s32, HANDLE, HANDLE, HANDLE, void*); __declspec(dllimport) int WINAPI ShowWindow(HANDLE, s32); __declspec(dllimport) int WINAPI PeekMessageA(void*, HANDLE, u32, u32, u32); __declspec(dllimport) s32 WINAPI DispatchMessageA(const void*);
static void waitms(u32 ms) { char m[64]; double t = nowMs(); while (nowMs() - t < ms) { while (PeekMessageA(m, 0, 0, 0, 1)) DispatchMessageA(m); Sleep(10); } }
void start(void) {
  initClock(); HANDLE w = CreateWindowExA(0, "STATIC", "midi", 0x10CF0000u, 0, 0, 640, 480, 0, 0, 0, 0); ShowWindow(w, 5); waitms(3000);
  ps("[bench] MIDI devices="); pu(midiOutGetNumDevs()); nl(); HANDLE h = 0; u32 r = midiOutOpen(&h, 0, 0, 0, 0); ps("[bench] midiOutOpen="); pu(r); nl();
  r = midiOutShortMsg(h, 0x30C0); ps("[bench] program="); pu(r); nl(); midiOutShortMsg(h, 0x6407B0); waitms(8000);
  for (int i = 0; i < 4; i++) { midiOutShortMsg(h, 0x704590); waitms(4000); midiOutShortMsg(h, 0x004580); midiOutShortMsg(h, 0x704890); waitms(4000); midiOutShortMsg(h, 0x004880); }
  midiOutReset(h); midiOutClose(h); ps("[bench] finished"); nl(); waitms(1000); ExitProcess(0);
}
