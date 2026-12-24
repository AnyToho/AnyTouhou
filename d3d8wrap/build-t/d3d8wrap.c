// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// d3d8wrap.c - proxy d3d8.dll for AnyTouhou: measurements (log, drop, skip) and draw merging (merge).
// Build t (2026-12-24): build r plus the direct lane for d3d8adaptive/build-d; see README.md.
//
// Loaded in place of the patched Boxedwine d3d8.dll (C:/webgl/d3d8.dll). It loads the real
// DLL as C:/webgl/d3d8_real.dll, calls its Direct3DCreate8, then patches the vtables of the
// returned IDirect3D8 / IDirect3DDevice8 / vertex and index buffers IN PLACE, so `this` stays the
// real object and every method we do not hook costs nothing extra.
//
// Config: C:\d3d8wrap.cfg, text lines   mode=log|drop|skip|merge   n=2   report=5000   promote=1
//   log  : pass everything through, only count and report.
//   drop : draw calls return D3D_OK without reaching Direct3D (measures the cost of everything else).
//   skip : render only every n-th frame: on the other frames draws, Clear and Present are dropped,
//          state calls still go through, so the game logic keeps its normal tick.
//   merge: join consecutive same-state DrawPrimitiveUP calls into one triangle list (see "merge mode" below);
//          promote=0 keeps a changing texture factor as a batch boundary.
// Every `report` ms (default 5000) at Present it prints [d3d8wrap] lines to the console.
//
// Freestanding: no CRT, 32-bit integer maths only.
typedef unsigned int u32; typedef unsigned short u16; typedef unsigned char u8;
int _fltused = 0;
typedef int BOOL; typedef void* HANDLE; typedef long HR;
#define WINAPI __stdcall
__declspec(dllimport) void* WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(void*, const char*);
__declspec(dllimport) u32 WINAPI GetTickCount(void);
__declspec(dllimport) HANDLE WINAPI GetStdHandle(u32);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE, const void*, u32, u32*, void*);
__declspec(dllimport) HANDLE WINAPI CreateFileA(const char*, u32, u32, void*, u32, u32, HANDLE);
__declspec(dllimport) BOOL WINAPI ReadFile(HANDLE, void*, u32, u32*, void*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
__declspec(dllimport) BOOL WINAPI VirtualProtect(void*, u32, u32, u32*);
__declspec(dllimport) BOOL WINAPI QueryPerformanceCounter(void*);
__declspec(dllimport) BOOL WINAPI QueryPerformanceFrequency(void*);

// ---- tiny runtime (clang may emit these for struct copies) ----
void* memcpy(void* d, const void* s, u32 n) { void* r = d; __asm__ volatile("rep movsb" : "+D"(d), "+S"(s), "+c"(n) : : "memory"); return r; }
void* memset(void* d, int c, u32 n) { void* r = d; __asm__ volatile("rep stosb" : "+D"(d), "+c"(n) : "a"(c) : "memory"); return r; }
// Sizes below are always multiples of 4. The engine runs "rep movsb" as a call out of the compiled code and a byte loop costs
// several guest instructions per byte, so small copies and compares are done a dword at a time.
static int same(const void* a, const void* b, u32 n) { const u32* x = a; const u32* y = b; for (n >>= 2; n; n--) if (*x++ != *y++) return 0; return 1; }
static inline void cpy4(void* d, const void* s, u32 n) { u32* x = d; const u32* y = s; for (n >>= 2; n; n--) *x++ = *y++; }

// ---- output ----
static char lb[700]; static int ll;
static int silent;
static void pc(char c) { if (ll < 690) lb[ll++] = c; }
static void ps(const char* s) { while (*s) pc(*s++); }
static void pn(u32 v) { char t[12]; int i = 0; if (!v) t[i++] = '0'; while (v) { t[i++] = (char)('0' + v % 10); v /= 10; } while (i) pc(t[--i]); }
static void ph(u32 v) { const char* h = "0123456789abcdef"; for (int i = 7; i >= 0; i--) pc(h[(v >> (i * 4)) & 15]); }
// num/den with one decimal
static void p1(u32 num, u32 den) { if (!den) { ps("0.0"); return; } u32 w = num / den; u32 f = ((num % den) * 10) / den; pn(w); pc('.'); pn(f); }
static void emit(const char* t, int n) {
  if (silent) return;
  u32 w = 0; HANDLE h = GetStdHandle((u32)-11); if (!h || h == (HANDLE)-1) h = GetStdHandle((u32)-12);
  WriteFile(h, t, (u32)n, &w, 0);
}
// Wine's console wraps at 80 columns without a prefix, so cut at spaces and prefix every piece.
static void flush(void) {
  char o[100]; int pos = 0, first = 1;
  while (pos < ll) {
    int room = 70, end = pos + room, i;
    if (end >= ll) end = ll; else { i = end; while (i > pos + 20 && lb[i] != ' ') i--; if (lb[i] == ' ') end = i; }
    int n = 0;
    if (!first) { const char* pre = "[d3d8wrap]+ "; while (*pre) o[n++] = *pre++; }
    for (i = pos; i < end; i++) o[n++] = lb[i];
    o[n++] = '\n'; emit(o, n);
    pos = end; while (pos < ll && lb[pos] == ' ') pos++; first = 0;
  }
  ll = 0;
}

// ---- categories of state change between two draws ----
enum { C_RS = 1, C_TEX = 2, C_TSS = 4, C_XF = 8, C_VP = 16, C_MAT = 32, C_LIGHT = 64, C_VS = 128, C_PS = 256, C_VSC = 512, C_PSC = 1024,
       C_STREAM = 2048, C_IDX = 4096, C_RT = 8192, C_LOCK = 16384, C_OTHER = 32768,
       C_PRIM = 1 << 16, C_STRIDE = 1 << 17, C_CONTIG = 1 << 18, C_KIND = 1 << 19 };
#define NCAT 20
static const char* catName[NCAT] = { "RS", "TEX", "TSS", "XF", "VP", "MAT", "LIGHT", "VS", "PS", "VSC", "PSC", "STREAM", "IDX", "RT", "LOCK", "OTHER", "PRIM", "STRIDE", "CONTIG", "KIND" };

// ---- statistics for the current report window ----
static struct {
  u32 frames, draws[4], prims, verts, ptype[8];
  u32 sRuns, mRuns[8], mDraws[8], mRunsTot, upContig, upBytes;
  u32 brk[NCAT], solo[NCAT];
  u32 rsChg[256], tssChg[256], texChg;
  u32 srs, srsRed, stex, stexRed, stss, stssRed, sxf, sxfRed, svp, svpRed, smat, slight, slen, svs, svsRed, sps, spsRed, svsc, svscRed, spsc, sstream, sstreamRed, sidx, sidxRed, srt;
  u32 clears, begins, ends, copy, locksVB, locksIB, lockBytes, lockWhole, discard, nooverwrite, readonly, createVB, createIB, other;
  u32 dropped, deferred;
  u32 ft[6], ftMax;   // Present-to-Present times of the window: <=17, 18-25, 26-34, 35-50, 51-100, >100 ms
  u32 pFrame, pPresent, pGap, pRender, pPost, pDev, pState, pWrap, pDraw, pFrames, pQpc;   // prof=1|2: QueryPerformanceCounter ticks summed over the window (see profiling below)
  u32 mEmit, mBatched, mBatched3d, mPromoted, mSingle, mFlush[8], m3dNo[8];  // merge mode: draws issued by the wrapper, draws that went into batches, batches drawn with the factor moved into vertices, flushes by reason
} S;

// ---- config ----
static int mode;        // 0 log, 1 drop, 2 skip, 3 merge
static int dbgSkip;     // debug (skip=1: no vertex maths or copying; 2: also no colour expansion; 3: addPending3d checks only up to the batch bookkeeping)
static int dbgNoDraw;   // debug (nodraw=1): do all the merge work but do not send the merged draw to the device
static int statsOn = 1; // gather the per-draw statistics of the report (on for log/drop/skip, off for merge: it costs guest instructions)
static int promoteOn = 1; // merge: move a changing D3DRS_TEXTUREFACTOR into per-vertex diffuse colour
static int merge3dOn = 1; // merge: also batch DrawPrimitive from small vertex buffers, baking WORLD and TEXTURE0 into the vertices
static u32 skipN = 2, reportMs = 5000;
static int skipThis;
static u32 frameNo, lastReport, lastPresent;

// ---- profiling (prof=1|2): where the wall time of a frame goes ----
// TH06 runs per frame: [Present] -> SetViewport/Clear/BeginScene, draw chain, EndScene -> calc chain (game logic, almost no
// D3D calls) -> frame limiter (spins on timeGetTime while the frame is faster than 16.7 ms) -> Present. So with the timer:
//   present = inside the real Present          gap    = Present return -> first hooked call of the next frame
//   render  = first hooked call -> EndScene     post   = EndScene return -> Present (game logic + limiter wait)
//   device  = inside draws/flushes/Clear sent to the real device (merge: the merged draws with their state switches)
//   state   = inside hooked state calls passed to the device (prof=2 only)   wrap = wrapper batch building (prof=2 only)
// Only the low 32 bits of the counter are used (deltas, so the wrap-around does not matter; Wine's counter runs at 10 MHz).
static int profOn; static u32 qpcFreq = 10000000u, qpcCost;
static u32 tPresStart, tPresEnd, tFirst, tEndScene; static int frameOpen, haveEnd;
static u32 qnow(void) { u32 v[2] = { 0, 0 }; QueryPerformanceCounter(v); S.pQpc++; return v[0]; }
static void profMark(void) { if (!frameOpen) { frameOpen = 1; tFirst = qnow(); S.pGap += tFirst - tPresEnd; } }
#define MARK() do { if (profOn) profMark(); } while (0)
// pass a hooked state call to the device; with prof=2 its time is added to `state`
#define PASS(x) do { if (profOn > 1) { u32 t_ = qnow(); HR r_ = (x); S.pState += qnow() - t_; return r_; } return (x); } while (0)
// time a device draw/flush (prof>=1) into `device` (prof=2 also: the merged DrawPrimitiveUP calls alone, the rest being state switches)
#define DEV(x) do { if (profOn) { u32 t_ = qnow(); x; S.pDev += qnow() - t_; } else { x; } } while (0)
// ms per frame with two decimals
static void pms(u32 ticks, u32 frames) {
  if (!frames || !qpcFreq) { ps("0.00"); return; }
  float ms = (float)ticks * 1000.0f / (float)qpcFreq / (float)frames;
  u32 h = (u32)(ms * 100.0f + 0.5f); pn(h / 100); pc('.'); u32 f = h % 100; if (f < 10) pc('0'); pn(f);
}
static void* realDll; void* g_orig[100];
#define orig g_orig


// ---- shadow state ----
static u32 dirty;
static u32 rsCur[256], rsAt[256]; static u8 rsKnownCur[256], rsKnownAt[256], rsTf[256]; static u16 rsT[64]; static u32 rsTn; static int rsAll;
static u32 tssCur[256], tssAt[256]; static u8 tssKnownCur[256], tssKnownAt[256], tssTf[256]; static u16 tssT[64]; static u32 tssTn; static int tssAll;
static void* texCur[8]; static void* texAt[8]; static u8 texKnownCur[8], texKnownAt[8]; static u32 texTouched;
static u8 xfCur[17][64]; static u8 xfKnown[17];
static u8 vpCur[24]; static int vpKnown; static u8 matCur[68]; static int matKnown; static u8 lightCur[8][104]; static u8 lightKnown[8]; static u32 lightEn, lightEnKnown;
static u32 vsCur, psCur; static int vsKnown, psKnown;
static float vscCur[96 * 4]; static u8 vscKnown[96];
static void* strmCur; static u32 strideCur; static int strmKnown; static void* idxCur; static u32 idxBase; static int idxKnown;

// ---- run tracking ----
static int havePrev; static u32 pk, pt, pst, ppos, pverts, sLen, mLen;
static int bucket(u32 n) { return n <= 1 ? 0 : n == 2 ? 1 : n <= 4 ? 2 : n <= 8 ? 3 : n <= 16 ? 4 : n <= 32 ? 5 : n <= 64 ? 6 : 7; }
static void closeM(void) { if (mLen) { int b = bucket(mLen); S.mRuns[b]++; S.mDraws[b] += mLen; S.mRunsTot++; } mLen = 0; }
static void closeS(void) { if (sLen) S.sRuns++; sLen = 0; }
static void endRuns(void) { closeM(); closeS(); havePrev = 0; }

// ---- per-draw trace of one big frame ----
#define TRMAX 1000
static struct { u8 kind, type, b0, b1, b2, b3; u16 prims, stride; u32 tex, vs, mask, pos; } tr[TRMAX];
static u32 trN; static int traced;

static u32 resolveState(void) {
  u32 m = dirty; dirty = 0;
  if (rsAll) { for (u32 i = 0; i < 256; i++) if (rsTf[i]) { rsTf[i] = 0; if (!rsKnownAt[i] || rsCur[i] != rsAt[i]) { rsAt[i] = rsCur[i]; rsKnownAt[i] = 1; m |= C_RS; S.rsChg[i]++; } } rsAll = 0; rsTn = 0; }
  else { for (u32 k = 0; k < rsTn; k++) { u32 i = rsT[k]; rsTf[i] = 0; if (!rsKnownAt[i] || rsCur[i] != rsAt[i]) { rsAt[i] = rsCur[i]; rsKnownAt[i] = 1; m |= C_RS; S.rsChg[i]++; } } rsTn = 0; }
  if (tssAll) { for (u32 i = 0; i < 256; i++) if (tssTf[i]) { tssTf[i] = 0; if (!tssKnownAt[i] || tssCur[i] != tssAt[i]) { tssAt[i] = tssCur[i]; tssKnownAt[i] = 1; m |= C_TSS; S.tssChg[i]++; } } tssAll = 0; tssTn = 0; }
  else { for (u32 k = 0; k < tssTn; k++) { u32 i = tssT[k]; tssTf[i] = 0; if (!tssKnownAt[i] || tssCur[i] != tssAt[i]) { tssAt[i] = tssCur[i]; tssKnownAt[i] = 1; m |= C_TSS; S.tssChg[i]++; } } tssTn = 0; }
  if (texTouched) { for (u32 s = 0; s < 8; s++) if (texTouched & (1u << s)) { if (!texKnownAt[s] || texCur[s] != texAt[s]) { texAt[s] = texCur[s]; texKnownAt[s] = 1; m |= C_TEX; S.texChg++; } } texTouched = 0; }
  return m;
}

static u32 vertsFor(u32 type, u32 n) { switch (type) { case 1: return n; case 2: return n * 2; case 3: return n + 1; case 4: return n * 3; default: return n + 2; } }

// kind: 0 DrawPrimitive, 1 DrawIndexedPrimitive, 2 DrawPrimitiveUP, 3 DrawIndexedPrimitiveUP
static void onDraw(u32 kind, u32 type, u32 prims, u32 stride, u32 pos) {
  if (!statsOn) { S.draws[kind]++; return; }
  u32 m = resolveState();
  u32 verts = vertsFor(type, prims);
  S.draws[kind]++; S.prims += prims; S.verts += verts; S.ptype[type & 7]++;
  if (kind >= 2) S.upBytes += verts * stride;
  if (havePrev) {
    if (kind != pk) m |= C_KIND;
    if (type != pt) m |= C_PRIM;
    if (stride != pst) m |= C_STRIDE;
    if (kind < 2 && pos != ppos + pverts) m |= C_CONTIG;
    if (kind >= 2 && pos == ppos + pverts * pst) S.upContig++;
  }
  if (!havePrev) { mLen = 1; sLen = 1; }
  else {
    if ((m & 0xFFFF) == 0) sLen++; else { closeS(); sLen = 1; }
    if (m == 0) mLen++; else {
      closeM(); mLen = 1;
      for (int b = 0; b < NCAT; b++) if (m & (1u << b)) { S.brk[b]++; if ((m & (m - 1)) == 0) S.solo[b]++; }
    }
  }
  if (!traced && trN < TRMAX) {
    tr[trN].kind = (u8)kind; tr[trN].type = (u8)type; tr[trN].prims = (u16)prims; tr[trN].stride = (u16)stride;
    tr[trN].tex = (u32)texCur[0]; tr[trN].vs = vsCur; tr[trN].mask = m; tr[trN].pos = pos;
    tr[trN].b0 = (u8)rsCur[27]; tr[trN].b1 = (u8)rsCur[19]; tr[trN].b2 = (u8)rsCur[20]; tr[trN].b3 = (u8)rsCur[14];
    trN++;
  }
  havePrev = 1; pk = kind; pt = type; pst = stride; ppos = pos; pverts = (kind == 1 || kind == 3) ? verts : verts;
}

// ---- reporting ----
static void topIds(u32* arr, u32 stage, const char* name, u32 frames) {
  ps(name);
  for (int k = 0; k < 6; k++) {
    u32 best = 0, bi = 0;
    for (u32 i = 0; i < 256; i++) if (arr[i] > best) { best = arr[i]; bi = i; }
    if (!best || best * 20 < frames) break;
    pc(' ');
    if (stage) { pn(bi >> 5); pc('.'); pn(bi & 31); } else pn(bi);
    pc(':'); p1(best, frames); arr[bi] = 0;
  }
  flush();
}
static void report(u32 ms) {
  u32 f = S.frames ? S.frames : 1, td = S.draws[0] + S.draws[1] + S.draws[2] + S.draws[3];
  closeM(); closeS();   // runs that are open now are counted in this window; the next draw starts new ones
  ps("[d3d8wrap] window "); p1(ms, 1000); ps("s frames="); pn(S.frames); ps(" fps="); p1(S.frames * 1000, ms ? ms : 1); ps(" mode="); ps(mode == 0 ? "log" : mode == 1 ? "drop" : mode == 2 ? "skip" : "merge");
  if (mode == 2) { ps(" n="); pn(skipN); }
  ps(" dropped="); pn(S.dropped); flush();
  { u32 tf = 0; for (int k = 0; k < 6; k++) tf += S.ft[k]; if (!tf) tf = 1;
    ps("[d3d8wrap] frame time % of frames: <=17ms "); p1(S.ft[0] * 100, tf); ps(" 18-25 "); p1(S.ft[1] * 100, tf); ps(" 26-34 "); p1(S.ft[2] * 100, tf); ps(" 35-50 "); p1(S.ft[3] * 100, tf);
    ps(" 51-100 "); p1(S.ft[4] * 100, tf); ps(" >100 "); p1(S.ft[5] * 100, tf); ps(" | longest frame ms="); pn(S.ftMax); flush(); }
  if (profOn && S.pFrames) {
    u32 pf = S.pFrames, known = S.pPresent + S.pGap + S.pRender + S.pPost;
    ps("[d3d8wrap] prof ms/frame: frame="); pms(S.pFrame, pf); ps(" present="); pms(S.pPresent, pf); ps(" gap="); pms(S.pGap, pf);
    ps(" render="); pms(S.pRender, pf); ps(" (device="); pms(S.pDev, pf);
    if (profOn > 1) { ps(" of which merged draw calls="); pms(S.pDraw, pf); ps(" state="); pms(S.pState, pf); ps(" wrap="); pms(S.pWrap, pf); }
    ps(") post="); pms(S.pPost, pf); ps(" unaccounted="); pms(S.pFrame > known ? S.pFrame - known : 0, pf);
    ps(" | timer calls/frame="); p1(S.pQpc, pf); ps(" timer us/call="); p1(qpcCost, 100); flush();
  }
  ps("[d3d8wrap] draws/frame="); p1(td, f); ps(" (DP "); p1(S.draws[0], f); ps(" DIP "); p1(S.draws[1], f); ps(" DPUP "); p1(S.draws[2], f); ps(" DIPUP "); p1(S.draws[3], f);
  ps(") prims/draw="); p1(S.prims, td); ps(" verts/frame="); p1(S.verts, f); ps(" UPbytes/frame="); p1(S.upBytes, f);
  ps(" types/frame list="); p1(S.ptype[4], f); ps(" strip="); p1(S.ptype[5], f); ps(" fan="); p1(S.ptype[6], f); ps(" line/pt="); p1(S.ptype[1] + S.ptype[2] + S.ptype[3], f); flush();
  ps("[d3d8wrap] runs/frame state-identical="); p1(S.sRuns, f); ps(" mergeable="); p1(S.mRunsTot, f); ps(" avg-merge-run="); p1(td, S.mRunsTot ? S.mRunsTot : 1);
  ps(" UPcontiguous/frame="); p1(S.upContig, f); flush();
  ps("[d3d8wrap] merge-run lengths (runs/frame:draws/frame) 1="); p1(S.mRuns[0], f); pc(':'); p1(S.mDraws[0], f);
  static const char* bn[8] = { "", " 2=", " 3-4=", " 5-8=", " 9-16=", " 17-32=", " 33-64=", " 65+=" };
  for (int b = 1; b < 8; b++) { ps(bn[b]); p1(S.mRuns[b], f); pc(':'); p1(S.mDraws[b], f); } flush();
  ps("[d3d8wrap] run-breaks/frame (any|alone)");
  for (int b = 0; b < NCAT; b++) if (S.brk[b]) { pc(' '); ps(catName[b]); pc('='); p1(S.brk[b], f); pc('|'); p1(S.solo[b], f); } flush();
  topIds(S.rsChg, 0, "[d3d8wrap] render-state changes/frame (id:n)", f);
  topIds(S.tssChg, 1, "[d3d8wrap] texture-stage changes/frame (stage.type:n)", f);
  ps("[d3d8wrap] texture switches between draws/frame="); p1(S.texChg, f); flush();
  ps("[d3d8wrap] calls/frame(redundant) SRS="); p1(S.srs, f); pc('('); p1(S.srsRed, f); ps(") SetTexture="); p1(S.stex, f); pc('('); p1(S.stexRed, f); ps(") TSS="); p1(S.stss, f); pc('('); p1(S.stssRed, f);
  ps(") Xform="); p1(S.sxf, f); pc('('); p1(S.sxfRed, f); ps(") Viewport="); p1(S.svp, f); pc('('); p1(S.svpRed, f); ps(") VS="); p1(S.svs, f); pc('('); p1(S.svsRed, f);
  ps(") PS="); p1(S.sps, f); ps(" VSconst="); p1(S.svsc, f); pc('('); p1(S.svscRed, f); ps(") PSconst="); p1(S.spsc, f); ps(" Stream="); p1(S.sstream, f); pc('('); p1(S.sstreamRed, f);
  ps(") Indices="); p1(S.sidx, f); pc('('); p1(S.sidxRed, f); ps(") Mat="); p1(S.smat, f); ps(" Light="); p1(S.slight, f); ps(" LightEn="); p1(S.slen, f); flush();
  ps("[d3d8wrap] other/frame Clear="); p1(S.clears, f); ps(" Begin="); p1(S.begins, f); ps(" RT="); p1(S.srt, f); ps(" CopyRects/UpdateTex="); p1(S.copy, f);
  ps(" VBlock="); p1(S.locksVB, f); ps(" IBlock="); p1(S.locksIB, f); ps(" lockedBytes="); p1(S.lockBytes, f); ps(" wholeBufLocks="); p1(S.lockWhole, f);
  ps(" discard="); p1(S.discard, f); ps(" nooverwrite="); p1(S.nooverwrite, f); ps(" readonly="); p1(S.readonly, f); ps(" CreateVB/IB(window)="); pn(S.createVB); pc('/'); pn(S.createIB); flush();
  if (mode == 3) {
    ps("[d3d8wrap] merge: issued draws/frame="); p1(S.mEmit, f); ps(" batched/frame="); p1(S.mBatched, f); ps(" (3D "); p1(S.mBatched3d, f); pc(')'); ps(" promoted batches/frame="); p1(S.mPromoted, f); ps(" deferred sets/frame="); p1(S.deferred, f); ps(" single 3D replays/frame="); p1(S.mSingle, f);
    ps(" flushes/frame state="); p1(S.mFlush[0], f); ps(" otherdraw="); p1(S.mFlush[1], f); ps(" full="); p1(S.mFlush[2], f); ps(" frame="); p1(S.mFlush[3], f);
    ps(" othercall="); p1(S.mFlush[4], f); ps(" lock="); p1(S.mFlush[5], f); ps(" stride="); p1(S.mFlush[6], f); ps(" kind="); p1(S.mFlush[7], f); flush();
    ps("[d3d8wrap] merge: DrawPrimitive not batched/frame novb="); p1(S.m3dNo[0], f); ps(" fvf="); p1(S.m3dNo[1], f); ps(" state="); p1(S.m3dNo[2], f);
    ps(" xform="); p1(S.m3dNo[3], f); ps(" range="); p1(S.m3dNo[4], f); ps(" type="); p1(S.m3dNo[5], f); flush();
  }
  memset(&S, 0, sizeof S);
}
static void dumpTrace(void) {
  ps("[d3d8wrap] TRACE of one frame with "); pn(trN); ps(" draws: idx kind(0DP 1DIP 2DPUP 3DIPUP) primtype prims stride pos tex0 vs mask blend(en,src,dst) zwrite"); flush();
  for (u32 i = 0; i < trN; i++) {
    ps("[d3d8wrap] T"); pn(i); pc(' '); pn(tr[i].kind); pc(' '); pn(tr[i].type); pc(' '); pn(tr[i].prims); pc(' '); pn(tr[i].stride); pc(' '); ph(tr[i].pos); pc(' '); ph(tr[i].tex); pc(' '); ph(tr[i].vs);
    pc(' '); ph(tr[i].mask); pc(' '); pn(tr[i].b0); pc(','); pn(tr[i].b1); pc(','); pn(tr[i].b2); pc(' '); pn(tr[i].b3); flush();
  }
}

// ---- hooks ----
typedef HR (WINAPI *F1_)(void*, u32);
typedef HR (WINAPI *F2_)(void*, u32, u32);
typedef HR (WINAPI *F3_)(void*, u32, u32, u32);
typedef HR (WINAPI *F4_)(void*, u32, u32, u32, u32);
typedef HR (WINAPI *F5_)(void*, u32, u32, u32, u32, u32);
typedef HR (WINAPI *F6_)(void*, u32, u32, u32, u32, u32, u32);
#define O(i) orig[i]
static void* theDev;

// ======== merge mode ========
// Consecutive DrawPrimitiveUP calls (triangle list, strip or fan) with identical state are copied into
// one triangle list and drawn with one DrawPrimitiveUP. Any call that changes state, any other draw,
// any lock and any device method we do not hook flushes the batch first, so the device sees the same
// state for every triangle. A changing D3DRS_TEXTUREFACTOR does not end a batch when the texture
// stages use it only as an argument and the vertices carry no diffuse colour: the batch is then drawn
// with each draw's factor written into an added diffuse colour and the stage arguments switched from
// TFACTOR to DIFFUSE for that one draw (exactly equal for pre-transformed or unlit vertices).
#define MBUF (1u << 20)
#define MAXPEND 4096
#define BATCHMAX (128u * 1024)   // bytes per merged draw: stays well inside wined3d's 256 KB streaming buffer even with the added colour
static u8 mA[MBUF]; static u8 mB[MBUF + MBUF / 4 + 64];
static u32 pendN, pendBytes, pendVerts, pendStride, pendFvf; static int pendTf;   // pendTf: 0 factor fixed, 1 factor unused, 2 promotable
static u32 pendFactor[MAXPEND]; static u16 pendCnt[MAXPEND];
static int defaultsValid = 1;   // cleared after ApplyStateBlock/Reset: unknown stage values are then really unknown
enum { F_STATE, F_DRAW, F_FULL, F_FRAME, F_CALL, F_LOCK, F_STRIDE, F_KIND };
static int pendExp;   // the batch's vertices already carry each draw's factor as a diffuse colour (hold=1, factor movable): no second copy at the flush
static int pendIs3d; static u32 pendTtff;   // batch of baked 3D draws; stage-0 TEXTURETRANSFORMFLAGS when it started
// Values the game set while a batch was open and that the device has not been sent yet (they are baked into the batch).
static u32 firstType, firstStart, firstPrims; static int sentSinceFirst;   // sentSinceFirst: a WORLD/TEXTURE0/factor set reached the device after the first draw (defer=0)   // the first draw of a 3D batch, replayed as it was when the batch holds only it
// hold=1: after a merged batch the device is left in "batch mode" (WORLD identity, texture transform off, the promoted FVF
// and stage arguments, stream 0 unbound) and the game's values are sent back only when something could see them: a draw
// that is not merged, any unhooked method (thunk), MultiplyTransform, ApplyStateBlock, Reset. Consecutive batches then
// skip the switch/restore calls. Game sets of these states while the device is in batch mode only update the shadow.
static int lazyOn; static int lzWorld, lzTtff, lzFvf, lzStream; static u32 lzFvfVal, lzN; static u8 lzSt[16], lzArg[16]; static u32 lzVal[16];
static u32 tssGameArg(u32 st, u32 arg) { u32 id = st * 32 + arg; return tssKnownCur[id] ? tssCur[id] : 3; }
static void restoreArgsFvf(void);
static void restoreLazy(void);
static void restoreFor2d(void);
static int deferOn = 1; static u32 devTf; static int devTfKnown, tfDeferred, worldDeferred, tex0Deferred;
static const float identityM[16] = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };

