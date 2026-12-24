// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

export function callableHelper(committed: string): string {
  if (process.platform !== "darwin") return committed;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-callable-helper-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const copy = path.join(dir, path.basename(committed));
  fs.copyFileSync(committed, copy);
  fs.chmodSync(copy, 0o755);
  const r = spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", copy], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`codesign could not sign the test copy: ${r.stderr}`);
  return copy;
}
