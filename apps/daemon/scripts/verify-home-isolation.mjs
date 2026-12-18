// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, console */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { diff, snapshot } from "./lib/home-snapshot.mjs";

const daemon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const before = snapshot();
console.log(`watching the real home ${before.home}`);
const r = spawnSync(
  process.execPath,
  [
    path.join(daemon, "..", "..", "node_modules", "vitest", "vitest.mjs"),
    "run",
    ...process.argv.slice(2),
  ],
  { cwd: daemon, stdio: "inherit", env: { ...process.env, HOME: before.home } },
);
const after = snapshot();
const { changed, note } = diff(before, after);
for (const l of note) console.log(`note (the running Claude Code also rewrites this file): ${l}`);
if (changed.length > 0) {
  console.error("REAL HOME CHANGED DURING THE TEST RUN:");
  for (const l of changed) console.error("  " + l);
}
console.log(
  changed.length === 0
    ? "isolation: the real ~/.codex files, ~/Library/Application Support/Baoboo and the baoboo tool entries are unchanged."
    : "isolation: FAILED",
);
process.exitCode = changed.length > 0 ? 1 : (r.status ?? 1);
