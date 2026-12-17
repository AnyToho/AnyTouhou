#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
#
# AnyTouhou change to Boxedwine's generated engine glue (boxedwine-jit*.js, built from
# danoon2/Boxedwine commit 0fa70a84992fb5bf638f05eaf889e0b465282d90, GPL-2.0-or-later).
# Changed 2026-12-16. What it does: in instantiateMergedGroup a merged-cache group without
# direct-call patches is compiled once, kept in Module.wasmJitGroupModules and shared between the
# emulated processes, instead of being compiled again for every process. Files that carry the
# marker /*anytouhouShareGroups*/ were already changed.
#
# Usage: python3 share_groups.py boxedwine-jit.js [more .js files]
import sys
MARK = "/*anytouhouShareGroups*/"
EDITS = [
 [
  "var inst=Module.wasmJitGroupInstances.get(instKey);if(inst){getMergedProfile().groupInstanceReuse++;return inst}var mod=Module.wasmJitGroupModules&&Module.wasmJitGroupModules.get(groupPath);if(!mod){var unpatched=Module.wasmJitGroupUnpatched&&Module.wasmJitGroupUnpatched.get(groupPath);if(!unpatched)return false;if(!Module.wasmJitGroupRelocArrays)Module.wasmJitGroupRelocArrays=new Map;var data=new Uint8Array(unpatched.bytes);unpatched.entries.forEach(function(en){var count=en.relocCount>>>0;if(!count)return;var akey=en.key+procSuffix;",
  "var inst=Module.wasmJitGroupInstances.get(instKey);if(inst){getMergedProfile().groupInstanceReuse++;return inst}/*anytouhouShareGroups*/var unpatched=Module.wasmJitGroupUnpatched&&Module.wasmJitGroupUnpatched.get(groupPath);var mod=Module.wasmJitGroupModules&&Module.wasmJitGroupModules.get(groupPath);if(!mod){if(!unpatched||!unpatched.bytes)return false;if(!Module.wasmJitGroupRelocArrays)Module.wasmJitGroupRelocArrays=new Map;unpatched.entries.forEach(function(en){var count=en.relocCount>>>0;if(!count)return;var akey=en.key+procSuffix;"
 ],
 [
  "Module.wasmJitGroupRelocArrays.set(akey,{ptr,count})});unpatched.patches.forEach(function(patch){var off=patch.offset>>>0;if(data[off]!==65){throw new Error(\"bad direct-call patch offset for target=\"+patch.targetKey)}var target=Module.wasmJitGroupRelocArrays.get(patch.targetKey+procSuffix);",
  "Module.wasmJitGroupRelocArrays.set(akey,{ptr,count})});var data=new Uint8Array(unpatched.bytes);unpatched.patches.forEach(function(patch){var off=patch.offset>>>0;if(data[off]!==65){throw new Error(\"bad direct-call patch offset for target=\"+patch.targetKey)}var target=Module.wasmJitGroupRelocArrays.get(patch.targetKey+procSuffix);"
 ],
 [
  "data[off+4]=v>>>21&127|128;data[off+5]=v>>>28&15|(v&2147483648?112:0)});mod=new WebAssembly.Module(data)}var helpers={};var view=new Int32Array(HEAP32.buffer,importFns>>>0,importCount);",
  "data[off+4]=v>>>21&127|128;data[off+5]=v>>>28&15|(v&2147483648?112:0)});mod=new WebAssembly.Module(data);if(!unpatched.patches.length){if(!Module.wasmJitGroupModules)Module.wasmJitGroupModules=new Map;Module.wasmJitGroupModules.set(groupPath,mod);unpatched.bytes=null}}else if(unpatched){if(!Module.wasmJitGroupRelocArrays)Module.wasmJitGroupRelocArrays=new Map;unpatched.entries.forEach(function(en){var count=en.relocCount>>>0;if(!count)return;var akey=en.key+procSuffix;if(Module.wasmJitGroupRelocArrays.has(akey))return;var ptr=_malloc(count*4);HEAPU32.fill(0,ptr>>>2,(ptr>>>2)+count);Module.wasmJitGroupRelocArrays.set(akey,{ptr,count})});}var helpers={};var view=new Int32Array(HEAP32.buffer,importFns>>>0,importCount);"
 ]
]
for path in sys.argv[1:]:
    text = open(path, encoding="utf-8", newline="").read()
    if MARK in text:
        print(path, ": already changed"); continue
    for old, new in EDITS:
        if text.count(old) != 1:
            sys.exit(path + ": the expected engine code was not found exactly once (another engine version?)")
        text = text.replace(old, new)
    open(path, "w", encoding="utf-8", newline="").write(text)
    print(path, ": changed")