// ---- small vertex buffers: a copy of their contents, taken at Unlock ----
#define VBS 16
#define VBMAX 4096
static float tmpV[(VBMAX / 12 + 2) * 8];   // transformed copies of one draw's vertices (at most VBMAX / 12 of them, 8 dwords at most each)
static struct { void* vb; u32 len, valid, lockOff, lockSize; u8* lockPtr; u8 data[VBMAX]; } vbs[VBS];
static u32 vbsNext;
static int vbFind(void* vb) { for (int i = 0; i < VBS; i++) if (vbs[i].vb == vb && vb) return i; return -1; }
static void vbCreated(void* vb, u32 len) {
  int i = vbFind(vb); if (i < 0) { i = (int)(vbsNext++ % VBS); }
  vbs[i].vb = vb; vbs[i].len = len; vbs[i].valid = 0; vbs[i].lockPtr = 0;
  if (len > VBMAX) vbs[i].vb = 0;   // too big to copy: never batched
}
static u8 tfStage[16], tfArg[16]; static u32 tfN;   // stage-state ids (stage, type) that select TFACTOR

static u32 tssGet(u32 st, u32 type, int* ok) {
  u32 id = st * 32 + type;
  if (tssKnownCur[id]) return tssCur[id];
  if (!defaultsValid) { *ok = 0; return 0; }
  switch (type) { case 1: return st == 0 ? 4 : 1; case 4: return st == 0 ? 2 : 1; case 2: case 5: return 2; case 3: case 6: case 26: case 27: case 28: return 1; case 11: return st; default: return 0; }   // D3D8 defaults
}
// 0: the factor is used in a way we cannot move (or state unknown), 1: no stage uses it, 2: movable into diffuse
static int tfAnalysis(void) {
  int ok = 1, usesDiffuse = 0; tfN = 0;
  for (u32 st = 0; st < 8; st++) {
    u32 cop = tssGet(st, 1, &ok); if (!ok) return 0;
    if (cop == 1) break;   // D3DTOP_DISABLE ends the cascade
    for (int pass = 0; pass < 2; pass++) {
      u32 op = pass == 0 ? cop : tssGet(st, 4, &ok); if (!ok) return 0;
      if (op == 1) continue;
      u32 a0 = pass == 0 ? 26 : 27, a1 = pass == 0 ? 2 : 5, a2 = pass == 0 ? 3 : 6;
      if (op == 14 || op == 15 || (op >= 17 && op != 25 && op != 26)) return 0;   // implicit factor use or ops we do not model
      if (op == 12) usesDiffuse = 1;
      if (op == 16 && st == 0) usesDiffuse = 1;
      u32 args[3]; int na = 0;
      if (op == 2) args[na++] = a1; else if (op == 3) args[na++] = a2; else { args[na++] = a1; args[na++] = a2; if (op == 25 || op == 26) args[na++] = a0; }
      for (int k = 0; k < na; k++) {
        u32 v = tssGet(st, args[k], &ok); if (!ok) return 0;
        u32 sel = v & 15;
        if (sel == 0 || (sel == 1 && st == 0)) usesDiffuse = 1;
        if (sel == 3) { if (tfN < 16) { tfStage[tfN] = (u8)st; tfArg[tfN] = (u8)args[k]; tfN++; } else return 0; }
      }
    }
  }
  if (!tfN) return 1;
  if (usesDiffuse) return 0;
  return 2;
}
static u32 fvfStride(u32 fvf) {
  u32 p = fvf & 0xE; u32 n = p == 2 ? 12 : p == 4 ? 16 : 0;
  if (!n) return 0;
  if (fvf & 0x10) n += 12; if (fvf & 0x20) n += 4; if (fvf & 0x40) n += 4; if (fvf & 0x80) n += 4;
  n += ((fvf >> 8) & 15) * 8;
  return n;
}
static u32 diffuseOffset(u32 fvf) { u32 n = (fvf & 0xE) == 2 ? 12 : 16; if (fvf & 0x10) n += 12; if (fvf & 0x20) n += 4; return n; }
// what a TFACTOR change would mean for a batch drawn with the current state
static int currentTfMode(u32 stride) {
  int t = tfAnalysis();
  if (t != 2) return t;
  if (!promoteOn || !vsKnown || vsCur >= 0x10000 || (vsCur & 0x40) || fvfStride(vsCur) != stride) return 0;
  if ((vsCur & 0xE) == 2 && !(rsKnownCur[137] && rsCur[137] == 0)) return 0;   // XYZ vertices only when lighting is off
  if (psKnown && psCur) return 0;
  return 2;
}
static void drawBatch(void);
static void flushPending0(u32 reason);
void flushPending(u32 reason) { if (!pendN) return; DEV(flushPending0(reason)); }
static void flushPending0(u32 reason) {
  if (!pendN) return;
  S.mFlush[reason < 8 ? reason : 7]++;
  void* d = theDev;
  if (!pendIs3d) drawBatch();
  else if (pendN == 1 && !sentSinceFirst && !(lzWorld | lzTtff | lzFvf | lzN | lzStream)) {
    // a single draw: the device still holds exactly the state it was issued with (later WORLD/TEXTURE0/factor sets were
    // deferred), apart from a deferred factor; replaying the original call costs less than the baked path
    pendN = 0;
    if (pendTf != 1 && devTfKnown && devTf != pendFactor[0]) { ((F2_)O(50))(d, 60, pendFactor[0]); devTf = pendFactor[0]; }
    ((F3_)O(70))(d, firstType, firstStart, firstPrims);
    S.mEmit++; S.mSingle++;
  } else if (lazyOn) {
    // baked 3D batch, lazy: leave the device in batch mode afterwards
    if (!lzWorld) { ((F2_)O(37))(d, 256, (u32)identityM); lzWorld = 1; }
    if (pendTtff && !lzTtff) { ((F3_)O(63))(d, 0, 24, 0); lzTtff = 1; }
    drawBatch();
    worldDeferred = 0;
    if (strmKnown && strmCur) lzStream = 1;   // DrawPrimitiveUP unset stream 0
  } else {
    // baked 3D batch: positions are already in world space and texture coordinates already transformed
    ((F2_)O(37))(d, 256, (u32)identityM);
    if (pendTtff) ((F3_)O(63))(d, 0, 24, 0);
    drawBatch();
    ((F2_)O(37))(d, 256, (u32)xfCur[16]); worldDeferred = 0;
    if (pendTtff) ((F3_)O(63))(d, 0, 24, pendTtff);
    if (strmKnown && strmCur) ((F3_)O(83))(d, 0, (u32)strmCur, strideCur);   // DrawPrimitiveUP unset stream 0
  }
  // bring the device up to date with what the game set while the batch was open
  if (tex0Deferred) { ((F2_)O(37))(d, 16, (u32)xfCur[8]); tex0Deferred = 0; }
  if (worldDeferred) { if (!lzWorld) ((F2_)O(37))(d, 256, (u32)xfCur[16]); worldDeferred = 0; }
  if (tfDeferred || (devTfKnown && rsKnownCur[60] && devTf != rsCur[60])) { ((F2_)O(50))(d, 60, rsCur[60]); devTf = rsCur[60]; devTfKnown = 1; tfDeferred = 0; }
}
static void drawBatch(void) {
  u32 n = pendN, prims = pendVerts / 3; pendN = 0;
  int allSame = 1; if (!pendExp) for (u32 i = 1; i < n; i++) if (pendFactor[i] != pendFactor[0]) { allSame = 0; break; }
  void* d = theDev;
  if (pendExp || (pendTf == 2 && !allSame && dbgSkip < 2)) {
    // expand: insert the factor as the diffuse colour of every vertex
    u32 ins = diffuseOffset(pendFvf), st = pendStride, ns = st + 4; u8* src = mA; u8* dst = mB;
    if (!pendExp) for (u32 i = 0; i < n; i++) {
      u32 c = pendFactor[i];
      for (u32 v = 0; v < pendCnt[i]; v++) { cpy4(dst, src, ins); *(u32*)(dst + ins) = c; cpy4(dst + ins + 4, src + ins, st - ins); src += st; dst += ns; }
    }
    if (lazyOn) {
      if (!pendIs3d) restoreFor2d();
      int same_ = lzN == tfN;
      for (u32 k = 0; same_ && k < tfN; k++) if (lzSt[k] != tfStage[k] || lzArg[k] != tfArg[k] || lzVal[k] != ((tssGameArg(tfStage[k], tfArg[k]) & ~15u) | 0)) same_ = 0;
      if (!same_) {
        if (lzN) { for (u32 k = 0; k < lzN; k++) ((F3_)O(63))(d, lzSt[k], lzArg[k], tssGameArg(lzSt[k], lzArg[k])); lzN = 0; }
        for (u32 k = 0; k < tfN; k++) { u32 v = (tssGameArg(tfStage[k], tfArg[k]) & ~15u) | 0; ((F3_)O(63))(d, tfStage[k], tfArg[k], v); lzSt[k] = tfStage[k]; lzArg[k] = tfArg[k]; lzVal[k] = v; }
        lzN = tfN;
      }
      if (!lzFvf || lzFvfVal != (pendFvf | 0x40)) { ((F1_)O(76))(d, pendFvf | 0x40); lzFvf = 1; lzFvfVal = pendFvf | 0x40; }
      if (!dbgNoDraw) { u32 t_ = profOn > 1 ? qnow() : 0; ((F4_)O(72))(d, 4, prims, (u32)(pendExp ? mA : mB), ns); if (profOn > 1) S.pDraw += qnow() - t_; }
      S.mPromoted++; S.mEmit++;
      return;
    }
    u32 saved[16];
    ((F1_)O(76))(d, pendFvf | 0x40);
    for (u32 k = 0; k < tfN; k++) { saved[k] = tssCur[tfStage[k] * 32 + tfArg[k]]; if (!tssKnownCur[tfStage[k] * 32 + tfArg[k]]) saved[k] = 3; ((F3_)O(63))(d, tfStage[k], tfArg[k], (saved[k] & ~15u) | 0); }
    if (!dbgNoDraw) { u32 t_ = profOn > 1 ? qnow() : 0; ((F4_)O(72))(d, 4, prims, (u32)mB, ns); if (profOn > 1) S.pDraw += qnow() - t_; }
    for (u32 k = 0; k < tfN; k++) ((F3_)O(63))(d, tfStage[k], tfArg[k], saved[k]);
    ((F1_)O(76))(d, pendFvf);
    S.mPromoted++; S.mEmit++;
    return;
  }
  // one factor for the whole batch (or the factor is unused): draw as it is, with that factor set if it differs
  // the device's factor may be older or newer than this batch's (sets inside a batch are deferred): set the batch's own
  if (pendTf != 1 && (!devTfKnown || devTf != pendFactor[0]) && (devTfKnown || rsKnownCur[60])) { ((F2_)O(50))(d, 60, pendFactor[0]); devTf = pendFactor[0]; devTfKnown = 1; }
  if (lazyOn) { restoreArgsFvf(); if (!pendIs3d) restoreFor2d(); }
  if (!dbgNoDraw) { u32 t_ = profOn > 1 ? qnow() : 0; ((F4_)O(72))(d, 4, prims, (u32)mA, pendStride); if (profOn > 1) S.pDraw += qnow() - t_; }
  S.mEmit++;
}
void flushFromThunk(void) { flushPending(F_CALL); if (lazyOn) restoreLazy(); }
static void restoreArgsFvf(void) {
  void* d = theDev;
  if (lzN) { for (u32 k = 0; k < lzN; k++) ((F3_)O(63))(d, lzSt[k], lzArg[k], tssGameArg(lzSt[k], lzArg[k])); lzN = 0; }
  if (lzFvf) { ((F1_)O(76))(d, vsCur); lzFvf = 0; }
}
static void restoreLazy(void) {
  void* d = theDev;
  if (lzWorld) { ((F2_)O(37))(d, 256, (u32)xfCur[16]); lzWorld = 0; }
  if (lzTtff) { ((F3_)O(63))(d, 0, 24, tssKnownCur[24] ? tssCur[24] : 0); lzTtff = 0; }
  restoreArgsFvf();
  if (lzStream) { if (strmKnown && strmCur) ((F3_)O(83))(d, 0, (u32)strmCur, strideCur); lzStream = 0; }
}
// a DrawPrimitiveUP batch: pre-transformed vertices ignore WORLD (it may stay in batch mode); untransformed ones need the
// game's WORLD; the texture transform is given back in both cases
static void restoreFor2d(void) {
  void* d = theDev;
  if (lzWorld && (pendFvf & 0xE) != 4) { ((F2_)O(37))(d, 256, (u32)xfCur[16]); lzWorld = 0; }
  if (lzTtff) { ((F3_)O(63))(d, 0, 24, tssKnownCur[24] ? tssCur[24] : 0); lzTtff = 0; }
}
#define RESTORE() do { if (lazyOn) restoreLazy(); } while (0)
#define FL(r) do { if (pendN) flushPending(r); } while (0)
// one draw into a batch whose vertices get the factor as diffuse colour right away (same triangles as below)
static void appendExp(u32 type, u32 prims, const u8* data, u32 stride, u32 fvf) {
  u32 c = rsKnownCur[60] ? rsCur[60] : 0xFFFFFFFFu; u32* o = (u32*)(mA + pendBytes);
  u32 verts = prims * 3, sd = stride >> 2, ins = diffuseOffset(fvf) >> 2;
  if (type == 5 && prims == 2 && sd == 5 && ins == 3) {          // XYZ sprite
    const u32* a = (const u32*)data; const u32* e = a + 5; const u32* f = a + 10; const u32* g = a + 15;
#define V5(k, s) o[k] = s[0]; o[k + 1] = s[1]; o[k + 2] = s[2]; o[k + 3] = c; o[k + 4] = s[3]; o[k + 5] = s[4];
    V5(0, a) V5(6, e) V5(12, f) V5(18, e) V5(24, g) V5(30, f)
  } else if (type == 5 && prims == 2 && sd == 6 && ins == 4) {   // XYZRHW sprite
    const u32* a = (const u32*)data; const u32* e = a + 6; const u32* f = a + 12; const u32* g = a + 18;
#define V6(k, s) o[k] = s[0]; o[k + 1] = s[1]; o[k + 2] = s[2]; o[k + 3] = s[3]; o[k + 4] = c; o[k + 5] = s[4]; o[k + 6] = s[5];
    V6(0, a) V6(7, e) V6(14, f) V6(21, e) V6(28, g) V6(35, f)
  } else for (u32 t = 0; t < prims; t++) {
    u32 i[3];
    if (type == 4) { i[0] = t * 3; i[1] = i[0] + 1; i[2] = i[0] + 2; }
    else if (type == 5) { i[0] = t; i[1] = t + 1 + (t & 1); i[2] = t + 2 - (t & 1); }
    else { i[0] = 0; i[1] = t + 1; i[2] = t + 2; }
    for (int k = 0; k < 3; k++) { const u32* s_ = (const u32*)data + i[k] * sd; for (u32 j = 0; j < sd; j++) { if (j == ins) *o++ = c; *o++ = s_[j]; } if (ins == sd) *o++ = c; }
  }
  pendCnt[pendN] = (u16)verts; pendN++; pendBytes += verts * (stride + 4); pendVerts += verts;
}
// returns 1 when the draw went into the batch
static int addPending(u32 type, u32 prims, const u8* data, u32 stride) {
  if (type < 4 || type > 6 || !prims || prims > 4000 || !stride || stride > 256 || (stride & 3) || !data) return 0;
  u32 verts = prims * 3, bytes = verts * stride;
  if (bytes > BATCHMAX) return 0;
  if (pendN && pendIs3d) flushPending(F_KIND);
  if (pendN && stride != pendStride) flushPending(F_STRIDE);
  if (pendN && (pendBytes + bytes + verts * 4 > BATCHMAX || pendN >= MAXPEND)) flushPending(F_FULL);
  if (!pendN) { pendBytes = 0; pendVerts = 0; pendStride = stride; pendFvf = vsCur; pendTf = currentTfMode(stride); pendIs3d = 0; pendExp = lazyOn && pendTf == 2 && !dbgSkip; }
  if (pendExp) { appendExp(type, prims, data, stride, vsCur); S.mBatched++; return 1; }
  u8* out = mA + pendBytes;
  for (u32 t = 0; t < prims; t++) {
    u32 a, b, c;
    if (type == 4) { a = t * 3; b = a + 1; c = a + 2; }
    else if (type == 5) { if (t & 1) { a = t; b = t + 2; c = t + 1; } else { a = t; b = t + 1; c = t + 2; } }   // same vertex order as the API uses for strip triangles (Vulkan: i, i+1+i%2, i+2-i%2)
    else { a = 0; b = t + 1; c = t + 2; }
    cpy4(out, data + a * stride, stride); out += stride;
    cpy4(out, data + b * stride, stride); out += stride;
    cpy4(out, data + c * stride, stride); out += stride;
  }
  pendFactor[pendN] = rsKnownCur[60] ? rsCur[60] : 0xFFFFFFFFu; pendCnt[pendN] = (u16)verts; pendN++;
  pendBytes += bytes; pendVerts += verts; S.mBatched++;
  return 1;
}

