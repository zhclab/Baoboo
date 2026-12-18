// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import fs from "node:fs";
import path from "node:path";
const dir = process.argv[2];
let i = 0;
fs.writeFileSync(path.join(dir, "..", `ready-${process.pid}`), "");
for (;;) {
  try {
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "sub", String(i++ % 50)), "x");
  } catch {
  }
}
