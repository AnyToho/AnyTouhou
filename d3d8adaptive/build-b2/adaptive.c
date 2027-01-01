// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 ToFo (GitHub: AnyToho)
// d3d8adaptive: sits on top of the d3d8wrap merge DLL (C:\webgl\d3d8_merge.dll). The game's draws are held back for a
// moment and draws that need the same settings are put next to each other, so the merge DLL can bundle them.
//
// Rule that keeps the picture identical: a draw moves in front of another one only if
//   (a) their screen boxes do not touch (8 px tiles, 2 px margin), so no pixel is shared, or
//   (b) both are additive (dest = dest + src, saturating) without depth writes or stencil, where order gives the same sum.
// Anything this layer does not model (other methods, locks, clears, indexed draws, ...) first draws everything held.
// When reordering saves little, it switches itself off for a while and only passes calls through.
typedef unsigned int u32; typedef unsigned short u16; typedef unsigned char u8; typedef int BOOL; typedef long HR;
#define WINAPI __stdcall
__declspec(dllimport) void* WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(void*, const char*);
__declspec(dllimport) u32 WINAPI GetTickCount(void);
__declspec(dllimport) void* WINAPI GetStdHandle(u32);
__declspec(dllimport) BOOL WINAPI WriteFile(void*, const void*, u32, u32*, void*);
__declspec(dllimport) BOOL WINAPI VirtualProtect(void*, u32, u32, u32*);
int _fltused = 0;
void* memset(void* d, int c, u32 n) { void* r = d; __asm__ volatile("rep stosb" : "+D"(d), "+c"(n) : "a"(c) : "memory"); return r; }
void* memcpy(void* d, const void* s, u32 n) { void* r = d; __asm__ volatile("rep movsb" : "+D"(d), "+S"(s), "+c"(n) : : "memory"); return r; }
static inline void cpyw(void* d, const void* s, u32 words) { u32* x = d; const u32* y = s; while (words--) *x++ = *y++; }
static inline int samew(const void* a, const void* b, u32 words) { const u32* x = a; const u32* y = b; while (words--) if (*x++ != *y++) return 0; return 1; }

typedef HR (WINAPI *F0)(void*); typedef HR (WINAPI *F1)(void*, u32); typedef HR (WINAPI *F2)(void*, u32, u32); typedef HR (WINAPI *F3)(void*, u32, u32, u32);
typedef HR (WINAPI *F4)(void*, u32, u32, u32, u32); typedef HR (WINAPI *F5)(void*, u32, u32, u32, u32, u32);
typedef HR (WINAPI *F6)(void*, u32, u32, u32, u32, u32, u32); typedef HR (WINAPI *F7)(void*, u32, u32, u32, u32, u32, u32, u32);
typedef HR (WINAPI *F8)(void*, u32, u32, u32, u32, u32, u32, u32, u32);
void* g_orig[97];
#define O(i) g_orig[i]
static void* theDev;

// ---- settings: cur = what the game has set, sent = what the device below has ----
enum { S_TSS = 256, S_TEX = 320, S_FVF = 322, S_VB, S_STRIDE, NS };   // TSS: stages 0 and 1, types 0..31
#define NHASH S_VB   // the stream is added to the class hash only for draws that use it
static u32 cur[NS], sent[NS]; static u8 known[NS]; static u32 stateHash;
static u16 pendSlot[NS]; static u8 isPend[NS]; static u32 nPend;   // slots where cur may differ from sent
static u32 world[16], texm[16], worldSent[16], texmSent[16]; static int worldKnown, texmKnown, worldPend, texmPend;
static float view[16], proj[16], vpm[16]; static int viewKnown, projKnown, vpmDirty = 1;
static u32 vp[6]; static int vpKnown;
static int recording;   // inside BeginStateBlock: pass everything through

static u32 mix(u32 id, u32 v) { u32 x = (v ^ (id * 0x9E3779B1u)) * 0x85EBCA6Bu; return x ^ (x >> 13) ^ id * 0xC2B2AE35u; }

// ---- the queue ----
#define MAXD 1024
#define MAXG 64
#define MAXC 48
#define ARENA (1u << 19)
#define TW 4     // tile words per row: 128 tiles of 8 px
#define TH 128
typedef struct { u16 cls, next; u8 up, type, tfKnown, wKnown, tKnown, additive, unbounded; u32 start, prims, stride, data, tf; u32 w[16], t[16]; int x0, y0, x1, y1; } Draw;
typedef struct { u32 hash; u8 up; u32 v[NS]; u8 k[NS]; } Class;
typedef struct { u16 cls, head, tail; u8 additive, unbounded; int x0, y0, x1, y1; u32 m[TH][TW]; } Group;
static Draw Q[MAXD]; static Class C[MAXC]; static Group G[MAXG];
static u32 nQ, nC, nG, arenaUsed; static u8 arena[ARENA];