// DrawPrimitive(list/strip/fan) from a small vertex buffer whose contents we hold: transform the vertices by
// WORLD (and the stage-0 texture matrix when TEXTURETRANSFORMFLAGS is COUNT2) and append them to a batch that is
// drawn with WORLD = identity and the texture transform off. Only for fixed-function, unlit XYZ vertices with one
// texture coordinate set, where that is the same computation the pipeline does.
static u32 stateGet(u32 st, int* ok) { if (rsKnownCur[st]) return rsCur[st]; if (!defaultsValid) { *ok = 0; return 0; } return 0; }
static int addPending3d(u32 type, u32 start, u32 prims) {
  if (!merge3dOn) return 0;
  if (type < 4 || type > 6 || !prims || prims > 4000) { S.m3dNo[5]++; return 0; }
  int vi = strmKnown ? vbFind(strmCur) : -1;
  if (vi < 0 || !vbs[vi].valid) { S.m3dNo[0]++; return 0; }
  u32 fvf = vsCur, stride = strideCur;
  if (!vsKnown || fvf >= 0x10000 || (fvf & 0xE) != 2 || (fvf & 0x30) || ((fvf >> 8) & 15) != 1 || fvfStride(fvf) != stride) { S.m3dNo[1]++; return 0; }
  int ok = 1;
  u32 lighting = rsKnownCur[137] ? rsCur[137] : (defaultsValid ? 1 : 2);
  u32 vblend = stateGet(151, &ok);
  int ok2 = 1; u32 tci = tssGet(0, 11, &ok2); u32 ttff = tssKnownCur[24] ? tssCur[24] : (defaultsValid ? 0 : 99); u32 c1 = tssGet(1, 1, &ok2);
  if (!ok || !ok2 || lighting != 0 || vblend != 0 || tci != 0 || (ttff != 0 && ttff != 2) || c1 != 1 || (psKnown && psCur)) { S.m3dNo[2]++; return 0; }
  if (!xfKnown[16] || (ttff == 2 && !xfKnown[8])) { S.m3dNo[3]++; return 0; }
  const float* W = (const float*)xfCur[16]; const float* T = (const float*)xfCur[8];
  if (W[3] != 0.0f || W[7] != 0.0f || W[11] != 0.0f || W[15] != 1.0f) { S.m3dNo[3]++; return 0; }
  u32 verts = prims * 3, bytes = verts * stride, need = (start + (type == 4 ? prims * 3 : prims + 2)) * stride;
  if (need > vbs[vi].len || bytes > BATCHMAX) { S.m3dNo[4]++; return 0; }
  if (pendN && (!pendIs3d || pendExp || stride != pendStride || fvf != pendFvf || ttff != pendTtff)) flushPending(F_KIND);
  if (pendN && (pendBytes + bytes > BATCHMAX || pendN >= MAXPEND)) flushPending(F_FULL);
  if (!pendN) { pendExp = 0; pendBytes = 0; pendVerts = 0; pendStride = stride; pendFvf = fvf; pendTf = currentTfMode(stride); pendIs3d = 1; pendTtff = ttff; firstType = type; firstStart = start; firstPrims = prims; sentSinceFirst = 0; }
  if (dbgSkip) { pendFactor[pendN] = rsKnownCur[60] ? rsCur[60] : 0xFFFFFFFFu; pendCnt[pendN] = (u16)verts; pendN++; pendVerts += verts; S.mBatched++; S.mBatched3d++; return 1; }
  u32 texOff = 12 + ((fvf & 0x40) ? 4 : 0) + ((fvf & 0x80) ? 4 : 0);
  const u8* src = vbs[vi].data + start * stride; u8* out = mA + pendBytes;
  // every distinct vertex is transformed once (a strip of 2 triangles uses 4 vertices for its 6 corners)
  u32 nv = type == 4 ? prims * 3 : prims + 2, sd = stride >> 2, to = texOff >> 2;
  float w0 = W[0], w1 = W[1], w2 = W[2], w4 = W[4], w5 = W[5], w6 = W[6], w8 = W[8], w9 = W[9], w10 = W[10], w12 = W[12], w13 = W[13], w14 = W[14];
  float t0 = 0, t1 = 0, t4 = 0, t5 = 0, t8 = 0, t9 = 0; if (ttff == 2) { t0 = T[0]; t1 = T[1]; t4 = T[4]; t5 = T[5]; t8 = T[8]; t9 = T[9]; }
  for (u32 i = 0; i < nv; i++) {
    const float* p = (const float*)(src + i * stride); float* o = tmpV + i * sd;
    float x = p[0], y = p[1], z = p[2];
    o[0] = x * w0 + y * w4 + z * w8 + w12;
    o[1] = x * w1 + y * w5 + z * w9 + w13;
    o[2] = x * w2 + y * w6 + z * w10 + w14;
    for (u32 k = 3; k < sd; k++) ((u32*)o)[k] = ((const u32*)p)[k];
    if (ttff == 2) {   // two texture coordinates: D3D uses the third matrix row as the translation
      float u = p[to], v = p[to + 1];
      o[to] = u * t0 + v * t4 + t8;
      o[to + 1] = u * t1 + v * t5 + t9;
    }
  }
  for (u32 t = 0; t < prims; t++) {
    u32 i0, i1, i2;
    if (type == 4) { i0 = t * 3; i1 = i0 + 1; i2 = i0 + 2; }
    else if (type == 5) { if (t & 1) { i0 = t; i1 = t + 2; i2 = t + 1; } else { i0 = t; i1 = t + 1; i2 = t + 2; } }
    else { i0 = 0; i1 = t + 1; i2 = t + 2; }
    cpy4(out, tmpV + i0 * sd, stride); out += stride;
    cpy4(out, tmpV + i1 * sd, stride); out += stride;
    cpy4(out, tmpV + i2 * sd, stride); out += stride;
  }
  pendFactor[pendN] = rsKnownCur[60] ? rsCur[60] : 0xFFFFFFFFu; pendCnt[pendN] = (u16)verts; pendN++;
  pendBytes += bytes; pendVerts += verts; S.mBatched++; S.mBatched3d++;
  return 1;
}

