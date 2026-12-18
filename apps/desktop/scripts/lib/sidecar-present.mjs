// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { DIST } from "./paths.mjs";
export function sidecarMissing(dist = DIST, arch = process.arch, platform = process.platform) {
  const triple = arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  const want = ["sidecar/main.mjs", "sidecar/better_sqlite3.node"];
  if (platform === "darwin") want.push(`bin/baoboo-node-${triple}`);
  return want.some((f) => !fs.existsSync(path.join(dist, f)));
}
