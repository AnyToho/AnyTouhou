// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// d3d8breaks: sits on top of the d3d8wrap merge DLL (C:\webgl\d3d8_merge.dll) and records, while the game runs at
// normal speed, what differs between one draw and the next. Calls are passed on unchanged.
// World/texture transforms and TEXTUREFACTOR are left out: the merge wrapper bundles across those.
typedef unsigned int u32; typedef int BOOL; typedef long HR;
#define WINAPI __stdcall
__declspec(dllimport) void* WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(void*, const char*);
__declspec(dllimport) u32 WINAPI GetTickCount(void);
__declspec(dllimport) void* WINAPI GetStdHandle(u32);
__declspec(dllimport) BOOL WINAPI WriteFile(void*, const void*, u32, u32*, void*);
__declspec(dllimport) BOOL WINAPI VirtualProtect(void*, u32, u32, u32*);
int _fltused = 0;
void* memset(void* d, int c, u32 n) { unsigned char* p = d; while (n--) *p++ = (unsigned char)c; return d; }

// state slots: render states 0..255, texture stage states 256..511 (stage*32+type), then the rest
enum { S_TSS = 256, S_TEX = 512, S_VS = 520, S_STREAM, S_VIEW, S_KIND, NS };
static u32 cur[NS], at[NS], cnt[NS], alone[NS];
static unsigned short touched[NS]; static unsigned char isT[NS]; static u32 nT;
static u32 hash, prevHash, havePrev;
#define SEEN 256
static u32 seen[SEEN], nSeen;
static u32 frames, draws, breaks, distinct, additive, start;

static u32 mix(u32 id, u32 v) { u32 x = (v ^ (id * 0x9E3779B1u)) * 0x85EBCA6Bu; return v ? x ^ (x >> 13) : 0; }
static void set(u32 id, u32 v) {
  if (cur[id] == v) return;
  hash ^= mix(id, cur[id]) ^ mix(id, v); cur[id] = v;
  if (!isT[id]) { isT[id] = 1; touched[nT++] = (unsigned short)id; }
}
static void onDraw(u32 kind) {
  set(S_KIND, kind);
  u32 changed = 0, only = 0;
  for (u32 k = 0; k < nT; k++) {
    u32 id = touched[k]; isT[id] = 0;
    if (cur[id] != at[id]) { at[id] = cur[id]; if (havePrev) { cnt[id]++; changed++; only = id; } }
  }
  nT = 0; draws++;
  if (cur[20] == 2) additive++;   // D3DRS_DESTBLEND = ONE: order does not change the sum
  if (!havePrev || hash != prevHash) {
    if (havePrev) { breaks++; if (changed == 1) alone[only]++; }
    u32 i = 0; while (i < nSeen && seen[i] != hash) i++;
    if (i == nSeen) { distinct++; if (nSeen < SEEN) seen[nSeen++] = hash; }
  }
  prevHash = hash; havePrev = 1;
}

// ---- output (kept under 80 columns: Wine wraps there) ----
static char lb[100]; static u32 ll;
static void ps(const char* s) { while (*s && ll < 90) lb[ll++] = *s++; }
static void pn(u32 v) { char t[12]; int i = 11; t[i] = 0; do { t[--i] = (char)('0' + v % 10); v /= 10; } while (v); ps(t + i); }
static void p1(u32 num, u32 den) { if (!den) den = 1; pn(num / den); ps("."); pn(((num % den) * 10) / den); }
static void flush(void) { u32 w; lb[ll++] = '\n'; WriteFile(GetStdHandle((u32)-11), lb, ll, &w, 0); ll = 0; }
static void name(u32 id) {
  if (id < 256) { ps("RS"); pn(id); }
  else if (id < 512) { ps("TSS"); pn((id - 256) >> 5); ps("."); pn((id - 256) & 31); }
  else if (id < S_VS) { ps("TEX"); pn(id - S_TEX); }
  else ps(id == S_VS ? "VS" : id == S_STREAM ? "STREAM" : id == S_VIEW ? "VIEWPORT" : "KIND");
}
static void report(void) {
  ps("[d3d8wrap] breaks: frames="); pn(frames); ps(" draws/frame="); p1(draws, frames); ps(" additive="); p1(additive, frames); flush();
  ps("[d3d8wrap] breaks/frame="); p1(breaks, frames); ps(" different-settings/frame="); p1(distinct, frames); flush();
  for (int k = 0; k < 10; k++) {
    u32 best = 0, id = 0; for (u32 i = 0; i < NS; i++) if (cnt[i] > best) { best = cnt[i]; id = i; }
    if (!best) break;
    ps("[d3d8wrap] break cause "); name(id); ps(" any="); p1(best, frames); ps(" alone="); p1(alone[id], frames); flush();
    cnt[id] = 0;
  }
  for (u32 i = 0; i < NS; i++) cnt[i] = alone[i] = 0;
  frames = draws = breaks = distinct = additive = 0;
}