static void markRS(u32 i) { if (!rsTf[i]) { rsTf[i] = 1; if (rsTn < 64) rsT[rsTn++] = (u16)i; else rsAll = 1; } }
static void markTSS(u32 i) { if (!tssTf[i]) { tssTf[i] = 1; if (tssTn < 64) tssT[tssTn++] = (u16)i; else tssAll = 1; } }
static void invalidateAll(void) {
  memset(rsKnownCur, 0, sizeof rsKnownCur); memset(tssKnownCur, 0, sizeof tssKnownCur); memset(texKnownCur, 0, sizeof texKnownCur);
  memset(xfKnown, 0, sizeof xfKnown); vpKnown = 0; matKnown = 0; memset(lightKnown, 0, sizeof lightKnown); lightEnKnown = 0; vsKnown = psKnown = 0; memset(vscKnown, 0, sizeof vscKnown); strmKnown = 0; idxKnown = 0;
  for (u32 i = 0; i < 256; i++) { rsTf[i] = 1; tssTf[i] = 1; } rsAll = tssAll = 1; texTouched = 0xFF; dirty |= 0xFFFF; defaultsValid = 0; devTfKnown = 0;
}

static HR WINAPI h_Present(void* d, u32 a, u32 b, u32 c, u32 e) {
  u32 tp = 0;
  if (profOn) {
    tp = qnow();
    if (tPresStart) { S.pFrame += tp - tPresStart; S.pFrames++; if (haveEnd) S.pPost += tp - tEndScene; else if (frameOpen) S.pRender += tp - tFirst; }
    tPresStart = tp;
  }
  FL(F_FRAME);
  endRuns(); S.frames++; frameNo++;
  if (!traced && trN >= 300) { dumpTrace(); traced = 1; }
  if (!traced) trN = 0;
  HR r = 0;
  if (skipThis) S.dropped++; else if (profOn) { u32 t_ = qnow(); r = ((F4_)O(15))(d, a, b, c, e); tPresEnd = qnow(); S.pPresent += tPresEnd - t_; frameOpen = 0; haveEnd = 0; } else r = ((F4_)O(15))(d, a, b, c, e);
  skipThis = (mode == 2 && (frameNo % skipN) != 0);
  u32 now = GetTickCount();
  if (lastPresent) { u32 dt = now - lastPresent; S.ft[dt <= 17 ? 0 : dt <= 25 ? 1 : dt <= 34 ? 2 : dt <= 50 ? 3 : dt <= 100 ? 4 : 5]++; if (dt > S.ftMax) S.ftMax = dt; }
  lastPresent = now;
  if (!lastReport) lastReport = now;
  if (now - lastReport >= reportMs) { report(now - lastReport); lastReport = GetTickCount(); }
  return r;
}
static HR WINAPI h_Reset(void* d, u32 pp) { FL(F_FRAME); RESTORE(); endRuns(); invalidateAll(); for (int i = 0; i < VBS; i++) vbs[i].valid = 0; return ((F1_)O(14))(d, pp); }
static HR WINAPI h_BeginScene(void* d) { MARK(); FL(F_FRAME); S.begins++; return ((HR (WINAPI*)(void*))O(34))(d); }
static HR WINAPI h_EndScene(void* d) {
  MARK(); FL(F_FRAME); HR r = ((HR (WINAPI*)(void*))O(35))(d);
  if (profOn && !haveEnd) { tEndScene = qnow(); S.pRender += tEndScene - tFirst; haveEnd = 1; }
  return r;
}
static HR WINAPI h_Clear(void* d, u32 n, u32 rects, u32 flags, u32 color, u32 z, u32 st) {
  MARK(); FL(F_FRAME); S.clears++; endRuns(); dirty |= C_OTHER;
  if (skipThis) { S.dropped++; return 0; }
  HR r; DEV(r = ((F6_)O(36))(d, n, rects, flags, color, z, st)); return r;
}
static HR WINAPI h_SetRenderTarget(void* d, u32 a, u32 b) { FL(F_STATE); S.srt++; dirty |= C_RT; return ((F2_)O(31))(d, a, b); }
static HR WINAPI h_CopyRects(void* d, u32 a, u32 b, u32 c, u32 e, u32 f) { FL(F_LOCK); S.copy++; dirty |= C_OTHER; return ((F5_)O(28))(d, a, b, c, e, f); }
static HR WINAPI h_UpdateTexture(void* d, u32 a, u32 b) { FL(F_LOCK); S.copy++; dirty |= C_OTHER; return ((F2_)O(29))(d, a, b); }
static int xfIndex(u32 t) { if (t < 8) return (int)t; if (t >= 16 && t < 24) return (int)t - 8; if (t == 256) return 16; return -1; }
static HR WINAPI h_SetTransform(void* d, u32 t, u32 m) {
  MARK(); S.sxf++; int i = xfIndex(t);
  if (i >= 0 && m) {
    if (xfKnown[i] && same(xfCur[i], (const void*)m, 64)) S.sxfRed++;
    else {
      int keep = pendN && pendIs3d && (t == 256 || t == 16);
      if (!keep) FL(F_STATE);
      memcpy(xfCur[i], (const void*)m, 64); xfKnown[i] = 1; dirty |= C_XF;
      if (keep && deferOn) { if (t == 256) worldDeferred = 1; else tex0Deferred = 1; S.deferred++; return 0; }   // baked into the batch; sent at the flush
      if (keep) sentSinceFirst = 1;
    }
    if (t == 256 && lzWorld) return 0;   // device is in batch mode: sent at restore
    if (!((t == 256 && worldDeferred) || (t == 16 && tex0Deferred))) PASS(((F2_)O(37))(d, t, m));
    return 0;
  }
  FL(F_STATE); dirty |= C_XF;
  PASS(((F2_)O(37))(d, t, m));
}
static HR WINAPI h_MultiplyTransform(void* d, u32 t, u32 m) { FL(F_STATE); RESTORE(); S.sxf++; if (xfIndex(t) >= 0) xfKnown[xfIndex(t)] = 0; dirty |= C_XF; return ((F2_)O(39))(d, t, m); }
static HR WINAPI h_SetViewport(void* d, u32 v) {
  MARK(); S.svp++; if (v && vpKnown && same(vpCur, (const void*)v, 24)) S.svpRed++; else { FL(F_STATE); if (v) { cpy4(vpCur, (const void*)v, 24); vpKnown = 1; } dirty |= C_VP; }
  PASS(((F1_)O(40))(d, v));
}
static HR WINAPI h_SetMaterial(void* d, u32 m) {
  S.smat++; if (m && matKnown && same(matCur, (const void*)m, 68)) { } else { FL(F_STATE); if (m) { cpy4(matCur, (const void*)m, 68); matKnown = 1; } dirty |= C_MAT; }
  return ((F1_)O(42))(d, m);
}
static HR WINAPI h_SetLight(void* d, u32 i, u32 l) {
  S.slight++; if (i < 8 && l && lightKnown[i] && same(lightCur[i], (const void*)l, 104)) { } else { FL(F_STATE); if (i < 8 && l) { cpy4(lightCur[i], (const void*)l, 104); lightKnown[i] = 1; } dirty |= C_LIGHT; }
  return ((F2_)O(44))(d, i, l);
}
static HR WINAPI h_LightEnable(void* d, u32 i, u32 on) {
  S.slen++;
  if (i < 8) { u32 bit = 1u << i; u32 cur = on ? bit : 0; if (!(lightEnKnown & bit) || (lightEn & bit) != cur) { FL(F_STATE); lightEn = (lightEn & ~bit) | cur; lightEnKnown |= bit; dirty |= C_LIGHT; } }
  else { FL(F_STATE); dirty |= C_LIGHT; }
  return ((F2_)O(46))(d, i, on);
}
static HR WINAPI h_SetClipPlane(void* d, u32 i, u32 p) { FL(F_STATE); dirty |= C_OTHER; return ((F2_)O(48))(d, i, p); }
static HR WINAPI h_SetRenderState(void* d, u32 s, u32 v) {
  MARK(); S.srs++;
  if (s < 256) {
    if (rsKnownCur[s] && rsCur[s] == v) { S.srsRed++; if (s != 60 || !tfDeferred) PASS(((F2_)O(50))(d, s, v)); return 0; }
    // a new texture factor can stay inside the batch when the batch was opened as "factor unused" or "movable"
    int keep = pendN && s == 60 && rsKnownCur[60] && pendTf != 0;
    if (pendN && !keep) flushPending(F_STATE);
    rsCur[s] = v; rsKnownCur[s] = 1; markRS(s);
    if (keep && deferOn) { tfDeferred = 1; S.deferred++; return 0; }   // sent at the next flush, if still needed
    if (keep) sentSinceFirst = 1;
    if (s == 60) { devTf = v; devTfKnown = 1; tfDeferred = 0; }
  } else { FL(F_STATE); dirty |= C_RS; }
  PASS(((F2_)O(50))(d, s, v));
}
static HR WINAPI h_ApplyStateBlock(void* d, u32 t) { FL(F_STATE); RESTORE(); invalidateAll(); S.other++; return ((F1_)O(54))(d, t); }
static HR WINAPI h_SetTexture(void* d, u32 st, u32 t) {
  MARK(); S.stex++;
  if (st < 8) { if (texKnownCur[st] && texCur[st] == (void*)t) S.stexRed++; else { FL(F_STATE); texCur[st] = (void*)t; texKnownCur[st] = 1; texTouched |= 1u << st; } }
  else { FL(F_STATE); dirty |= C_TEX; }
  PASS(((F2_)O(61))(d, st, t));
}
static int lzHeldTss(u32 st, u32 type) { if (st == 0 && type == 24 && lzTtff) return 1; for (u32 k = 0; k < lzN; k++) if (lzSt[k] == st && lzArg[k] == type) return 1; return 0; }
static HR WINAPI h_SetTextureStageState(void* d, u32 st, u32 type, u32 v) {
  MARK(); S.stss++; u32 id = st * 32 + type;
  if (st < 8 && type < 32) { if (tssKnownCur[id] && tssCur[id] == v) S.stssRed++; else { FL(F_STATE); tssCur[id] = v; tssKnownCur[id] = 1; markTSS(id); } }
  else { FL(F_STATE); dirty |= C_TSS; }
  if (lazyOn && st < 8 && type < 32 && lzHeldTss(st, type)) return 0;
  PASS(((F3_)O(63))(d, st, type, v));
}
static int dropDraw(void) { if (mode == 1 || skipThis) { S.dropped++; return 1; } return 0; }
static HR WINAPI h_DrawPrimitive(void* d, u32 type, u32 start, u32 prims) {
  MARK();
  onDraw(0, type, prims, strideCur, start); if (dropDraw()) return 0;
  if (mode == 3) { u32 t_ = profOn > 1 ? qnow() : 0; int b_ = addPending3d(type, start, prims); if (profOn > 1) S.pWrap += qnow() - t_; if (b_) return 0; }
  FL(F_DRAW); RESTORE(); if (mode == 3) S.mEmit++; HR r; DEV(r = ((F3_)O(70))(d, type, start, prims)); return r;
}
static HR WINAPI h_DrawIndexedPrimitive(void* d, u32 type, u32 minIdx, u32 numVerts, u32 startIdx, u32 prims) {
  MARK();
  onDraw(1, type, prims, strideCur, startIdx); if (dropDraw()) return 0; FL(F_DRAW); RESTORE(); if (mode == 3) S.mEmit++; HR r; DEV(r = ((F5_)O(71))(d, type, minIdx, numVerts, startIdx, prims)); return r;
}
static HR WINAPI h_DrawPrimitiveUP(void* d, u32 type, u32 prims, u32 data, u32 stride) {
  MARK();
  onDraw(2, type, prims, stride, data);
  strmKnown = 0;   // DrawPrimitiveUP leaves stream 0 unset
  if (dropDraw()) return 0;
  if (mode == 3) { u32 t_ = profOn > 1 ? qnow() : 0; int b_ = addPending(type, prims, (const u8*)data, stride); if (profOn > 1) S.pWrap += qnow() - t_; if (b_) return 0; }
  FL(F_DRAW); RESTORE(); lzStream = 0; if (mode == 3) S.mEmit++;
  HR r; DEV(r = ((F4_)O(72))(d, type, prims, data, stride)); return r;
}
static HR WINAPI h_DrawIndexedPrimitiveUP(void* d, u32 type, u32 minIdx, u32 numVerts, u32 prims, u32 idxData, u32 idxFmt, u32 vdata, u32 stride) {
  MARK();
  onDraw(3, type, prims, stride, vdata); strmKnown = 0; idxKnown = 0;
  if (dropDraw()) return 0;
  FL(F_DRAW); RESTORE(); lzStream = 0; if (mode == 3) S.mEmit++;
  HR r; DEV(r = ((HR (WINAPI*)(void*, u32, u32, u32, u32, u32, u32, u32, u32))O(73))(d, type, minIdx, numVerts, prims, idxData, idxFmt, vdata, stride)); return r;
}
static HR WINAPI h_SetVertexShader(void* d, u32 h) {
  MARK(); S.svs++; if (vsKnown && vsCur == h) S.svsRed++; else { FL(F_STATE); vsCur = h; vsKnown = 1; dirty |= C_VS; }
  if (lzFvf) return 0;
  PASS(((F1_)O(76))(d, h));
}
static HR WINAPI h_SetVertexShaderConstant(void* d, u32 reg, u32 data, u32 count) {
  S.svsc++;
  if (data && reg + count <= 96) {
    int allSame = 1; for (u32 i = 0; i < count; i++) if (!vscKnown[reg + i] || !same(&vscCur[(reg + i) * 4], (const float*)data + i * 4, 16)) { allSame = 0; break; }
    if (allSame) S.svscRed++; else { FL(F_STATE); cpy4(&vscCur[reg * 4], (const void*)data, count * 16); for (u32 i = 0; i < count; i++) vscKnown[reg + i] = 1; dirty |= C_VSC; }
  } else { FL(F_STATE); dirty |= C_VSC; }
  return ((F3_)O(79))(d, reg, data, count);
}
static HR WINAPI h_SetStreamSource(void* d, u32 n, u32 vb, u32 stride) {
  MARK(); S.sstream++; FL(F_STATE);
  if (n == 0) { if (strmKnown && strmCur == (void*)vb && strideCur == stride) S.sstreamRed++; else { strmCur = (void*)vb; strideCur = stride; strmKnown = 1; dirty |= C_STREAM; } }
  else dirty |= C_STREAM;
  if (n == 0 && lzStream) return 0;
  PASS(((F3_)O(83))(d, n, vb, stride));
}
static HR WINAPI h_SetIndices(void* d, u32 ib, u32 base) {
  S.sidx++; FL(F_STATE); if (idxKnown && idxCur == (void*)ib && idxBase == base) S.sidxRed++; else { idxCur = (void*)ib; idxBase = base; idxKnown = 1; dirty |= C_IDX; }
  return ((F2_)O(85))(d, ib, base);
}
static HR WINAPI h_SetPixelShader(void* d, u32 h) {
  S.sps++; if (psKnown && psCur == h) S.spsRed++; else { FL(F_STATE); psCur = h; psKnown = 1; dirty |= C_PS; }
  return ((F1_)O(88))(d, h);
}
static HR WINAPI h_SetPixelShaderConstant(void* d, u32 reg, u32 data, u32 count) { FL(F_STATE); S.spsc++; dirty |= C_PSC; return ((F3_)O(91))(d, reg, data, count); }

