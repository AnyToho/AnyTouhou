#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
"""Lets all emulated processes use one instance of a cached JIT group (run after share_groups.py on the engine's .js).

A cached block gets its CPU and its relocation array as arguments, and every group imports the same memory and helpers,
so one instance per process only repeated the browser's bookkeeping for each exported function. Every process still gets
its own relocation arrays and its own table slots; addFunction() would hand out one slot per function, so the slot is
taken directly (getFunctionAddress() first, because removeFunction() needs the map it sets up). Groups with direct-call patches keep one instance per process.
It also avoids two needless copies of code bytes. Usage: share_instances.py boxedwine.js [...]"""
import sys

MARK = "/*anytouhouShareInstances*/"
EDITS = [
    ('var helpers={};var view=new Int32Array(HEAP32.buffer,importFns>>>0,importCount);for(var i=0;i<importCount;i++){helpers["fn_"+i]=wasmTable.get(view[i])}inst=new WebAssembly.Instance(mod,{env:{memory:wasmMemory},helpers});Module.wasmJitGroupInstances.set(instKey,inst);',
     MARK + 'var shareable=!!unpatched&&!unpatched.patches.length;if(!Module.wasmJitSharedGroupInstances)Module.wasmJitSharedGroupInstances=new Map;inst=shareable?Module.wasmJitSharedGroupInstances.get(groupPath):undefined;if(inst){Module.wasmJitGroupInstances.set(instKey,inst);getMergedProfile().groupInstanceReuse++;return inst}'
     'var helpers={};var view=new Int32Array(HEAP32.buffer,importFns>>>0,importCount);for(var i=0;i<importCount;i++){helpers["fn_"+i]=wasmTable.get(view[i])}inst=new WebAssembly.Instance(mod,{env:{memory:wasmMemory},helpers});Module.wasmJitGroupInstances.set(instKey,inst);if(shareable)Module.wasmJitSharedGroupInstances.set(groupPath,inst);'),
    ('if(!fn){getMergedProfile().groupInstallFail++;return undefined}tableIndex=addFunction(fn,"vii");',
     'if(!fn){getMergedProfile().groupInstallFail++;return undefined}getFunctionAddress(fn);tableIndex=getEmptyTableSlot();setWasmTableEntry(tableIndex,fn);'),
    # The bytes of a group were copied once more before compiling, only to be able to patch them.
    ('var data=new Uint8Array(unpatched.bytes);', 'var data=unpatched.patches.length?new Uint8Array(unpatched.bytes):unpatched.bytes;'),
    # Module.wasmJitDropSaves (set by the page when nothing is recorded): do not copy each new block for a cache that nobody reads.
    ('Module.wasmJitStats.saved++;if(!Module.wasmJitCache)Module.wasmJitCache=new Map;if(!Module.wasmJitCacheEips)', 'Module.wasmJitStats.saved++;if(Module.wasmJitDropSaves)return;if(!Module.wasmJitCache)Module.wasmJitCache=new Map;if(!Module.wasmJitCacheEips)'),
    ('var binary=new Uint8Array(HEAPU8.buffer,bytes>>>0,size).slice();if(!Module.wasmJitStats)', 'var binary=Module.wasmJitDropSaves?null:new Uint8Array(HEAPU8.buffer,bytes>>>0,size).slice();if(!Module.wasmJitStats)'),
]
for path in sys.argv[1:]:
    text = open(path, encoding="utf-8", newline="").read()
    if MARK in text:
        print(path, ": already patched")
        continue
    if "/*anytouhouShareGroups*/" not in text:
        sys.exit(f"{path}: run share_groups.py first")
    for old, new in EDITS:
        if text.count(old) != 1:
            sys.exit(f"{path}: expected text found {text.count(old)} times")
        text = text.replace(old, new)
    open(path, "w", encoding="utf-8", newline="").write(text)
    print(path, ": changed")
