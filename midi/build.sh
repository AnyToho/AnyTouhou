#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (c) 2026 ToFo (GitHub: AnyToho)
# Builds ../anytouhou-midi.wasm (clang 18, lld 18). tsf.h is TinySoundFont at commit a3621a19c6504885cd9583e6e26c35bc954fc8ec, unchanged.
cd "$(dirname "$0")" && clang --target=wasm32 -O2 -ffreestanding -fno-builtin-memcpy -fno-builtin-memset -nostdlib -Wall -Wno-unused-function \
  -Wl,--no-entry -Wl,-z,stack-size=65536 -Wl,--strip-all -o ../anytouhou-midi.wasm anytouhou-midi.c