// vertex / index buffer Lock (vtable 11), texture LockRect (16)
static void* vbOrigLock; static void* vbOrigUnlock; static void* ibOrigLock; static void* texOrigLock; static void* texOrigGetSurf;
static HR WINAPI h_VBLock(void* b, u32 off, u32 size, u32 pp, u32 flags) {
  FL(F_LOCK); S.locksVB++; if (size) S.lockBytes += size; else S.lockWhole++;
  if (flags & 0x2000) S.discard++; if (flags & 0x1000) S.nooverwrite++; if (flags & 0x10) S.readonly++; else dirty |= C_LOCK;
  HR r = ((F4_)vbOrigLock)(b, off, size, pp, flags);
  int vi = vbFind(b);
  if (vi >= 0) { if (r >= 0 && pp && !(flags & 0x10)) { vbs[vi].lockPtr = *(u8**)pp; vbs[vi].lockOff = off; vbs[vi].lockSize = size ? size : vbs[vi].len - off; } else vbs[vi].lockPtr = 0; }
  return r;
}
static HR WINAPI h_VBUnlock(void* b) {
  int vi = vbFind(b);
  if (vi >= 0 && vbs[vi].lockPtr) {
    u32 off = vbs[vi].lockOff, size = vbs[vi].lockSize;
    if (off < vbs[vi].len && off + size <= vbs[vi].len) {
      memcpy(vbs[vi].data + off, vbs[vi].lockPtr, size);   // the buffer's new contents, as the game wrote them
      if (off == 0 && size == vbs[vi].len) vbs[vi].valid = 1;
    } else vbs[vi].valid = 0;
    vbs[vi].lockPtr = 0;
  }
  return ((HR (WINAPI*)(void*))vbOrigUnlock)(b);
}
static HR WINAPI h_IBLock(void* b, u32 off, u32 size, u32 pp, u32 flags) {
  FL(F_LOCK); S.locksIB++; if (size) S.lockBytes += size; else S.lockWhole++;
  if (flags & 0x2000) S.discard++; if (flags & 0x1000) S.nooverwrite++; if (flags & 0x10) S.readonly++; else dirty |= C_LOCK;
  return ((F4_)ibOrigLock)(b, off, size, pp, flags);
}
static HR WINAPI h_TexLockRect(void* t, u32 level, u32 lr, u32 rect, u32 flags) { FL(F_LOCK); dirty |= C_OTHER; return ((F4_)texOrigLock)(t, level, lr, rect, flags); }
static HR WINAPI h_TexGetSurfaceLevel(void* t, u32 level, u32 pp) { FL(F_LOCK); return ((F2_)texOrigGetSurf)(t, level, pp); }

