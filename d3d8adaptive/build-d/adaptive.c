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
// Build d (2026-12-24): needs the merge DLL of d3d8wrap/build-t for its direct lane; see README.md for what changed.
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
// The direct lane of the merge DLL (d3d8wrap build t). A 3D sprite's vertices are transformed here, once, for the overlap
// test, and handed over finished; before, this layer and the merge DLL both did that work and passed two matrices per sprite.
static int (WINAPI *bakeOk)(const u32*, const u8*); static void (WINAPI *drawBaked)(u32, u32, u32, u32, u32, u32);

// ---- settings: cur = what the game has set, sent = what the device below has ----
enum { S_TSS = 256, S_TEX = 320, S_FVF = 322, S_VB, S_STRIDE, NS };   // TSS: stages 0 and 1, types 0..31
#define NHASH S_VB   // the stream is added to the class hash only for draws that use it
static u32 cur[NS], sent[NS]; static u8 known[NS]; static u32 stateHash;
static u16 pendSlot[NS]; static u8 isPend[NS]; static u32 nPend;   // slots where cur may differ from sent
static u32 world[16], texm[16], worldSent[16], texmSent[16]; static int worldKnown, texmKnown, worldPend, texmPend;
static float view[16], proj[16], vpm[16]; static int viewKnown, projKnown, vpmDirty = 1;
static u32 vp[6]; static int vpKnown;
static float sx[4], sy[4], sw[4]; static int scrDirty = 1;   // view * projection * viewport: screen x = (p . sx) / (p . sw)
static u32 setGen, lastGen; static int lastClass = -1;   // setGen counts changes of settings that make up a class; lastClass is right while it stands still
static int recording;   // inside BeginStateBlock: pass everything through

static u32 mix(u32 id, u32 v) { u32 x = (v ^ (id * 0x9E3779B1u)) * 0x85EBCA6Bu; return x ^ (x >> 13) ^ id * 0xC2B2AE35u; }

// ---- the queue ----
#define MAXD 1024
#define MAXG 64
#define MAXC 48
#define ARENA (1u << 19)
#define TW 4     // tile words per row: 128 tiles of 8 px
#define TH 128
typedef struct { u16 cls, next; u8 up, type, tfKnown, wKnown, tKnown, additive, unbounded, baked; u32 start, prims, stride, data, tf; int x0, y0, x1, y1; } Draw;
static u32 QW[MAXD][16], QT[MAXD][16];   // world and texture matrix of the held draws that are not baked
typedef struct { u32 hash; u8 up, bake, additive; u32 v[NS]; u8 k[NS]; } Class;   // bake: 1 world, 2 world and texture matrix go into the vertices
typedef struct { u16 cls, head, tail; u8 additive, unbounded; int x0, y0, x1, y1; u32 m[TH][TW]; } Group;   // only rows y0..y1 of m are valid
static Draw Q[MAXD]; static Class C[MAXC]; static Group G[MAXG];
static u32 nQ, nC, nG, arenaUsed; static u8 arena[ARENA];

// ---- statistics and the on/off decision ----
static int active = 1; static u32 phaseFrames, phaseIn, phaseOut;
static u32 frames, sDraws, sIn, sOut, sMoved, sOnFrames, sBarrier, sDirect, start;
static u32 lastCls = 0xFFFFFFFF, lastOut = 0xFFFFFFFF;   // class hash of the draw before: in the game's order, and as sent
#ifndef PROBE
#define PROBE 150    // frames the layer stays on before it decides whether it pays
#endif
#ifndef FIRSTPROBE
#define FIRSTPROBE 45   // the first look after waking is shorter; if it pays, the layer stays on for PROBE frames
#endif
#ifndef SLEEP
#define SLEEP 900
#endif
#ifndef MINSAVE
#define MINSAVE 4   // switches per frame that reordering has to save to stay on
#endif
#ifndef WATCH
#define WATCH 30    // while off, look at the game's draw kind switching this often (frames)
#endif
#ifndef JUMP
#define JUMP 8      // and wake early when it is this many kind switches per frame above what it was when the layer went off
#endif
// While off the layer only forwards: it tracks no settings (forget() and relearn() rebuild what it needs on waking).
static u32 restRate, watchFrames, watchIn, probeLen = FIRSTPROBE, kindSw, lastKind = 2, phaseKind;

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

