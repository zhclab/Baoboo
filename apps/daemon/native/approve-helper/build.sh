#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
export DEVELOPER_DIR="${DEVELOPER_DIR:-$(xcode-select -p)}"
SCRATCH="${SCRATCH:-${TMPDIR:-/tmp}/baoboo-build/approve-helper}"
mkdir -p "$SCRATCH" "$HERE/prebuilt"
export TMPDIR="$SCRATCH"
PIN="${BAOBOO_HELPER_TOOLCHAIN:-$HERE/../HELPER_TOOLCHAIN}"
[ -f "$PIN" ] || { echo "build.sh: no helper toolchain pin at $PIN" >&2; exit 3; }
pinned() { awk -v k="$1" '$1 == k { $1 = ""; sub(/^ /, ""); print }' "$PIN"; }
SWIFT_V="$(xcrun swiftc --version 2>&1 | sed -n 's/.*Apple Swift version \([0-9.]*\).*/\1/p' | head -n 1)"
SDK_V="$(xcrun --show-sdk-version 2>/dev/null || true)"
LD_V="$(xcrun ld -v 2>&1 | sed -n 's/.*PROJECT:ld-\([0-9]*\).*/\1/p' | head -n 1)"
case " $(pinned swift) " in *" ${SWIFT_V:-none} "*) SWIFT_OK=1 ;; *) SWIFT_OK= ;; esac
if [ -z "$SWIFT_OK" ] || [ "${SDK_V:-none}" != "$(pinned sdk)" ] || [ "${LD_V:-none}" != "$(pinned ld)" ]; then
  echo "build.sh: this toolchain (Swift ${SWIFT_V:-unknown}, macOS SDK ${SDK_V:-unknown}, ld ${LD_V:-unknown}) is not the pinned helper toolchain" >&2
  echo "  (Swift $(pinned swift), SDK $(pinned sdk), ld $(pinned ld); $PIN): build on the release Mac with that toolchain (DEVELOPER_DIR)" >&2
  exit 3
fi
cd "$HERE"
for ARCH in arm64 x86_64; do
  xcrun swiftc -O -target "$ARCH-apple-macos13.0" -module-cache-path "$SCRATCH/modcache" \
    -file-prefix-map "$HERE=/baoboo/approve-helper" -file-prefix-map "$SCRATCH=/baoboo/scratch" \
    -debug-prefix-map "$HERE=/baoboo/approve-helper" -debug-prefix-map "$SCRATCH=/baoboo/scratch" \
    -o "$SCRATCH/helper-$ARCH" main.swift
done
lipo -create -output "$SCRATCH/baoboo-approve-helper" "$SCRATCH/helper-arm64" "$SCRATCH/helper-x86_64"
strip -x "$SCRATCH/baoboo-approve-helper"
codesign --force -s - --identifier com.heybaoboo.approve-helper "$SCRATCH/baoboo-approve-helper"
cp "$SCRATCH/baoboo-approve-helper" "$HERE/prebuilt/baoboo-approve-helper"
chmod 755 "$HERE/prebuilt/baoboo-approve-helper"
( cd "$HERE" && { shasum -a 256 main.swift build.sh; shasum -a 256 prebuilt/baoboo-approve-helper; } > prebuilt/SOURCE.sha256 )
lipo -info "$HERE/prebuilt/baoboo-approve-helper"
ls -l "$HERE/prebuilt/baoboo-approve-helper"