// ---- generic thunks: every device method we do not hook flushes the batch, then jumps to the original ----
#define T1(i) __asm__(".text\n.globl _thk" #i "\n_thk" #i ":\n pushal\n pushfl\n call _flushFromThunk\n popfl\n popal\n jmp *(_g_orig+4*" #i ")\n");
#define T10(a) T1(a##0) T1(a##1) T1(a##2) T1(a##3) T1(a##4) T1(a##5) T1(a##6) T1(a##7) T1(a##8) T1(a##9)
T1(0) T1(1) T1(2) T1(3) T1(4) T1(5) T1(6) T1(7) T1(8) T1(9)
T10(1) T10(2) T10(3) T10(4) T10(5) T10(6) T10(7) T10(8)
T1(90) T1(91) T1(92) T1(93) T1(94) T1(95) T1(96)
#define D1(i) void thk##i(void);
#define D10(a) D1(a##0) D1(a##1) D1(a##2) D1(a##3) D1(a##4) D1(a##5) D1(a##6) D1(a##7) D1(a##8) D1(a##9)
D1(0) D1(1) D1(2) D1(3) D1(4) D1(5) D1(6) D1(7) D1(8) D1(9) D10(1) D10(2) D10(3) D10(4) D10(5) D10(6) D10(7) D10(8) D1(90) D1(91) D1(92) D1(93) D1(94) D1(95) D1(96)
#define A1(i) (void*)thk##i,
#define A10(a) A1(a##0) A1(a##1) A1(a##2) A1(a##3) A1(a##4) A1(a##5) A1(a##6) A1(a##7) A1(a##8) A1(a##9)
static void* const thunks[97] = { A1(0) A1(1) A1(2) A1(3) A1(4) A1(5) A1(6) A1(7) A1(8) A1(9) A10(1) A10(2) A10(3) A10(4) A10(5) A10(6) A10(7) A10(8) A1(90) A1(91) A1(92) A1(93) A1(94) A1(95) A1(96) };

