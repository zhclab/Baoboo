// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { configureFolderLocks } from "../../../src/core/folder-lock.js";
import { lockFolder } from "../../../src/adapters/policy.js";

const [locks, folder, tag, log, hold, wait] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const say = (w: string): void => fs.appendFileSync(log, `${Date.now()} ${tag} ${w}\n`);
configureFolderLocks(locks);
say("ready");
const rel = await lockFolder(folder, () => say("queued"), { waitMs: Number(wait), holdMs: 60_000 });
if (!rel) {
  say("folder_busy");
  process.exit(0);
}
say("start");
if (hold.startsWith("until:")) {
  const release = hold.slice("until:".length);
  while (!fs.existsSync(release)) await new Promise((r) => setTimeout(r, 20));
} else await new Promise((r) => setTimeout(r, Number(hold)));
say("end");
rel();
process.exit(0);
