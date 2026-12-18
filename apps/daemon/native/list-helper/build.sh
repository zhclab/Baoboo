#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific
set -eu
[ "$#" -eq 1 ] && [ -d "$1" ] || { echo "usage: build.sh PRIVATE_OUTPUT_DIRECTORY" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd -P)"
OUT="$(cd "$1" && pwd -P)"
case "$OUT" in
  "$HERE"|"$HERE"/*) echo "private output must be outside the source directory" >&2; exit 2 ;;
esac
[ ! -e "$OUT/baoboo-list-helper" ] && [ ! -L "$OUT/baoboo-list-helper" ] ||
  { echo "private output artifact already exists" >&2; exit 2; }
export DEVELOPER_DIR="${DEVELOPER_DIR:-$(xcode-select -p)}"
PIN="$HERE/../HELPER_TOOLCHAIN"
pinned() { awk -v k="$1" '$1 == k { $1 = ""; sub(/^ /, ""); print }' "$PIN"; }
SWIFT_V="$(xcrun swiftc --version 2>&1 | sed -n 's/.*Apple Swift version \([0-9.]*\).*/\1/p' | head -n 1)"
SDK_V="$(xcrun --show-sdk-version 2>/dev/null || true)"
LD_V="$(xcrun ld -v 2>&1 | sed -n 's/.*PROJECT:ld-\([0-9]*\).*/\1/p' | head -n 1)"
case " $(pinned swift) " in *" ${SWIFT_V:-none} "*) SWIFT_OK=1 ;; *) SWIFT_OK= ;; esac
if [ -z "$SWIFT_OK" ] || [ "${SDK_V:-none}" != "$(pinned sdk)" ] || [ "${LD_V:-none}" != "$(pinned ld)" ]; then
  echo "build.sh: build with the pinned native helper toolchain" >&2
  exit 3
fi
umask 077
SCRATCH="$(mktemp -d "$OUT/list-helper-build.XXXXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT
trap 'exit 1' HUP INT TERM
export TMPDIR="$SCRATCH"
cd "$HERE"
for arch in arm64 x86_64; do
  xcrun swiftc -O -target "$arch-apple-macos13.0" -module-cache-path "$SCRATCH/modcache" \
    -file-prefix-map "$HERE=/baoboo/list-helper" -file-prefix-map "$SCRATCH=/baoboo/scratch" \
    -debug-prefix-map "$HERE=/baoboo/list-helper" -debug-prefix-map "$SCRATCH=/baoboo/scratch" \
    -o "$SCRATCH/helper-$arch" main.swift
done
xcrun lipo -create -output "$SCRATCH/baoboo-list-helper" "$SCRATCH/helper-arm64" "$SCRATCH/helper-x86_64"
xcrun strip -x "$SCRATCH/baoboo-list-helper"
chmod 0755 "$SCRATCH/baoboo-list-helper"
ln "$SCRATCH/baoboo-list-helper" "$OUT/baoboo-list-helper"
