# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
import subprocess
D='../../d3d8wrap/build-t/d3d8wrap.c'
d=open(D).read()
s=open('adaptive.c').read()
M=[('ignore overlap','if (q->unbounded || g->unbounded) return 1;\n  if','if (1) return 0;\n  if'),
('additive ignores depth write','if (!(known[14] && !cur[14])) return 0;','' ),
('additive vs non-additive group','if (q->additive && g->additive) return 0;','if (q->additive) return 0;'),
('no tfactor restore','q->tfKnown && sent[60] != q->tf','0 && sent[60] != q->tf'),
('no world per draw','if (q->wKnown && !samew','if (0 && !samew'),
('no texm per draw','if (q->tKnown && !samew','if (0 && !samew'),
('UP data not copied','q->data = (u32)(arena + arenaUsed);','q->data = (u32)data;'),
('no stream rebind','if (!q->up && c->k[S_VB]','if (0 && c->k[S_VB]'),
('no drain on VB lock','static HR WINAPI h_VBLock(void* b, u32 off, u32 size, u32 pp, u32 flags) {\n  drain();','static HR WINAPI h_VBLock(void* b, u32 off, u32 size, u32 pp, u32 flags) {\n'),
('no final restore','if (known[id] && (sent[id] != cur[id]','if (0 && (sent[id] != cur[id]'),
('margin too small','int a = (int)(x0 - 2.0f), b = (int)(y0 - 2.0f), c = (int)(x1 + 3.0f), e = (int)(y1 + 3.0f);','int a = (int)(x0 + 6.0f), b = (int)(y0 + 6.0f), c = (int)(x1 - 6.0f), e = (int)(y1 - 6.0f);'),
('wrong y in 3D box','float y = oy - hh *','float y = oy + hh *'),
('thunks do not drain','if (nQ) sBarrier++; drain(); }','if (nQ) sBarrier++; }'),
('release missing','addRef(C[i].v[S_TEX], 1); ','')]
for name,a,b in M:
    assert s.count(a)==1,name
    open('mut.c','w').write(s.replace(a,b))
    r=subprocess.run(['sh','run.sh','mut.c','90'],capture_output=True,text=True)
    print(('caught  ' if r.returncode else 'MISSED  ')+name, '|', r.stdout.strip()[-80:])

# (three more were tried and cannot change the picture: stale grid rows cost only speed, and two kind checks in the merge DLL
#  are always preceded by a settings change that ends the batch)
# mutations of the direct lane: the baked vertices here, their conditions and batching in the merge DLL
A=[('bake: wrong matrix term','o[1] = x * w1 + y * w5','o[1] = x * w1 + y * w4'),
('bake: texture translation lost','+ v * t4 + t8','+ v * t4'),
('bake: projective world accepted','c->bake && v && worldKnown && nv <= 400 && room <= ARENA / 8 && affine()','c->bake && v && worldKnown && nv <= 400 && room <= ARENA / 8'),
('bounds: world applied twice','float mm[16]; const float* m = vpm; if (!q->baked)','float mm[16]; const float* m = vpm; if (1)'),
('factor not remembered','if (q->tfKnown) sent[60] = q->tf; sDirect++;','sDirect++;'),
('settings of the class not sent','if (shownCls != q->cls) {','if (shownCls == 0xFFFFFFFF) {')]
A+=[('class remembered too long','cur[id] = v; touch(id); if (id != 60) setGen++;','cur[id] = v; touch(id);'),
('class remembered over a new buffer','cur[S_STRIDE] != stride) setGen++;','cur[S_STRIDE] != stride) ;'),
('old screen matrix kept','viewKnown = 1; vpmDirty = scrDirty = 1; }\n  if (t == 3)','viewKnown = 1; vpmDirty = 1; }\n  if (t == 3)'),
('sprite: wrong matrix term','c = x * W[2] + y * W[6]','c = x * W[2] + y * W[5]'),
('sprite: box upside down','sy[i] = oy * w - hh','sy[i] = oy * w + hh')]
B=[('XYZ sprite corners','V5(24, g) V5(30, f)','V5(24, f) V5(30, g)'),
('XYZRHW sprite corners','V6(28, g) V6(35, f)','V6(28, f) V6(35, g)'),
('strip order in the general case','i[1] = t + 1 + (t & 1); i[2] = t + 2 - (t & 1);','i[1] = t + 1; i[2] = t + 2;'),
('texture matrix mode ignored','return ttff == 2 ? 2 : 1;','return 1;'),
('lit draws accepted','if (!ok || !k[322] || lighting ||','if (!ok || !k[322] ||'),
('tci ignored','vblend || tci ||','vblend ||'),
('stage 1 ignored','|| c1 != 1 || (psKnown && psCur)) return 0;\n  if (fvf >= 0x10000','|| (psKnown && psCur)) return 0;\n  if (fvf >= 0x10000'),
('single draw replayed','sentSinceFirst = 1;   // never replay','// never replay'),
('sprite corner order','o[20 + i] = a[15 + i]; o[25 + i] = a[10 + i]','o[20 + i] = a[10 + i]; o[25 + i] = a[15 + i]'),
('factor not set','if (factorKnown && !(rsKnownCur[60]','if (0 && !(rsKnownCur[60]')]
for src,L,layer in ((s,A,1),(d,B,0)):
    for name,a,b in L:
        assert src.count(a)==1,(name,src.count(a))
        open('mut.c','w').write(src.replace(a,b))
        r=subprocess.run(['sh','run.sh','mut.c' if layer else 'adaptive.c','90','' if layer else 'mut.c'],capture_output=True,text=True)
        print(('caught  ' if r.returncode else 'MISSED  ')+name, '|', (r.stdout+r.stderr).strip()[-80:])