static void kindSeen(u32 k) { if (k != lastKind) { if (lastKind != 2) { kindSw++; phaseKind++; } lastKind = k; } }
static void countOut(u32 h) { if (h != lastOut) { if (lastOut != 0xFFFFFFFF) { sOut++; phaseOut++; } lastOut = h; } }

static u32 shownCls;   // class of the draw sent before in this drain: its settings are in place
static void drawOne(const Draw* q) {
  const Class* c = &C[q->cls]; void* d = theDev;
  // settings of this draw
  if (shownCls != q->cls) { shownCls = q->cls; countOut(c->hash); for (u32 k = 0; k < nPend; k++) {
    u32 id = pendSlot[k];
    if (id == 60 || id >= S_VB) continue;
    if (c->k[id] && sent[id] != c->v[id]) { sent[id] = c->v[id]; sendSlot(id); }
  } }
  if (q->baked) { drawBaked(q->type, q->prims, q->data, q->stride, q->tf, q->tfKnown); if (q->tfKnown) sent[60] = q->tf; sDirect++; return; }
  if (!q->up && c->k[S_VB] && (sent[S_VB] != c->v[S_VB] || sent[S_STRIDE] != c->v[S_STRIDE])) {
    sent[S_VB] = c->v[S_VB]; sent[S_STRIDE] = c->v[S_STRIDE]; ((F3)O(83))(d, 0, sent[S_VB], sent[S_STRIDE]);
  }
  if (q->tfKnown && sent[60] != q->tf) { sent[60] = q->tf; sendSlot(60); }
  const u32* qw = QW[q - Q]; const u32* qt = QT[q - Q];
  if (q->wKnown && !samew(worldSent, qw, 16)) { cpyw(worldSent, qw, 16); ((F2)O(37))(d, 256, (u32)worldSent); }
  if (q->tKnown && !samew(texmSent, qt, 16)) { cpyw(texmSent, qt, 16); ((F2)O(37))(d, 16, (u32)texmSent); }
  if (q->up) { ((F4)O(72))(d, q->type, q->prims, q->data, q->stride); sent[S_VB] = 0; sent[S_STRIDE] = 0; }
  else ((F3)O(70))(d, q->type, q->start, q->prims);
}

