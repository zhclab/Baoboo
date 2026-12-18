#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
TOOLS="${BAOBOO_WIN_TOOLS:-$HOME/.cache/baoboo-win-tools}"
MOUNT="${BAOBOO_WIN_MOUNT:-$HOME/.cache/baoboo-win-build}"
LLVM_BIN="$(ls -d "$TOOLS"/llvm/LLVM-*/bin | tail -n 1)"
if ! mount | grep -q " on $MOUNT "; then
  hdiutil attach -quiet -nobrowse -mountpoint "$MOUNT" "$TOOLS/build-volume.sparseimage"
fi
export PATH="$LLVM_BIN:$TOOLS/cargo-root/bin:$HOME/.cargo/bin:$PATH"
export XWIN_CACHE_DIR="$MOUNT/xwin-cache" CARGO_TARGET_DIR="$MOUNT/cargo-target/helper" TMPDIR="$MOUNT/tmp"
TRIPLE=x86_64-pc-windows-msvc
cd "$HERE"
RUSTFLAGS="--remap-path-prefix=$HOME/.cargo=cargo --remap-path-prefix=$HOME/.rustup=rustup -C link-arg=/Brepro" \
  cargo xwin build --release --locked --target "$TRIPLE"
mkdir -p prebuilt
cp "$CARGO_TARGET_DIR/$TRIPLE/release/baoboo-roster-helper.exe" prebuilt/baoboo-roster-helper.exe
{ shasum -a 256 Cargo.toml Cargo.lock .cargo/config.toml build.sh src/main.rs src/proto.rs src/layout.rs src/ui.rs; shasum -a 256 prebuilt/baoboo-roster-helper.exe; } > prebuilt/SOURCE.sha256
ls -l prebuilt/baoboo-roster-helper.exe
