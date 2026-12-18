// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { moveToTrash, sweepInBackground, trashDir } from "./temp-tree.js";

const made = new Set<string>();
afterAll(() => {
  const moved = moveToTrash(made, trashDir());
  made.clear();
  void sweepInBackground(moved);
});

export function shortHome(): string {
  const root = process.env.BAOBOO_TEST_RUN_ROOT ?? os.tmpdir();
  const d = fs.mkdtempSync(path.join(root, "h"));
  made.add(d);
  return d;
}