// draw everything held, then leave the device below with exactly the game's current settings
static void drain(void) {
  if (nQ) {
    shownCls = 0xFFFFFFFF;
    for (u32 g = 0; g < nG; g++) for (u32 i = G[g].head; i != 0xFFFF; i = Q[i].next) drawOne(&Q[i]);
    for (u32 i = 0; i < nC; i++) { addRef(C[i].v[S_TEX], 1); addRef(C[i].v[S_TEX + 1], 1); if (!C[i].up) addRef(C[i].v[S_VB], 1); }
    nQ = nC = nG = 0; arenaUsed = 0; lastClass = -1;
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
    cur[id] = v; touch(id); if (id != 60) setGen++;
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

// tiles of 8 pixels that a rectangle touches, with a margin of 2 pixels
static inline void box(Draw* q, float x0, float y0, float x1, float y1) {
  int a = (int)(x0 - 2.0f), b = (int)(y0 - 2.0f), c = (int)(x1 + 3.0f), e = (int)(y1 + 3.0f);
  a = a < 0 ? 0 : a > 1023 ? 1023 : a; c = c < 0 ? 0 : c > 1023 ? 1023 : c;
  b = b < 0 ? 0 : b > 1023 ? 1023 : b; e = e < 0 ? 0 : e > 1023 ? 1023 : e;
  q->x0 = a >> 3; q->y0 = b >> 3; q->x1 = c >> 3; q->y1 = e >> 3; q->unbounded = 0;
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
    if (!(q->wKnown || q->baked) || !viewKnown || !projKnown || !vpKnown) return;
    if (vpmDirty) { matMul(vpm, view, proj); vpmDirty = 0; }
    float mm[16]; const float* m = vpm; if (!q->baked) { matMul(mm, (const float*)world, vpm); m = mm; }   // baked: already in world space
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
  box(q, x0, y0, x1, y1);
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
  int ya = q->y0 > g->y0 ? q->y0 : g->y0, yb = q->y1 < g->y1 ? q->y1 : g->y1;
  for (int y = ya; y <= yb; y++) if ((g->m[y][0] & mask[0]) | (g->m[y][1] & mask[1]) | (g->m[y][2] & mask[2]) | (g->m[y][3] & mask[3])) return 1;
  return 0;
}

// WORLD (and the stage-0 texture matrix) applied to a draw's vertices: the same formulas as in the merge DLL, bit for bit
static void bake(float* o, const u8* src, u32 nv, u32 stride, u32 fvf, int withTex) {
  const float* W = (const float*)world; const float* T = (const float*)texm;
  float w0 = W[0], w1 = W[1], w2 = W[2], w4 = W[4], w5 = W[5], w6 = W[6], w8 = W[8], w9 = W[9], w10 = W[10], w12 = W[12], w13 = W[13], w14 = W[14];
  float t0 = 0, t1 = 0, t4 = 0, t5 = 0, t8 = 0, t9 = 0; if (withTex) { t0 = T[0]; t1 = T[1]; t4 = T[4]; t5 = T[5]; t8 = T[8]; t9 = T[9]; }
  u32 sd = stride >> 2, to = 3 + ((fvf >> 6) & 1) + ((fvf >> 7) & 1);
  for (u32 i = 0; i < nv; i++, src += stride, o += sd) {
    const float* p = (const float*)src; float x = p[0], y = p[1], z = p[2];
    o[0] = x * w0 + y * w4 + z * w8 + w12;
    o[1] = x * w1 + y * w5 + z * w9 + w13;
    o[2] = x * w2 + y * w6 + z * w10 + w14;
    for (u32 k = 3; k < sd; k++) ((u32*)o)[k] = ((const u32*)p)[k];
    if (withTex) { float u = p[to], v = p[to + 1]; o[to] = u * t0 + v * t4 + t8; o[to + 1] = u * t1 + v * t5 + t9; }
  }
}
// The usual sprite (FVF 0x102, two triangles as a strip) in one go: the vertices as bake() makes them, and the box as bounds() does
static void sprite(Draw* q, float* o, const float* p, int withTex) {
  const float* W = (const float*)world; const float* T = (const float*)texm;
  int box_ = viewKnown && projKnown && vpKnown && !(known[151] && cur[151]);
  if (scrDirty && box_) {
    if (vpmDirty) { matMul(vpm, view, proj); vpmDirty = 0; }
    float hw = 0.5f * (float)(int)vp[2], hh = 0.5f * (float)(int)vp[3], ox = (float)(int)vp[0] + hw, oy = (float)(int)vp[1] + hh;
    for (int i = 0; i < 4; i++) { float w = vpm[i * 4 + 3]; sw[i] = w; sx[i] = ox * w + hw * vpm[i * 4]; sy[i] = oy * w - hh * vpm[i * 4 + 1]; }
    scrDirty = 0;
  }
  float x0 = 1e9f, y0 = 1e9f, x1 = -1e9f, y1 = -1e9f;
  for (int i = 0; i < 4; i++, p += 5, o += 5) {
    float x = p[0], y = p[1], z = p[2];
    float a = x * W[0] + y * W[4] + z * W[8] + W[12], b = x * W[1] + y * W[5] + z * W[9] + W[13], c = x * W[2] + y * W[6] + z * W[10] + W[14];
    o[0] = a; o[1] = b; o[2] = c;
    if (withTex) { float u = p[3], v = p[4]; o[3] = u * T[0] + v * T[4] + T[8]; o[4] = u * T[1] + v * T[5] + T[9]; }
    else { ((u32*)o)[3] = ((const u32*)p)[3]; ((u32*)o)[4] = ((const u32*)p)[4]; }
    if (box_) {
      float w = a * sw[0] + b * sw[1] + c * sw[2] + sw[3];
      if (!(w > 0.001f)) { box_ = 0; continue; }
      w = 1.0f / w;
      float X = (a * sx[0] + b * sx[1] + c * sx[2] + sx[3]) * w, Y = (a * sy[0] + b * sy[1] + c * sy[2] + sy[3]) * w;
      if (!(X > -1e6f && X < 1e6f && Y > -1e6f && Y < 1e6f)) { box_ = 0; continue; }
      if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
    }
  }
  if (box_) box(q, x0, y0, x1, y1);
}
static int affine(void) { return !(world[3] << 1) && !(world[7] << 1) && !(world[11] << 1) && world[15] == 0x3F800000u; }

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
  c->additive = (u8)isAdditive(); c->bake = (u8)(!up && bakeOk && drawBaked ? bakeOk(c->v, c->k) : 0);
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
  u32 room = up ? bytes : nv * stride;   // arena space: a copy of the game's vertices, or the baked ones
  if (nQ >= MAXD || arenaUsed + ARENA / 8 > ARENA) drain();
  int cls = lastClass;
  if (cls < 0 || lastGen != setGen || C[cls].up != up) {
    cls = findClass(up, h);
    if (cls < 0) { if (nC >= MAXC) drain(); cls = newClass(up, h); }
    lastClass = cls; lastGen = setGen;
  }
  const Class* c = &C[cls];
  Draw* q = &Q[nQ];
  q->up = (u8)up; q->type = (u8)type; q->start = startV; q->prims = prims; q->stride = stride; q->next = 0xFFFF; q->cls = (u16)cls;
  q->tfKnown = known[60]; q->tf = cur[60]; q->wKnown = q->tKnown = 0;
  q->baked = c->bake && v && worldKnown && nv <= 400 && room <= ARENA / 8 && affine() && (c->bake == 1 || texmKnown);
  q->unbounded = 1;
  if (q->baked) {
    float* o = (float*)(arena + arenaUsed); q->data = (u32)o; arenaUsed += room;
    if (type == 5 && prims == 2 && fvf == 0x102) { sprite(q, o, (const float*)v, c->bake == 2); v = 0; }   // (the merge DLL has checked that the stride fits the format)
    else { bake(o, v, nv, stride, fvf, c->bake == 2); v = (const u8*)o; }
  }
  else if ((fvf & 0xE) != 4) {   // pre-transformed vertices (XYZRHW) ignore the world and texture matrices: do not send them
    q->wKnown = (u8)worldKnown; q->tKnown = (u8)texmKnown; if (worldKnown) cpyw(QW[nQ], world, 16); if (texmKnown) cpyw(QT[nQ], texm, 16);
  }
  if (up) { q->data = (u32)(arena + arenaUsed); cpyw(arena + arenaUsed, data, bytes >> 2); arenaUsed += bytes; }
  q->additive = c->additive;
  if (v) bounds(q, v, nv, stride, fvf);
  u32 mask[TW]; if (!q->unbounded) rowMask(q, mask);

  // the newest group with the same settings that the draw can reach without passing a draw it must stay behind
  int target = -1;
  for (int g = (int)nG - 1; g >= 0; g--) {
    if (G[g].cls == cls) { target = g; break; }
    if (conflicts(q, mask, &G[g])) break;
  }
  if (target < 0 && nG >= MAXG) { drain(); return 0; }   // group table full: draw what is held; this one goes straight on
  if (target < 0) {
    Group* g = &G[nG]; target = (int)nG++;
    g->cls = (u16)cls; g->head = g->tail = (u16)nQ; g->additive = q->additive; g->unbounded = q->unbounded;
    g->x0 = g->y0 = 1000; g->x1 = g->y1 = -1;
  } else {
    Group* g = &G[target];
    if ((u32)target != nG - 1) sMoved++;
    Q[g->tail].next = (u16)nQ; g->tail = (u16)nQ;
    g->additive &= q->additive; g->unbounded |= q->unbounded;
  }
  if (!q->unbounded) {
    Group* g = &G[target];
    if (g->y1 < 0) { g->y0 = q->y0; g->y1 = q->y0 - 1; }   // first box: no row is valid yet
    while (g->y0 > q->y0) { u32* z = g->m[--g->y0]; z[0] = z[1] = z[2] = z[3] = 0; }
    while (g->y1 < q->y1) { u32* z = g->m[++g->y1]; z[0] = z[1] = z[2] = z[3] = 0; }
    if (q->x0 < g->x0) g->x0 = q->x0; if (q->x1 > g->x1) g->x1 = q->x1;
    for (int y = q->y0; y <= q->y1; y++) { u32* z = g->m[y]; z[0] |= mask[0]; z[1] |= mask[1]; z[2] |= mask[2]; z[3] |= mask[3]; }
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
  { u32 f10 = frames * 10000 / (ms ? ms : 1), sp = f10 >= 600 ? 1000 : f10 * 1000 / 600; ps("[d3d8wrap] adaptive: direct="); p1(sDirect, frames); ps(" game speed="); p1(sp, 10); ps("% (of 60 fps)"); flush(); }
  frames = sDraws = sIn = sOut = sMoved = sOnFrames = sBarrier = sDirect = 0;
}

// ---- hooks ----
static void forget(void);
static void relearn(void) {   // the view, projection and viewport the device holds now (they are needed to bound 3D draws)
  float m[16]; u32 v[6];
  if (((F2)O(38))(theDev, 2, (u32)m) >= 0) { cpyw(view, m, 16); viewKnown = 1; vpmDirty = scrDirty = 1; }
  if (((F2)O(38))(theDev, 3, (u32)m) >= 0) { cpyw(proj, m, 16); projKnown = 1; vpmDirty = scrDirty = 1; }
  if (((F1)O(41))(theDev, (u32)v) >= 0) { cpyw(vp, v, 6); vpKnown = scrDirty = 1; }
}
static HR WINAPI h_Present(void* d, u32 a, u32 b, u32 c, u32 e) {
  drain();
  HR r = ((F4)O(15))(d, a, b, c, e);
  frames++; phaseFrames++; if (active) sOnFrames++;
  lastCls = lastOut = 0xFFFFFFFF; lastKind = 2;
  if (active && phaseFrames >= probeLen) {
    int saved = (int)phaseIn - (int)phaseOut;
    if (saved < (int)(MINSAVE * phaseFrames)) { active = 0; restRate = phaseKind / phaseFrames; watchFrames = watchIn = 0; probeLen = FIRSTPROBE; }
    else probeLen = PROBE;
    phaseFrames = phaseIn = phaseOut = phaseKind = 0;
  } else if (!active) {
    int wake = phaseFrames >= SLEEP;
    if (++watchFrames >= WATCH) { if (phaseKind - watchIn >= (restRate + JUMP) * watchFrames) wake = 1; watchFrames = 0; watchIn = phaseKind; }
    if (wake) { forget(); relearn(); active = 1; phaseFrames = phaseIn = phaseOut = phaseKind = 0; }
  }
  u32 now = GetTickCount(); if (!start) start = now;
  if (now - start >= 5000) { report(now - start); start = GetTickCount(); }
  return r;
}
static void forget(void) { memset(known, 0, sizeof known); stateHash = 0; worldKnown = texmKnown = viewKnown = projKnown = vpKnown = 0; vpmDirty = scrDirty = 1; setGen++; lastClass = -1; }
static HR WINAPI h_Reset(void* d, u32 pp) { drain(); forget(); for (int i = 0; i < VBS; i++) vbs[i].valid = 0; return ((F1)O(14))(d, pp); }
static HR WINAPI h_SetRenderTarget(void* d, u32 a, u32 b) { drain(); vpKnown = 0; return ((F2)O(31))(d, a, b); }
static HR WINAPI h_SetTransform(void* d, u32 t, u32 m) {
  if (!active && !nQ && !recording) return ((F2)O(37))(d, t, m);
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
  if (t == 2) { cpyw(view, (const void*)m, 16); viewKnown = 1; vpmDirty = scrDirty = 1; }
  if (t == 3) { cpyw(proj, (const void*)m, 16); projKnown = 1; vpmDirty = scrDirty = 1; }
  return ((F2)O(37))(d, t, m);
}
static HR WINAPI h_MultiplyTransform(void* d, u32 t, u32 m) {
  drain(); if (t == 256) worldKnown = 0; if (t == 16) texmKnown = 0; if (t == 2) viewKnown = 0; if (t == 3) projKnown = 0;
  return ((F2)O(39))(d, t, m);
}
static HR WINAPI h_SetViewport(void* d, u32 v) {
  if (!active && !nQ) return ((F1)O(40))(d, v);
  if (v && vpKnown && samew(vp, (const void*)v, 6)) { if (!nQ) return ((F1)O(40))(d, v); return 0; }
  drain(); if (v) { cpyw(vp, (const void*)v, 6); vpKnown = scrDirty = 1; } else vpKnown = 0;
  return ((F1)O(40))(d, v);
}
static HR WINAPI h_SetRenderState(void* d, u32 s, u32 v) {
  if (!active && !nQ && !recording) return ((F2)O(50))(d, s, v);
  if (s >= 256) { drain(); return ((F2)O(50))(d, s, v); }
  if (setSlot(s, v)) return ((F2)O(50))(d, s, v);
  return 0;
}
static HR WINAPI h_ApplyStateBlock(void* d, u32 t) { drain(); forget(); return ((F1)O(54))(d, t); }
static HR WINAPI h_BeginStateBlock(void* d) { drain(); recording = 1; return ((F0)O(52))(d); }
static HR WINAPI h_EndStateBlock(void* d, u32 p) { recording = 0; forget(); return ((F1)O(53))(d, p); }
static HR WINAPI h_SetTexture(void* d, u32 st, u32 t) {
  if (!active && !nQ && !recording) return ((F2)O(61))(d, st, t);
  if (st >= 2) { drain(); return ((F2)O(61))(d, st, t); }
  if (setSlot(S_TEX + st, t)) return ((F2)O(61))(d, st, t);
  return 0;
}
static HR WINAPI h_SetTSS(void* d, u32 st, u32 t, u32 v) {
  if (!active && !nQ && !recording) return ((F3)O(63))(d, st, t, v);
  if (st >= 2 || t >= 32) { drain(); return ((F3)O(63))(d, st, t, v); }
  if (setSlot(S_TSS + st * 32 + t, v)) return ((F3)O(63))(d, st, t, v);
  return 0;
}
static HR WINAPI h_DP(void* d, u32 t, u32 s, u32 n) {
  if (!active && !nQ && !recording) { sDraws++; kindSeen(0); return ((F3)O(70))(d, t, s, n); }
  kindSeen(0);
  if (hold(0, t, s, n, 0, 0)) return 0; drain(); countOut(classHash(0)); return ((F3)O(70))(d, t, s, n); }
static HR WINAPI h_DPUP(void* d, u32 t, u32 n, u32 p, u32 s) {
  if (!active && !nQ && !recording) { sDraws++; kindSeen(1); return ((F4)O(72))(d, t, n, p, s); }
  kindSeen(1);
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
static HR WINAPI h_SetVS(void* d, u32 h) { if (!active && !nQ && !recording) return ((F1)O(76))(d, h); if (setSlot(S_FVF, h)) return ((F1)O(76))(d, h); return 0; }
static HR WINAPI h_SetStream(void* d, u32 n, u32 vb, u32 stride) {
  if (!active && !nQ && !recording) return ((F3)O(83))(d, n, vb, stride);
  if (n || recording) { drain(); return ((F3)O(83))(d, n, vb, stride); }
  if (nQ && !known[S_VB]) drain();
  if (cur[S_VB] != vb || cur[S_STRIDE] != stride) setGen++;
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
static void* createOrig;
static HR WINAPI h_CreateDevice(void* d3d, u32 a, u32 t, u32 h, u32 f, u32 pp, u32 ppDev) {
  HR r = ((F6)createOrig)(d3d, a, t, h, f, pp, ppDev);
  if (r >= 0 && ppDev && *(void**)ppDev) {
    theDev = *(void**)ppDev; patchDevice(theDev);
    ps("[d3d8wrap] adaptive layer on"); flush();
  }
  return r;
}
void* WINAPI Direct3DCreate8_(u32 sdk) {
  void* dll = LoadLibraryA("C:\\webgl\\d3d8_merge.dll");
  void* (WINAPI * create)(u32) = dll ? (void* (WINAPI*)(u32))GetProcAddress(dll, "Direct3DCreate8") : 0;
  if (!create) { ps("[d3d8wrap] adaptive: cannot load d3d8_merge.dll"); flush(); return 0; }
  bakeOk = (int (WINAPI*)(const u32*, const u8*))GetProcAddress(dll, "AnyBakeOk"); drawBaked = (void (WINAPI*)(u32, u32, u32, u32, u32, u32))GetProcAddress(dll, "AnyDrawBaked");
  void* d3d = create(sdk);
  if (d3d) { void** vt = *(void***)d3d; patch(vt, 15, (void*)h_CreateDevice, &createOrig); }
  return d3d;
}
BOOL WINAPI DllMain(void* h, u32 reason, void* r) { (void)h; (void)reason; (void)r; return 1; }
