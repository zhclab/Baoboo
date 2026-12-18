// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const NODE_VERSION = "22.23.3";

export const NODE_SHA256 = {
  "22.23.3": {
    "node-v22.23.3-darwin-arm64.tar.gz":
      "23b25245dcfb9af7262f8ff142e9e2e0af025368117329e7a7458a51e5922f53",
    "node-v22.23.3-darwin-x64.tar.gz":
      "8a677b0219178efd6eb0e475457c4afb452b521a92f6e67845a73bd85727f2a8",
    "node-v22.23.3-win-arm64.zip":
      "33dad22e4cef5ee8f9fbb1b0d037fdacd0e56d12a4580f0d63f68b894deab535",
    "node-v22.23.3-win-x64.zip": "2b0ff57b049cda1bbcea2240eec20467018713c1efe1f7360c2681859b90ed71",
  },
};

export function pinnedSha256(version, file) {
  const want = NODE_SHA256[version]?.[file];
  if (!want)
    throw new Error(
      `no pinned checksum for ${file} (add it to NODE_SHA256 in scripts/lib/node-dist.mjs)`,
    );
  return want;
}

export function nodeTarballName(version, arch) {
  return `node-v${version}-darwin-${arch}.tar.gz`;
}

export function nodeDistUrl(version, file) {
  return `https://nodejs.org/dist/v${version}/${file}`;
}

export function parseShasums(text, file) {
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/.exec(line.trim());
    if (m && m[2] === file) return m[1];
  }
  throw new Error(`no checksum for ${file} in SHASUMS256.txt`);
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

export async function ensureNode({ arch, cacheDir, version = NODE_VERSION, override }) {
  if (override) {
    if (!fs.existsSync(override)) throw new Error(`BAOBOO_NODE_BIN not found: ${override}`);
    return override;
  }
  const tarName = nodeTarballName(version, arch);
  const dir = path.join(cacheDir, `node-v${version}-darwin-${arch}`);
  const bin = path.join(dir, "bin", "node");
  if (fs.existsSync(bin)) return bin;
  fs.mkdirSync(cacheDir, { recursive: true });
  const tarPath = path.join(cacheDir, tarName);
  const want = pinnedSha256(version, tarName);
  if (!fs.existsSync(tarPath) || sha256File(tarPath) !== want)
    await download(nodeDistUrl(version, tarName), tarPath);
  const got = sha256File(tarPath);
  if (want !== got) {
    fs.rmSync(tarPath, { force: true });
    throw new Error(`checksum mismatch for ${tarName}: expected ${want}, got ${got}`);
  }
  execFileSync("tar", [
    "-xzf",
    tarPath,
    "-C",
    cacheDir,
    `node-v${version}-darwin-${arch}/bin/node`,
  ]);
  return bin;
}

export function nodeWinZipName(version, arch) {
  return `node-v${version}-win-${arch}.zip`;
}

export async function ensureNodeWin({ arch, cacheDir, version = NODE_VERSION }) {
  const zipName = nodeWinZipName(version, arch);
  const dir = path.join(cacheDir, `node-v${version}-win-${arch}`);
  const exe = path.join(dir, "node.exe");
  if (fs.existsSync(exe)) return exe;
  fs.mkdirSync(cacheDir, { recursive: true });
  const zipPath = path.join(cacheDir, zipName);
  const want = pinnedSha256(version, zipName);
  if (!fs.existsSync(zipPath)) await download(nodeDistUrl(version, zipName), zipPath);
  const got = sha256File(zipPath);
  if (want !== got) {
    fs.rmSync(zipPath, { force: true });
    throw new Error(`checksum mismatch for ${zipName}: expected ${want}, got ${got}`);
  }
  execFileSync("unzip", [
    "-q",
    "-o",
    zipPath,
    `node-v${version}-win-${arch}/node.exe`,
    "-d",
    cacheDir,
  ]);
  return exe;
}