// ---- statistics and the on/off decision ----
static int active = 1; static u32 phaseFrames, phaseIn, phaseOut;
static u32 frames, sDraws, sIn, sOut, sMoved, sOnFrames, sBarrier, start;
static u32 lastCls = 0xFFFFFFFF, lastOut = 0xFFFFFFFF;   // class hash of the draw before: in the game's order, and as sent
#define PROBE 150
#define SLEEP 900
#define MINSAVE 4   // switches per frame that reordering has to save to stay on
#define WATCH 30    // while off, look at the game's switching this often (frames)
#define JUMP 8      // and wake early when it is this many switches per frame above what it was when the layer went off
static u32 restRate, watchFrames, watchIn;

static void touch(u32 id) { if (!isPend[id]) { isPend[id] = 1; pendSlot[nPend++] = (u16)id; } }

static void sendSlot(u32 id) {   // give the device below the value in sent[id]
  void* d = theDev; u32 v = sent[id];
  if (id < S_TSS) ((F2)O(50))(d, id, v);
  else if (id < S_TEX) ((F3)O(63))(d, (id - S_TSS) >> 5, (id - S_TSS) & 31, v);
  else if (id < S_FVF) ((F2)O(61))(d, id - S_TEX, v);
  else if (id == S_FVF) ((F1)O(76))(d, v);
  else if (id == S_VB) ((F3)O(83))(d, 0, v, sent[S_STRIDE] = cur[S_STRIDE]);
}

static void addRef(u32 obj, int release) { if (obj) ((F0)(*(void***)obj)[release ? 2 : 1])((void*)obj); }

static void countOut(u32 h) { if (h != lastOut) { if (lastOut != 0xFFFFFFFF) { sOut++; phaseOut++; } lastOut = h; } }

static void drawOne(const Draw* q) {
  const Class* c = &C[q->cls]; void* d = theDev;
  countOut(c->hash);
  // settings of this draw
  for (u32 k = 0; k < nPend; k++) {
    u32 id = pendSlot[k];
    if (id == 60 || id >= S_VB) continue;
    if (c->k[id] && sent[id] != c->v[id]) { sent[id] = c->v[id]; sendSlot(id); }
  }
  if (!q->up && c->k[S_VB] && (sent[S_VB] != c->v[S_VB] || sent[S_STRIDE] != c->v[S_STRIDE])) {
    sent[S_VB] = c->v[S_VB]; sent[S_STRIDE] = c->v[S_STRIDE]; ((F3)O(83))(d, 0, sent[S_VB], sent[S_STRIDE]);
  }
  if (q->tfKnown && sent[60] != q->tf) { sent[60] = q->tf; sendSlot(60); }
  if (q->wKnown && !samew(worldSent, q->w, 16)) { cpyw(worldSent, q->w, 16); ((F2)O(37))(d, 256, (u32)worldSent); }
  if (q->tKnown && !samew(texmSent, q->t, 16)) { cpyw(texmSent, q->t, 16); ((F2)O(37))(d, 16, (u32)texmSent); }
  if (q->up) { ((F4)O(72))(d, q->type, q->prims, q->data, q->stride); sent[S_VB] = 0; sent[S_STRIDE] = 0; }
  else ((F3)O(70))(d, q->type, q->start, q->prims);
}

// draw everything held, then leave the device below with exactly the game's current settings
static void drain(void) {
  if (nQ) {
    for (u32 g = 0; g < nG; g++) for (u32 i = G[g].head; i != 0xFFFF; i = Q[i].next) drawOne(&Q[i]);
    for (u32 i = 0; i < nC; i++) { addRef(C[i].v[S_TEX], 1); addRef(C[i].v[S_TEX + 1], 1); if (!C[i].up) addRef(C[i].v[S_VB], 1); }
    nQ = nC = nG = 0; arenaUsed = 0;
  }
  for (u32 k = 0; k < nPend; k++) {
    u32 id = pendSlot[k]; isPend[id] = 0;
    if (id == S_STRIDE) continue;
    if (known[id] && (sent[id] != cur[id] || (id == S_VB && sent[S_STRIDE] != cur[S_STRIDE]))) { sent[id] = cur[id]; sendSlot(id); }
  }
  nPend = 0;
  if (worldPend) { if (worldKnown && !samew(worldSent, world, 16)) { cpyw(worldSent, world, 16); ((F2)O(37))(theDev, 256, (u32)worldSent); } worldPend = 0; }
  if (texmPend) { if (texmKnown && !samew(texmSent, texm, 16)) { cpyw(texmSent, texm, 16); ((F2)O(37))(theDev, 16, (u32)texmSent); } texmPend = 0; }
}
void flushFromThunk(void) { if (nQ) sBarrier++; drain(); }