// ---- patching ----
static int patchSlot(void** vt, int idx, void* hook, void** save) {
  if (vt[idx] == hook) return 1;   // already ours (a second object sharing the vtable): keep the saved original
  u32 old; if (!VirtualProtect(&vt[idx], 4, 4 /*PAGE_READWRITE*/, &old)) return 0;
  *save = vt[idx]; vt[idx] = hook; VirtualProtect(&vt[idx], 4, old, &old); return 1;
}
static void** devVt; static void** vbVt; static void** ibVt; static void** texVt; static int patchFails;
static HR WINAPI h_CreateVertexBuffer(void* d, u32 len, u32 usage, u32 fvf, u32 pool, u32 ppVB) {
  FL(F_CALL);
  HR r = ((F5_)O(23))(d, len, usage, fvf, pool, ppVB); S.createVB++;
  if (r >= 0 && ppVB && *(void**)ppVB) {
    vbCreated(*(void**)ppVB, len);
    void** vt = **(void****)ppVB; if (vt != vbVt) { vbVt = vt; if (!patchSlot(vt, 11, (void*)h_VBLock, &vbOrigLock)) patchFails++; if (!patchSlot(vt, 12, (void*)h_VBUnlock, &vbOrigUnlock)) patchFails++; }
  }
  return r;
}
static HR WINAPI h_CreateIndexBuffer(void* d, u32 len, u32 usage, u32 fmt, u32 pool, u32 ppIB) {
  FL(F_CALL);
  HR r = ((F5_)O(24))(d, len, usage, fmt, pool, ppIB); S.createIB++;
  if (r >= 0 && ppIB && *(void**)ppIB) { void** vt = **(void****)ppIB; if (vt != ibVt) { ibVt = vt; if (!patchSlot(vt, 11, (void*)h_IBLock, &ibOrigLock)) patchFails++; } }
  return r;
}
static HR WINAPI h_CreateTexture(void* d, u32 w, u32 h, u32 levels, u32 usage, u32 fmt, u32 pool, u32 ppTex) {
  FL(F_CALL);
  HR r = ((HR (WINAPI*)(void*, u32, u32, u32, u32, u32, u32, u32))O(20))(d, w, h, levels, usage, fmt, pool, ppTex);
  if (r >= 0 && ppTex && *(void**)ppTex) { void** vt = **(void****)ppTex; if (vt != texVt) { texVt = vt; if (!patchSlot(vt, 16, (void*)h_TexLockRect, &texOrigLock)) patchFails++; if (!patchSlot(vt, 15, (void*)h_TexGetSurfaceLevel, &texOrigGetSurf)) patchFails++; } }
  return r;
}
#define PD(i, fn) do { if (!patchSlot(vt, i, (void*)fn, &orig[i])) patchFails++; hooked[i] = 1; } while (0)
static void patchDevice(void* dev) {
  void** vt = *(void***)dev; if (vt == devVt) return; devVt = vt;
  u8 hooked[97]; memset(hooked, 0, sizeof hooked);
  PD(14, h_Reset); PD(15, h_Present); PD(20, h_CreateTexture); PD(23, h_CreateVertexBuffer); PD(24, h_CreateIndexBuffer);
  PD(28, h_CopyRects); PD(29, h_UpdateTexture); PD(31, h_SetRenderTarget); PD(34, h_BeginScene); PD(35, h_EndScene); PD(36, h_Clear);
  PD(37, h_SetTransform); PD(39, h_MultiplyTransform); PD(40, h_SetViewport); PD(42, h_SetMaterial); PD(44, h_SetLight); PD(46, h_LightEnable); PD(48, h_SetClipPlane);
  PD(50, h_SetRenderState); PD(54, h_ApplyStateBlock); PD(61, h_SetTexture); PD(63, h_SetTextureStageState);
  PD(70, h_DrawPrimitive); PD(71, h_DrawIndexedPrimitive); PD(72, h_DrawPrimitiveUP); PD(73, h_DrawIndexedPrimitiveUP);
  PD(76, h_SetVertexShader); PD(79, h_SetVertexShaderConstant); PD(83, h_SetStreamSource); PD(85, h_SetIndices); PD(88, h_SetPixelShader); PD(91, h_SetPixelShaderConstant);
  // merge mode only: the rest of the device methods flush the batch first (QueryInterface/AddRef/Release stay untouched)
  if (mode == 3) for (int i = 3; i < 97; i++) if (!hooked[i]) { if (!patchSlot(vt, i, thunks[i], &orig[i])) patchFails++; }
}
static void* d3dCreateDeviceOrig;
static HR WINAPI h_CreateDevice(void* d3d, u32 adapter, u32 type, u32 hwnd, u32 flags, u32 pp, u32 ppDev) {
  HR r = ((F6_)d3dCreateDeviceOrig)(d3d, adapter, type, hwnd, flags, pp, ppDev);
  if (r >= 0 && ppDev && *(void**)ppDev) {
    void* dev = *(void**)ppDev; theDev = dev; patchDevice(dev);
    ps("[d3d8wrap] device created hr="); ph((u32)r); ps(" hooks installed, failed patches="); pn((u32)patchFails); ps(" mode="); pn((u32)mode); flush();
  }
  return r;
}

