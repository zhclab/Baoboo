#!/bin/sh
# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(dirname "$HERE")"
TOOLS="${BAOBOO_WIN_TOOLS:-$HOME/.cache/baoboo-win-tools}"
MOUNT="${BAOBOO_WIN_MOUNT:-$HOME/.cache/baoboo-win-build}"
IMAGE="$TOOLS/build-volume.sparseimage"
MIN_FREE_GB="${BAOBOO_MIN_FREE_GB:-3}"

XWIN_VERSION_TAG="v0.23.1"
XWIN_SHA256="1d74345d23ec744728124a0244696e9f21340fbb4b8a59cc1e39ba4ab18d8113"
LLVM_VERSION="23.1.5"
LLVM_SHA256="503de30ef90311e0b143623801b19af2250adac6d69faed65ad0051170202e3b"
LLVM_DIR="$TOOLS/llvm/LLVM-$LLVM_VERSION-macOS-ARM64"
LLVM_TOOLS="clang clang-23 clang-cl clang++ lld lld-link llvm-ar llvm-lib llvm-rc llvm-dlltool llvm-mt llvm-objcopy llvm-nm llvm-ranlib llvm-cvtres llvm-readobj llvm-strip"

say() { printf '%s\n' "$*"; }
die() { printf 'build-windows: %s\n' "$*" >&2; exit 1; }

check_disk() {
  free_kb="$(df -k /System/Volumes/Data | awk 'NR==2 {print $4}')"
  [ "$free_kb" -ge $((MIN_FREE_GB * 1024 * 1024)) ] ||
    die "the internal disk has only $((free_kb / 1024 / 1024)) GB free (limit $MIN_FREE_GB GB); stopping before a large step."
}

mount_volume() {
  if ! mount | grep -q " on $MOUNT "; then
    [ -f "$IMAGE" ] || die "no build volume at $IMAGE; run: $0 setup"
    mkdir -p "$MOUNT"
    hdiutil attach -quiet -nobrowse -mountpoint "$MOUNT" "$IMAGE"
  fi
  mkdir -p "$MOUNT/tmp" "$MOUNT/cargo-target" "$MOUNT/xwin-cache"
}

sha256_of() { shasum -a 256 "$1" | awk '{print $1}'; }

setup() {
  [ -d "$(dirname "$TOOLS")" ] || die "the external drive is not mounted ($(dirname "$TOOLS") is missing)."
  case "$MOUNT" in *" "*) die "BAOBOO_WIN_MOUNT must not contain spaces: $MOUNT" ;; esac
  check_disk
  mkdir -p "$TOOLS/downloads/cargo-xwin" "$TOOLS/downloads/llvm" "$TOOLS/cargo-root/bin" "$TOOLS/llvm" "$TOOLS/out"
  if [ ! -x "$TOOLS/cargo-root/bin/cargo-xwin" ]; then
    f="$TOOLS/downloads/cargo-xwin/cargo-xwin.tar.gz"
    curl --proto '=https' --proto-redir '=https' -fL --retry 3 -o "$f" "https://github.com/rust-cross/cargo-xwin/releases/download/$XWIN_VERSION_TAG/cargo-xwin-$XWIN_VERSION_TAG.universal2-apple-darwin.tar.gz"
    [ "$(sha256_of "$f")" = "$XWIN_SHA256" ] || die "cargo-xwin download does not match its checksum"
    tar -xzf "$f" -C "$TOOLS/cargo-root/bin"
  fi
  if [ ! -x "$LLVM_DIR/bin/clang-cl" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd is needed to unpack LLVM (brew install zstd)"
    f="$TOOLS/downloads/llvm/LLVM-$LLVM_VERSION-macOS-ARM64.tar.zst"
    [ -f "$f" ] || curl --proto '=https' --proto-redir '=https' -fL --retry 3 -C - -o "$f" "https://github.com/llvm/llvm-project/releases/download/llvmorg-$LLVM_VERSION/LLVM-$LLVM_VERSION-macOS-ARM64.tar.zst"
    [ "$(sha256_of "$f")" = "$LLVM_SHA256" ] || die "LLVM download does not match its checksum"
    members="LLVM-$LLVM_VERSION-macOS-ARM64/lib/clang"
    for b in $LLVM_TOOLS; do members="$members LLVM-$LLVM_VERSION-macOS-ARM64/bin/$b"; done
    # shellcheck disable=SC2086
    zstd -dc --long=31 "$f" | tar -xf - -C "$TOOLS/llvm" $members
  fi
  command -v makensis >/dev/null 2>&1 ||
    HOMEBREW_CACHE="$TOOLS/downloads/homebrew-cache" HOMEBREW_NO_AUTO_UPDATE=1 brew install makensis
  PATH="$HOME/.cargo/bin:$PATH" rustup target add x86_64-pc-windows-msvc aarch64-pc-windows-msvc
  if [ ! -f "$IMAGE" ]; then
    hdiutil create -quiet -type SPARSE -fs APFS -size 60g -volname bbwin "${IMAGE%.sparseimage}"
  fi
  mount_volume
  say "Windows build tools are ready under $TOOLS (build volume mounted at $MOUNT)."
}

