// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
const TRIPLES = {
  arm64: "aarch64-apple-darwin",
  x64: "x86_64-apple-darwin",
};

export function tripleFor(arch) {
  const t = TRIPLES[arch];
  if (!t) throw new Error(`unsupported macOS architecture: ${arch}`);
  return t;
}

export function sidecarBinName(arch) {
  return `baoboo-node-${tripleFor(arch)}`;
}

export function sqlitePrebuildName(platform, arch) {
  return `${platform}-${arch}.node`;
}

const WIN_TRIPLES = {
  x64: "x86_64-pc-windows-msvc",
  arm64: "aarch64-pc-windows-msvc",
};

export function winTripleFor(arch) {
  const t = WIN_TRIPLES[arch];
  if (!t) throw new Error(`unsupported Windows architecture: ${arch}`);
  return t;
}

export function winBinName(name, arch) {
  return `${name}-${winTripleFor(arch)}.exe`;
}
