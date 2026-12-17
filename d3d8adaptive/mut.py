# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
import subprocess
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
