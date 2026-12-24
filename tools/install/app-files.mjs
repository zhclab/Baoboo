// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

export function appFilesText(app) {
  const rels = [];
  (function rec(rel) {
    for (const e of fs.readdirSync(path.join(app, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) rec(r);
      else if (e.isFile() || e.isSymbolicLink()) rels.push([r, e.isSymbolicLink()]);
    }
  })("");
  return rels
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([r, link]) => `${link ? "symlink" : sha256(fs.readFileSync(path.join(app, r)))}  ${r}\n`)
    .join("");
}

export function appArchiveProblem(archive, manifest) {
  const want = manifest?.app_bundle?.files_sha256;
  if (!/^[0-9a-f]{64}$/.test(want ?? ""))
    return "the build's manifest has no file list for the Mac app";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-archive-"));
  try {
    const r = spawnSync("tar", ["-xzf", "-", "-C", dir], { input: archive });
    if (r.status !== 0) return "the Terminal archive could not be unpacked";
    if (fs.readdirSync(dir).join("/") !== "Baoboo.app")
      return "the Terminal archive does not hold Baoboo.app alone";
    return sha256(appFilesText(path.join(dir, "Baoboo.app"))) === want
      ? null
      : "the app in the Terminal archive is not the app the build's manifest lists";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