build_one() {
  arch="$1"
  case "$arch" in x64) triple=x86_64-pc-windows-msvc ;; arm64) triple=aarch64-pc-windows-msvc ;; *) die "unknown architecture: $arch" ;; esac
  check_disk
  say "== Windows $arch ($triple) =="
  if [ "$arch" = arm64 ]; then
    mkdir -p "$MOUNT/shims"
    cat > "$MOUNT/shims/clang" <<SHIM
#!/bin/sh
first=1
for a in "\$@"; do
  if [ \$first = 1 ]; then set --; first=0; fi
  if [ "\$a" = "/imsvc" ]; then set -- "\$@" "-isystem"; else set -- "\$@" "\$a"; fi
done
exec "$LLVM_DIR/bin/clang" "\$@"
SHIM
    chmod +x "$MOUNT/shims/clang"
    (cd "$DESKTOP" && PATH="$MOUNT/shims:$PATH" BAOBOO_WIN_ARCH="$arch" node scripts/build-app.mjs)
  else
    (cd "$DESKTOP" && BAOBOO_WIN_ARCH="$arch" node scripts/build-app.mjs)
  fi
  BAOBOO_SKIP_WEB=1
  export BAOBOO_SKIP_WEB
  nsis_dir="$CARGO_TARGET_DIR/$triple/release/bundle/nsis"
  # shellcheck disable=SC2012
  setup_exe="$(ls -t "$nsis_dir"/*-setup.exe 2>/dev/null | head -n 1)"
  [ -n "$setup_exe" ] || die "tauri build left no installer in $nsis_dir"
  mkdir -p "$TOOLS/out"
  dest="$TOOLS/out/Baoboo-setup-$arch.exe"
  cp "$setup_exe" "$dest"
  if [ -f "$setup_exe.sig" ]; then cp "$setup_exe.sig" "$dest.sig"; fi
  if [ "$arch" = x64 ]; then cp "$dest" "$TOOLS/out/Baoboo-setup.exe"; fi
  say "installer: $dest"
  say "  from:    $setup_exe"
  say "  bytes:   $(stat -f %z "$dest")"
  say "  sha256:  $(sha256_of "$dest")"
  say "  signed:  no (Authenticode); Windows SmartScreen will warn"
}

if [ "${1:-}" = setup ]; then
  setup
  exit 0
fi

for t in "$TOOLS/cargo-root/bin/cargo-xwin" "$LLVM_DIR/bin/clang-cl" "$LLVM_DIR/bin/lld-link" "$LLVM_DIR/bin/llvm-rc"; do
  [ -x "$t" ] || die "missing $t; run: $0 setup"
done
command -v makensis >/dev/null 2>&1 || die "makensis (NSIS) is missing; run: $0 setup"
mount_volume

PATH="$LLVM_DIR/bin:$TOOLS/cargo-root/bin:$HOME/.cargo/bin:$PATH"
XWIN_CACHE_DIR="$MOUNT/xwin-cache"
CARGO_TARGET_DIR="$MOUNT/cargo-target/desktop"
TMPDIR="$MOUNT/tmp"
LC_ALL=en_US.UTF-8
export PATH XWIN_CACHE_DIR CARGO_TARGET_DIR TMPDIR LC_ALL

case "${1:-x64}" in
  x64 | arm64) build_one "${1:-x64}" ;;
  all)
    build_one x64
    build_one arm64
    ;;
  *) die "usage: $0 [setup|x64|arm64|all]" ;;
esac