// ---- hooks ----
static void* o[97];
typedef HR (WINAPI *F1)(void*, u32); typedef HR (WINAPI *F2)(void*, u32, u32); typedef HR (WINAPI *F3)(void*, u32, u32, u32);
typedef HR (WINAPI *F4)(void*, u32, u32, u32, u32); typedef HR (WINAPI *F5)(void*, u32, u32, u32, u32, u32);
typedef HR (WINAPI *F6)(void*, u32, u32, u32, u32, u32, u32); typedef HR (WINAPI *F8)(void*, u32, u32, u32, u32, u32, u32, u32, u32);
static HR WINAPI h_Present(void* d, u32 a, u32 b, u32 c, u32 e) {
  HR r = ((F4)o[15])(d, a, b, c, e);
  frames++; havePrev = 0; nSeen = 0;
  u32 now = GetTickCount(); if (!start) start = now;
  if (now - start >= 5000) { report(); start = GetTickCount(); }
  return r;
}
static HR WINAPI h_Clear(void* d, u32 a, u32 b, u32 c, u32 e, u32 f, u32 g) { havePrev = 0; return ((F6)o[36])(d, a, b, c, e, f, g); }
static HR WINAPI h_SetViewport(void* d, u32 v) {
  if (v) { const u32* p = (const u32*)v; set(S_VIEW, p[0] ^ (p[1] << 8) ^ (p[2] << 16) ^ (p[3] << 4)); }
  return ((F1)o[40])(d, v);
}
static HR WINAPI h_SetRenderState(void* d, u32 s, u32 v) { if (s < 256 && s != 60) set(s, v); return ((F2)o[50])(d, s, v); }
static HR WINAPI h_SetTexture(void* d, u32 st, u32 t) { if (st < 8) set(S_TEX + st, t); return ((F2)o[61])(d, st, t); }
static HR WINAPI h_SetTSS(void* d, u32 st, u32 t, u32 v) {
  if (st < 8 && t < 32) set(S_TSS + st * 32 + t, v);
  return ((F3)o[63])(d, st, t, v);
}
static HR WINAPI h_DP(void* d, u32 t, u32 s, u32 n) { onDraw(1); return ((F3)o[70])(d, t, s, n); }
static HR WINAPI h_DIP(void* d, u32 t, u32 a, u32 b, u32 c, u32 n) { onDraw(3); return ((F5)o[71])(d, t, a, b, c, n); }
static HR WINAPI h_DPUP(void* d, u32 t, u32 n, u32 p, u32 s) { onDraw(2); return ((F4)o[72])(d, t, n, p, s); }
static HR WINAPI h_DIPUP(void* d, u32 t, u32 a, u32 b, u32 n, u32 i, u32 f, u32 v, u32 s) { onDraw(4); return ((F8)o[73])(d, t, a, b, n, i, f, v, s); }
static HR WINAPI h_SetVS(void* d, u32 h) { set(S_VS, h); return ((F1)o[76])(d, h); }
static HR WINAPI h_SetStream(void* d, u32 n, u32 vb, u32 stride) { if (!n) set(S_STREAM, vb); return ((F3)o[83])(d, n, vb, stride); }

static int patch(void** vt, int i, void* hook, void** save) {
  if (vt[i] == hook) return 1;
  u32 old; if (!VirtualProtect(&vt[i], 4, 4, &old)) return 0;
  *save = vt[i]; vt[i] = hook; VirtualProtect(&vt[i], 4, old, &old); return 1;
}
#define PD(i, f) patch(vt, i, (void*)f, &o[i])
static void* createOrig;
static HR WINAPI h_CreateDevice(void* d3d, u32 a, u32 t, u32 h, u32 f, u32 pp, u32 ppDev) {
  HR r = ((F6)createOrig)(d3d, a, t, h, f, pp, ppDev);
  if (r >= 0 && ppDev && *(void**)ppDev) {
    void** vt = **(void****)ppDev;
    PD(15, h_Present); PD(36, h_Clear); PD(40, h_SetViewport); PD(50, h_SetRenderState); PD(61, h_SetTexture); PD(63, h_SetTSS);
    PD(70, h_DP); PD(71, h_DIP); PD(72, h_DPUP); PD(73, h_DIPUP); PD(76, h_SetVS); PD(83, h_SetStream);
    ps("[d3d8wrap] breaks recorder on"); flush();
  }
  return r;
}
void* WINAPI Direct3DCreate8_(u32 sdk) {
  void* dll = LoadLibraryA("C:\\webgl\\d3d8_merge.dll");
  void* (WINAPI * create)(u32) = dll ? (void* (WINAPI*)(u32))GetProcAddress(dll, "Direct3DCreate8") : 0;
  if (!create) { ps("[d3d8wrap] breaks: cannot load d3d8_merge.dll"); flush(); return 0; }
  void* d3d = create(sdk);
  if (d3d) { void** vt = *(void***)d3d; patch(vt, 15, (void*)h_CreateDevice, &createOrig); }
  return d3d;
}
BOOL WINAPI DllMain(void* h, u32 reason, void* r) { (void)h; (void)reason; (void)r; return 1; }