// a game setting of one slot. Returns 1 when it must be passed on now.
static int setSlot(u32 id, u32 v) {
  if (recording) return 1;
  if (nQ && !known[id]) drain();   // held draws must not receive a value the game had not set when it issued them
  if (nQ == 0) {
    if (id < NHASH && id != 60) stateHash ^= (known[id] ? mix(id, cur[id]) : 0) ^ mix(id, v);
    cur[id] = sent[id] = v; known[id] = 1; return 1;
  }
  if (cur[id] != v) {
    if (id < NHASH && id != 60) stateHash ^= mix(id, cur[id]) ^ mix(id, v);
    cur[id] = v; touch(id);
  }
  return 0;
}

// ---- vertex buffer copies (small buffers), to know where a draw lands ----
#define VBS 16
#define VBMAX 4096
static struct { u32 vb, len, valid, off, size; u8* ptr; u8 data[VBMAX]; } vbs[VBS]; static u32 vbsNext;
static int vbFind(u32 vb) { for (int i = 0; i < VBS; i++) if (vb && vbs[i].vb == vb) return i; return -1; }

static void matMul(float* r, const float* a, const float* b) {
  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j];
}

// screen box of a draw; unbounded = could touch anything
static void bounds(Draw* q, const u8* vdata, u32 nv, u32 stride, u32 fvf) {
  float x0 = 1e9f, y0 = 1e9f, x1 = -1e9f, y1 = -1e9f;
  q->unbounded = 1;
  if (fvf >= 0x10000 || (known[151] && cur[151])) return;
  if ((fvf & 0xE) == 4) {   // XYZRHW: already in screen coordinates
    for (u32 i = 0; i < nv; i++) {
      const float* p = (const float*)(vdata + i * stride); float x = p[0], y = p[1];
      if (!(x > -1e6f && x < 1e6f && y > -1e6f && y < 1e6f)) return;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  } else if ((fvf & 0xE) == 2) {
    if (!q->wKnown || !viewKnown || !projKnown || !vpKnown) return;
    if (vpmDirty) { matMul(vpm, view, proj); vpmDirty = 0; }
    float m[16]; matMul(m, (const float*)q->w, vpm);
    float hw = 0.5f * (float)(int)vp[2], hh = 0.5f * (float)(int)vp[3], ox = (float)(int)vp[0] + hw, oy = (float)(int)vp[1] + hh;
    for (u32 i = 0; i < nv; i++) {
      const float* p = (const float*)(vdata + i * stride);
      float cw = p[0] * m[3] + p[1] * m[7] + p[2] * m[11] + m[15];
      if (!(cw > 0.001f)) return;
      float x = ox + hw * (p[0] * m[0] + p[1] * m[4] + p[2] * m[8] + m[12]) / cw;
      float y = oy - hh * (p[0] * m[1] + p[1] * m[5] + p[2] * m[9] + m[13]) / cw;
      if (!(x > -1e6f && x < 1e6f && y > -1e6f && y < 1e6f)) return;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  } else return;
  int a = (int)(x0 - 2.0f), b = (int)(y0 - 2.0f), c = (int)(x1 + 3.0f), e = (int)(y1 + 3.0f);
  a = a < 0 ? 0 : a > 1023 ? 1023 : a; c = c < 0 ? 0 : c > 1023 ? 1023 : c;
  b = b < 0 ? 0 : b > 1023 ? 1023 : b; e = e < 0 ? 0 : e > 1023 ? 1023 : e;
  q->x0 = a >> 3; q->y0 = b >> 3; q->x1 = c >> 3; q->y1 = e >> 3; q->unbounded = 0;
}

static int isAdditive(void) {
  if (!(known[27] && cur[27]) || !(known[20] && cur[20] == 2) || !(known[19] && (cur[19] == 2 || cur[19] == 5))) return 0;
  if (!(known[14] && !cur[14])) return 0;                  // no depth write
  if (known[52] && cur[52]) return 0;                      // no stencil
  if (known[171] && cur[171] != 1) return 0;               // blend operation ADD
  return 1;
}

static void rowMask(const Draw* q, u32* mask) {
  for (int w = 0; w < TW; w++) {
    int lo = q->x0 - w * 32, hi = q->x1 - w * 32;
    if (hi < 0 || lo > 31) { mask[w] = 0; continue; }
    if (lo < 0) lo = 0; if (hi > 31) hi = 31;
    mask[w] = (0xFFFFFFFFu >> (31 - hi)) & (0xFFFFFFFFu << lo);
  }
}
static int conflicts(const Draw* q, const u32* mask, const Group* g) {
  if (q->additive && g->additive) return 0;
  if (q->unbounded || g->unbounded) return 1;
  if (q->x1 < g->x0 || q->x0 > g->x1 || q->y1 < g->y0 || q->y0 > g->y1) return 0;
  for (int y = q->y0; y <= q->y1; y++) if ((g->m[y][0] & mask[0]) | (g->m[y][1] & mask[1]) | (g->m[y][2] & mask[2]) | (g->m[y][3] & mask[3])) return 1;
  return 0;
}

static u32 classHash(int up) { return up ? stateHash ^ 1 : stateHash ^ mix(S_VB, cur[S_VB]) ^ mix(S_STRIDE, cur[S_STRIDE]); }

static int findClass(int up, u32 h) {
  for (u32 i = 0; i < nC; i++) {
    Class* c = &C[i];
    if (c->hash != h || c->up != up) continue;
    // every held class agrees on the settings that have not changed since the queue was empty: check only the changed ones
    u32 k = 0;
    for (; k < nPend; k++) { u32 s = pendSlot[k]; if (s != 60 && !(up && s >= S_VB) && c->v[s] != cur[s]) break; }
    if (k == nPend) return (int)i;
  }
  return -1;
}
static int newClass(int up, u32 h) {
  Class* c = &C[nC]; c->hash = h; c->up = (u8)up;
  cpyw(c->v, cur, NS); for (u32 s = 0; s < NS; s++) c->k[s] = known[s];
  addRef(c->v[S_TEX], 0); addRef(c->v[S_TEX + 1], 0); if (!up) addRef(c->v[S_VB], 0);
  return (int)nC++;
}

// returns 1 when the draw was taken
static int hold(int up, u32 type, u32 startV, u32 prims, const u8* data, u32 stride) {
  u32 h = classHash(up);
  sDraws++;
  if (lastCls != h) { if (lastCls != 0xFFFFFFFF) { sIn++; phaseIn++; } lastCls = h; }
  if (!active || recording || type < 4 || type > 6 || !prims || prims > 4000 || !known[S_FVF]) return 0;
  u32 nv = type == 4 ? prims * 3 : prims + 2, fvf = cur[S_FVF], bytes = 0;
  const u8* v = 0;
  if (up) {
    if (!data || !stride || stride > 256 || (stride & 3)) return 0;
    bytes = nv * stride; if (bytes > ARENA / 8) return 0; v = data;
  } else {
    if (!known[S_VB] || !cur[S_VB]) return 0;
    stride = cur[S_STRIDE];
    int i = vbFind(cur[S_VB]);
    if (i >= 0 && vbs[i].valid && stride >= 12 && (startV + nv) * stride <= vbs[i].len) v = vbs[i].data + startV * stride;
  }
  int cls = findClass(up, h);
  if (nQ >= MAXD || arenaUsed + bytes > ARENA || (cls < 0 && nC >= MAXC)) { drain(); cls = -1; }
  Draw* q = &Q[nQ];
  q->up = (u8)up; q->type = (u8)type; q->start = startV; q->prims = prims; q->stride = stride; q->next = 0xFFFF;
  q->tfKnown = known[60]; q->tf = cur[60];
  q->wKnown = (u8)worldKnown; q->tKnown = (u8)texmKnown; if (worldKnown) cpyw(q->w, world, 16); if (texmKnown) cpyw(q->t, texm, 16);
  if ((fvf & 0xE) == 4) q->wKnown = q->tKnown = 0;   // pre-transformed vertices (XYZRHW) ignore the world and texture matrices: do not send them
  if (up) { q->data = (u32)(arena + arenaUsed); cpyw(arena + arenaUsed, data, bytes >> 2); arenaUsed += bytes; }
  q->additive = (u8)isAdditive();
  q->unbounded = 1; if (v) bounds(q, v, nv, stride, fvf);
  u32 mask[TW]; if (!q->unbounded) rowMask(q, mask);

  // the newest group with the same settings that the draw can reach without passing a draw it must stay behind
  int target = -1;
  if (cls >= 0) for (int g = (int)nG - 1; g >= 0; g--) {
    if (G[g].cls == cls) { target = g; break; }
    if (conflicts(q, mask, &G[g])) break;
  }
  if (target < 0 && nG >= MAXG) { drain(); return 0; }   // group table full: draw what is held; this one goes straight on
  if (cls < 0) cls = newClass(up, h);
  q->cls = (u16)cls;
  if (target < 0) {
    Group* g = &G[nG]; target = (int)nG++;
    g->cls = (u16)cls; g->head = g->tail = (u16)nQ; g->additive = q->additive; g->unbounded = q->unbounded;
    { u32* z = &g->m[0][0]; for (u32 i = 0; i < TH * TW; i++) z[i] = 0; } g->x0 = g->y0 = 1000; g->x1 = g->y1 = -1;
  } else {
    Group* g = &G[target];
    if ((u32)target != nG - 1) sMoved++;
    Q[g->tail].next = (u16)nQ; g->tail = (u16)nQ;
    g->additive &= q->additive; g->unbounded |= q->unbounded;
  }
  if (!q->unbounded) {
    Group* g = &G[target];
    if (q->x0 < g->x0) g->x0 = q->x0; if (q->y0 < g->y0) g->y0 = q->y0; if (q->x1 > g->x1) g->x1 = q->x1; if (q->y1 > g->y1) g->y1 = q->y1;
    for (int y = q->y0; y <= q->y1; y++) for (int w = 0; w < TW; w++) g->m[y][w] |= mask[w];
  }
  nQ++;
  return 1;
}

// ---- output (kept under 80 columns: Wine wraps there) ----
static char lb[100]; static u32 ll;
static void ps(const char* s) { while (*s && ll < 90) lb[ll++] = *s++; }
static void pn(u32 v) { char t[12]; int i = 11; t[i] = 0; do { t[--i] = (char)('0' + v % 10); v /= 10; } while (v); ps(t + i); }
static void p1(u32 num, u32 den) { if (!den) den = 1; pn(num / den); ps("."); pn(((num % den) * 10) / den); }
static void flush(void) { u32 w; lb[ll++] = '\n'; WriteFile(GetStdHandle((u32)-11), lb, ll, &w, 0); ll = 0; }

static void report(u32 ms) {
  ps("[d3d8wrap] adaptive: fps="); p1(frames * 1000, ms); ps(" on="); pn(frames ? sOnFrames * 100 / frames : 0); ps("% draws/frame="); p1(sDraws, frames); flush();
  ps("[d3d8wrap] adaptive: switches game="); p1(sIn, frames); ps(" sent="); p1(sOut, frames); ps(" moved="); p1(sMoved, frames); ps(" barriers="); p1(sBarrier, frames); flush();
  frames = sDraws = sIn = sOut = sMoved = sOnFrames = sBarrier = 0;
}

// ---- hooks ----
static HR WINAPI h_Present(void* d, u32 a, u32 b, u32 c, u32 e) {
  drain();
  HR r = ((F4)O(15))(d, a, b, c, e);
  frames++; phaseFrames++; if (active) sOnFrames++;
  lastCls = lastOut = 0xFFFFFFFF;
  if (active && phaseFrames >= PROBE) {
    int saved = (int)phaseIn - (int)phaseOut;
    if (saved < (int)(MINSAVE * phaseFrames)) { active = 0; restRate = phaseIn / phaseFrames; watchFrames = watchIn = 0; }
    phaseFrames = phaseIn = phaseOut = 0;
  } else if (!active) {
    int wake = phaseFrames >= SLEEP;
    if (++watchFrames >= WATCH) { if (phaseIn - watchIn >= (restRate + JUMP) * watchFrames) wake = 1; watchFrames = 0; watchIn = phaseIn; }
    if (wake) { active = 1; phaseFrames = phaseIn = phaseOut = 0; }
  }
  u32 now = GetTickCount(); if (!start) start = now;
  if (now - start >= 5000) { report(now - start); start = GetTickCount(); }
  return r;
}
static void forget(void) { memset(known, 0, sizeof known); stateHash = 0; worldKnown = texmKnown = viewKnown = projKnown = vpKnown = 0; vpmDirty = 1; }
static HR WINAPI h_Reset(void* d, u32 pp) { drain(); forget(); for (int i = 0; i < VBS; i++) vbs[i].valid = 0; return ((F1)O(14))(d, pp); }
static HR WINAPI h_SetRenderTarget(void* d, u32 a, u32 b) { drain(); vpKnown = 0; return ((F2)O(31))(d, a, b); }
static HR WINAPI h_SetTransform(void* d, u32 t, u32 m) {
  if (recording || !m) { drain(); return ((F2)O(37))(d, t, m); }
  if (t == 256 || t == 16) {
    u32* mine = t == 256 ? world : texm; u32* dev = t == 256 ? worldSent : texmSent; int* k = t == 256 ? &worldKnown : &texmKnown; int* pend = t == 256 ? &worldPend : &texmPend;
    if (nQ && !*k) drain();
    cpyw(mine, (const void*)m, 16); *k = 1;
    if (nQ == 0) { cpyw(dev, mine, 16); return ((F2)O(37))(d, t, m); }
    *pend = 1; return 0;
  }
  if ((t == 2 && viewKnown && samew(view, (const void*)m, 16)) || (t == 3 && projKnown && samew(proj, (const void*)m, 16))) { if (!nQ) return ((F2)O(37))(d, t, m); return 0; }
  drain();
  if (t == 2) { cpyw(view, (const void*)m, 16); viewKnown = 1; vpmDirty = 1; }
  if (t == 3) { cpyw(proj, (const void*)m, 16); projKnown = 1; vpmDirty = 1; }
  return ((F2)O(37))(d, t, m);
}
static HR WINAPI h_MultiplyTransform(void* d, u32 t, u32 m) {
  drain(); if (t == 256) worldKnown = 0; if (t == 16) texmKnown = 0; if (t == 2) viewKnown = 0; if (t == 3) projKnown = 0;
  return ((F2)O(39))(d, t, m);
}
static HR WINAPI h_SetViewport(void* d, u32 v) {
  if (v && vpKnown && samew(vp, (const void*)v, 6)) { if (!nQ) return ((F1)O(40))(d, v); return 0; }
  drain(); if (v) { cpyw(vp, (const void*)v, 6); vpKnown = 1; } else vpKnown = 0;
  return ((F1)O(40))(d, v);
}
static HR WINAPI h_SetRenderState(void* d, u32 s, u32 v) {
  if (s >= 256) { drain(); return ((F2)O(50))(d, s, v); }
  if (setSlot(s, v)) return ((F2)O(50))(d, s, v);
  return 0;
}
static HR WINAPI h_ApplyStateBlock(void* d, u32 t) { drain(); forget(); return ((F1)O(54))(d, t); }
static HR WINAPI h_BeginStateBlock(void* d) { drain(); recording = 1; return ((F0)O(52))(d); }
static HR WINAPI h_EndStateBlock(void* d, u32 p) { recording = 0; forget(); return ((F1)O(53))(d, p); }
static HR WINAPI h_SetTexture(void* d, u32 st, u32 t) {
  if (st >= 2) { drain(); return ((F2)O(61))(d, st, t); }
  if (setSlot(S_TEX + st, t)) return ((F2)O(61))(d, st, t);
  return 0;
}
static HR WINAPI h_SetTSS(void* d, u32 st, u32 t, u32 v) {
  if (st >= 2 || t >= 32) { drain(); return ((F3)O(63))(d, st, t, v); }
  if (setSlot(S_TSS + st * 32 + t, v)) return ((F3)O(63))(d, st, t, v);
  return 0;
}
static HR WINAPI h_DP(void* d, u32 t, u32 s, u32 n) { if (hold(0, t, s, n, 0, 0)) return 0; drain(); countOut(classHash(0)); return ((F3)O(70))(d, t, s, n); }
static HR WINAPI h_DPUP(void* d, u32 t, u32 n, u32 p, u32 s) {
  int taken = hold(1, t, 0, n, (const u8*)p, s);
  HR r = 0;
  if (!taken) { drain(); countOut(classHash(1)); r = ((F4)O(72))(d, t, n, p, s); sent[S_VB] = 0; sent[S_STRIDE] = 0; }
  else { touch(S_VB); touch(S_STRIDE); }
  cur[S_VB] = 0; cur[S_STRIDE] = 0; known[S_VB] = known[S_STRIDE] = 1;   // DrawPrimitiveUP leaves stream 0 unset
  return r;
}
static HR WINAPI h_DIP(void* d, u32 t, u32 a, u32 b, u32 c, u32 n) { drain(); sDraws++; lastCls = lastOut = 0xFFFFFFFF; return ((F5)O(71))(d, t, a, b, c, n); }
static HR WINAPI h_DIPUP(void* d, u32 t, u32 a, u32 b, u32 n, u32 i, u32 f, u32 v, u32 s) {
  drain(); sDraws++; lastCls = lastOut = 0xFFFFFFFF; HR r = ((F8)O(73))(d, t, a, b, n, i, f, v, s);
  cur[S_VB] = sent[S_VB] = 0; cur[S_STRIDE] = sent[S_STRIDE] = 0; known[S_VB] = known[S_STRIDE] = 1; return r;
}
static HR WINAPI h_SetVS(void* d, u32 h) { if (setSlot(S_FVF, h)) return ((F1)O(76))(d, h); return 0; }
static HR WINAPI h_SetStream(void* d, u32 n, u32 vb, u32 stride) {
  if (n || recording) { drain(); return ((F3)O(83))(d, n, vb, stride); }
  if (nQ && !known[S_VB]) drain();
  cur[S_VB] = vb; cur[S_STRIDE] = stride; known[S_VB] = known[S_STRIDE] = 1;
  if (!nQ) { sent[S_VB] = vb; sent[S_STRIDE] = stride; return ((F3)O(83))(d, n, vb, stride); }
  touch(S_VB); touch(S_STRIDE); return 0;
}

// ---- vertex buffer and texture hooks: the contents change, so draw what is held first ----
static void* vbLock; static void* vbUnlock; static void* texLock; static void* texSurf;
static HR WINAPI h_VBLock(void* b, u32 off, u32 size, u32 pp, u32 flags) {
  drain();
  HR r = ((F4)vbLock)(b, off, size, pp, flags);
  int i = vbFind((u32)b);
  if (i >= 0) { if (r >= 0 && pp && !(flags & 0x10) && off < vbs[i].len) { vbs[i].ptr = *(u8**)pp; vbs[i].off = off; vbs[i].size = size ? size : vbs[i].len - off; } else vbs[i].ptr = 0; }
  return r;
}
static HR WINAPI h_VBUnlock(void* b) {
  int i = vbFind((u32)b);
  if (i >= 0 && vbs[i].ptr) {
    if (vbs[i].off + vbs[i].size <= vbs[i].len) { memcpy(vbs[i].data + vbs[i].off, vbs[i].ptr, vbs[i].size); if (!vbs[i].off && vbs[i].size == vbs[i].len) vbs[i].valid = 1; }
    else vbs[i].valid = 0;
    vbs[i].ptr = 0;
  }
  return ((F0)vbUnlock)(b);
}
static HR WINAPI h_TexLockRect(void* t, u32 level, u32 lr, u32 rect, u32 flags) { drain(); return ((F4)texLock)(t, level, lr, rect, flags); }
static HR WINAPI h_TexGetSurfaceLevel(void* t, u32 level, u32 pp) { drain(); return ((F2)texSurf)(t, level, pp); }

static int patch(void** vt, int i, void* hook, void** save) {
  if (vt[i] == hook) return 1;
  u32 old; if (!VirtualProtect(&vt[i], 4, 4, &old)) return 0;
  *save = vt[i]; vt[i] = hook; VirtualProtect(&vt[i], 4, old, &old); return 1;
}
static HR WINAPI h_CreateVertexBuffer(void* d, u32 len, u32 usage, u32 fvf, u32 pool, u32 ppVB) {
  drain();
  HR r = ((F5)O(23))(d, len, usage, fvf, pool, ppVB);
  if (r >= 0 && ppVB && *(void**)ppVB) {
    u32 vb = *(u32*)ppVB; int i = vbFind(vb); if (i < 0) i = (int)(vbsNext++ % VBS);
    vbs[i].vb = len <= VBMAX ? vb : 0; vbs[i].len = len; vbs[i].valid = 0; vbs[i].ptr = 0;
    void** vt = *(void***)vb; patch(vt, 11, (void*)h_VBLock, &vbLock); patch(vt, 12, (void*)h_VBUnlock, &vbUnlock);
  }
  return r;
}
static HR WINAPI h_CreateTexture(void* d, u32 w, u32 h, u32 levels, u32 usage, u32 fmt, u32 pool, u32 ppTex) {
  drain();
  HR r = ((F7)O(20))(d, w, h, levels, usage, fmt, pool, ppTex);
  if (r >= 0 && ppTex && *(void**)ppTex) { void** vt = **(void****)ppTex; patch(vt, 16, (void*)h_TexLockRect, &texLock); patch(vt, 15, (void*)h_TexGetSurfaceLevel, &texSurf); }
  return r;
}

// every device method without a hook of its own draws what is held, then jumps to the original
#define T1(i) __asm__(".text\n.globl _thk" #i "\n_thk" #i ":\n pushal\n pushfl\n call _flushFromThunk\n popfl\n popal\n jmp *(_g_orig+4*" #i ")\n");
#define D1(i) void thk##i(void);
#define A1(i) (void*)thk##i,
#define R10(M, a) M(a##0) M(a##1) M(a##2) M(a##3) M(a##4) M(a##5) M(a##6) M(a##7) M(a##8) M(a##9)
#define ALL(M) M(0) M(1) M(2) M(3) M(4) M(5) M(6) M(7) M(8) M(9) R10(M, 1) R10(M, 2) R10(M, 3) R10(M, 4) R10(M, 5) R10(M, 6) R10(M, 7) R10(M, 8) M(90) M(91) M(92) M(93) M(94) M(95) M(96)
ALL(T1)
ALL(D1)
static void* const thunks[97] = { ALL(A1) };

static void patchDevice(void* dev) {
  void** vt = *(void***)dev; u8 hooked[97]; memset(hooked, 0, sizeof hooked);
  if (vt[15] == (void*)h_Present) return;
#define PD(i, f) do { patch(vt, i, (void*)f, &O(i)); hooked[i] = 1; } while (0)
  PD(14, h_Reset); PD(15, h_Present); PD(20, h_CreateTexture); PD(23, h_CreateVertexBuffer); PD(31, h_SetRenderTarget);
  PD(37, h_SetTransform); PD(39, h_MultiplyTransform); PD(40, h_SetViewport); PD(50, h_SetRenderState); PD(52, h_BeginStateBlock);
  PD(53, h_EndStateBlock); PD(54, h_ApplyStateBlock); PD(61, h_SetTexture); PD(63, h_SetTSS); PD(70, h_DP); PD(71, h_DIP);
  PD(72, h_DPUP); PD(73, h_DIPUP); PD(76, h_SetVS); PD(83, h_SetStream);
  for (int i = 3; i < 97; i++) if (!hooked[i]) patch(vt, i, thunks[i], &O(i));
}
static void* createOrig; static void** d3dVt;
// The game made another device (some, like Touhou 8, set everything up twice). A new device starts with Direct3D's own
// defaults, so nothing remembered about the old one may be used. Draws still held belong to the old device: dropped.
static void newDevice(void) {
  for (u32 i = 0; i < nC; i++) { addRef(C[i].v[S_TEX], 1); addRef(C[i].v[S_TEX + 1], 1); if (!C[i].up) addRef(C[i].v[S_VB], 1); }
  nQ = nC = nG = 0; arenaUsed = 0; nPend = 0; memset(isPend, 0, sizeof isPend); worldPend = texmPend = 0; recording = 0;
  forget(); for (int i = 0; i < VBS; i++) { vbs[i].valid = 0; vbs[i].vb = 0; } vbsNext = 0;
}
static HR WINAPI h_CreateDevice(void* d3d, u32 a, u32 t, u32 h, u32 f, u32 pp, u32 ppDev) {
  HR r = ((F6)createOrig)(d3d, a, t, h, f, pp, ppDev);
  if (r >= 0 && ppDev && *(void**)ppDev) {
    if (theDev) newDevice();
    theDev = *(void**)ppDev; patchDevice(theDev);
    ps("[d3d8wrap] adaptive layer on"); flush();
  }
  return r;
}
void* WINAPI Direct3DCreate8_(u32 sdk) {
  void* dll = LoadLibraryA("C:\\webgl\\d3d8_merge.dll");
  void* (WINAPI * create)(u32) = dll ? (void* (WINAPI*)(u32))GetProcAddress(dll, "Direct3DCreate8") : 0;
  if (!create) { ps("[d3d8wrap] adaptive: cannot load d3d8_merge.dll"); flush(); return 0; }
  void* d3d = create(sdk);
  // Only once per vtable: on a second call the slot holds this layer's hook or the merge DLL's, never Direct3D's own function.
  // Saving that as "the original" made the two layers call each other until the stack was full.
  if (d3d) { void** vt = *(void***)d3d; if (vt != d3dVt && patch(vt, 15, (void*)h_CreateDevice, &createOrig)) d3dVt = vt; }
  return d3d;
}
BOOL WINAPI DllMain(void* h, u32 reason, void* r) { (void)h; (void)reason; (void)r; return 1; }