// ---- direct lane (build t): the adaptive layer hands over 3D draws whose vertices it has already transformed ----
// v/k: the settings of the draw as the layer numbers them (render states 0..255, stage states 256 + stage * 32 + type for
// stages 0 and 1, then texture 0, texture 1, vertex shader); k = 0: the layer does not know the value, so ours counts.
// Returns 0: use the normal calls; 1: WORLD goes into the vertices; 2: WORLD and the stage-0 texture matrix.
// The same conditions as addPending3d, apart from the matrices and the buffer, which the layer checks itself.
int WINAPI AnyBakeOk_(const u32* v, const u8* k) {
  if (mode != 3 || !merge3dOn || !lazyOn || dbgSkip) return 0;
  int ok = 1; u32 id;
#define RS_(st, def) (k[st] ? v[st] : rsKnownCur[st] ? rsCur[st] : defaultsValid ? (def) : (ok = 0))
#define TS_(st, ty, def) (id = 256 + (st) * 32 + (ty), k[id] ? v[id] : tssKnownCur[(st) * 32 + (ty)] ? tssCur[(st) * 32 + (ty)] : defaultsValid ? (def) : (ok = 0))
  u32 lighting = RS_(137, 1), vblend = RS_(151, 0), tci = TS_(0, 11, 0), ttff = TS_(0, 24, 0), c1 = TS_(1, 1, 1), fvf = v[322];
  if (!ok || !k[322] || lighting || vblend || tci || (ttff && ttff != 2) || c1 != 1 || (psKnown && psCur)) return 0;
  if (fvf >= 0x10000 || (fvf & 0xE) != 2 || (fvf & 0x30) || ((fvf >> 8) & 15) != 1 || fvfStride(fvf) != v[324]) return 0;
  return ttff == 2 ? 2 : 1;
}
// one draw of such a kind; every setting except the factor has been set through the normal calls. data: the finished vertices.
void WINAPI AnyDrawBaked_(u32 type, u32 prims, const u8* data, u32 stride, u32 factor, u32 factorKnown) {
  MARK(); onDraw(0, type, prims, stride, 0);
  if (factorKnown && !(rsKnownCur[60] && rsCur[60] == factor)) h_SetRenderState(theDev, 60, factor);
  u32 fvf = vsCur, ttff = tssKnownCur[24] ? tssCur[24] : 0, verts = prims * 3, bytes = verts * stride;
  if (pendN && (!pendIs3d || stride != pendStride || fvf != pendFvf || ttff != pendTtff)) flushPending(F_KIND);
  if (pendN && (pendBytes + bytes + verts * 4 > BATCHMAX || pendN >= MAXPEND)) flushPending(F_FULL);
  if (!pendN) { pendBytes = 0; pendVerts = 0; pendStride = stride; pendFvf = fvf; pendTf = currentTfMode(stride); pendIs3d = 1; pendTtff = ttff; pendExp = pendTf == 2; }
  sentSinceFirst = 1;   // never replay a single draw as it was: the device has not been given its matrices
  if (pendExp) { appendExp(type, prims, data, stride, fvf); S.mBatched++; S.mBatched3d++; return; }
  u8* out = mA + pendBytes;
  if (type == 5 && prims == 2 && stride == 20) {   // a sprite: corners 0 1 2, 1 3 2
    u32* o = (u32*)out; const u32* a = (const u32*)data;
    for (int i = 0; i < 15; i++) o[i] = a[i];
    for (int i = 0; i < 5; i++) { o[15 + i] = a[5 + i]; o[20 + i] = a[15 + i]; o[25 + i] = a[10 + i]; }
  } else for (u32 t = 0; t < prims; t++) {
    u32 i0, i1, i2;
    if (type == 4) { i0 = t * 3; i1 = i0 + 1; i2 = i0 + 2; }
    else if (type == 5) { if (t & 1) { i0 = t; i1 = t + 2; i2 = t + 1; } else { i0 = t; i1 = t + 1; i2 = t + 2; } }
    else { i0 = 0; i1 = t + 1; i2 = t + 2; }
    cpy4(out, data + i0 * stride, stride); out += stride;
    cpy4(out, data + i1 * stride, stride); out += stride;
    cpy4(out, data + i2 * stride, stride); out += stride;
  }
  pendFactor[pendN] = rsKnownCur[60] ? rsCur[60] : 0xFFFFFFFFu; pendCnt[pendN] = (u16)verts; pendN++;
  pendBytes += bytes; pendVerts += verts; S.mBatched++; S.mBatched3d++;
}

// ---- config + entry points ----
static u32 num(const char* p) { u32 v = 0; while (*p >= '0' && *p <= '9') v = v * 10 + (u32)(*p++ - '0'); return v; }
static void readConfig(void) {
  int statsSet = -1;
  HANDLE h = CreateFileA("C:\\d3d8wrap.cfg", 0x80000000u, 1, 0, 3, 0, 0);
  if (!h || h == (HANDLE)-1) { ps("[d3d8wrap] no C:\\d3d8wrap.cfg, mode=log"); flush(); return; }
  char buf[257]; u32 n = 0; ReadFile(h, buf, 256, &n, 0); CloseHandle(h); buf[n] = 0;
  for (u32 i = 0; i + 5 < n; i++) {
    if (buf[i] == 'm' && buf[i + 1] == 'o' && buf[i + 2] == 'd' && buf[i + 3] == 'e' && buf[i + 4] == '=') mode = buf[i + 5] == 'd' ? 1 : buf[i + 5] == 's' ? 2 : buf[i + 5] == 'm' ? 3 : 0;
    if (i + 8 < n && buf[i] == 'p' && buf[i + 1] == 'r' && buf[i + 2] == 'o' && buf[i + 3] == 'm' && buf[i + 4] == 'o' && buf[i + 5] == 't' && buf[i + 6] == 'e' && buf[i + 7] == '=') promoteOn = buf[i + 8] != '0';
    if (i + 6 < n && buf[i] == 's' && buf[i + 1] == 't' && buf[i + 2] == 'a' && buf[i + 3] == 't' && buf[i + 4] == 's' && buf[i + 5] == '=') statsSet = buf[i + 6] != '0' ? 1 : 0;
    if (i + 5 < n && buf[i] == 's' && buf[i + 1] == 'k' && buf[i + 2] == 'i' && buf[i + 3] == 'p' && buf[i + 4] == '=') dbgSkip = buf[i + 5] - '0';
    if (i + 7 < n && buf[i] == 'n' && buf[i + 1] == 'o' && buf[i + 2] == 'd' && buf[i + 3] == 'r' && buf[i + 4] == 'a' && buf[i + 5] == 'w' && buf[i + 6] == '=') dbgNoDraw = buf[i + 7] != '0';
    if (i + 4 < n && buf[i] == 'm' && buf[i + 1] == '3' && buf[i + 2] == 'd' && buf[i + 3] == '=') merge3dOn = buf[i + 4] != '0';
    if (i + 5 < n && buf[i] == 'p' && buf[i + 1] == 'r' && buf[i + 2] == 'o' && buf[i + 3] == 'f' && buf[i + 4] == '=') profOn = buf[i + 5] - '0';
    if (i + 5 < n && buf[i] == 'h' && buf[i + 1] == 'o' && buf[i + 2] == 'l' && buf[i + 3] == 'd' && buf[i + 4] == '=') lazyOn = buf[i + 5] != '0';
    if (i + 6 < n && buf[i] == 'd' && buf[i + 1] == 'e' && buf[i + 2] == 'f' && buf[i + 3] == 'e' && buf[i + 4] == 'r' && buf[i + 5] == '=') deferOn = buf[i + 6] != '0';
    if (buf[i] == 'n' && buf[i + 1] == '=' && (i == 0 || buf[i - 1] == '\n')) { skipN = num(buf + i + 2); if (skipN < 1) skipN = 1; }
    if (i + 7 < n && buf[i] == 'r' && buf[i + 1] == 'e' && buf[i + 2] == 'p' && buf[i + 3] == 'o' && buf[i + 4] == 'r' && buf[i + 5] == 't' && buf[i + 6] == '=') { reportMs = num(buf + i + 7); if (reportMs < 1000) reportMs = 1000; }
  }
  statsOn = statsSet >= 0 ? statsSet : (mode != 3);
  if (mode != 3) lazyOn = 0;
  ps("[d3d8wrap] config: mode="); ps(mode == 0 ? "log" : mode == 1 ? "drop" : mode == 2 ? "skip" : "merge"); ps(" n="); pn(skipN); ps(" report="); pn(reportMs); ps(" promote="); pn((u32)promoteOn); ps(" m3d="); pn((u32)merge3dOn); ps(" defer="); pn((u32)deferOn); ps(" stats="); pn((u32)statsOn); ps(" prof="); pn((u32)profOn); ps(" hold="); pn((u32)lazyOn); flush();
  if (profOn) {   // timer frequency and the cost of one timer call, so the report can be read against it
    u32 f[2] = { 0, 0 }; if (QueryPerformanceFrequency(f) && f[0]) qpcFreq = f[0];
    u32 t0 = qnow(); for (int k = 0; k < 200; k++) qnow(); u32 t1 = qnow();
    qpcCost = (u32)((float)(t1 - t0) * 100000000.0f / 201.0f / (float)qpcFreq);   // hundredths of a microsecond
    ps("[d3d8wrap] timer: freq="); pn(qpcFreq); ps(" Hz, cost us/call="); p1(qpcCost, 100); flush();
  }
}
void* WINAPI Direct3DCreate8_(u32 sdk) {
  static int inited;
  if (!inited) {
    inited = 1; readConfig();
    realDll = LoadLibraryA("C:\\webgl\\d3d8_real.dll");
    if (!realDll) { ps("[d3d8wrap] cannot load C:\\webgl\\d3d8_real.dll"); flush(); }
  }
  void* (WINAPI * create)(u32) = realDll ? (void* (WINAPI*)(u32))GetProcAddress(realDll, "Direct3DCreate8") : 0;
  if (!create) return 0;
  void* d3d = create(sdk);
  if (d3d) { void** vt = *(void***)d3d; if (!patchSlot(vt, 15, (void*)h_CreateDevice, &d3dCreateDeviceOrig)) { patchFails++; ps("[d3d8wrap] could not patch IDirect3D8 vtable"); flush(); } }
  return d3d;
}
BOOL WINAPI DllMain(HANDLE h, u32 reason, void* r) { (void)h; (void)reason; (void)r; return 1; }
