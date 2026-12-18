// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { DESKTOP_DIR, TAURI_DIR } from "./lib/paths.mjs";
import { sidecarMissing } from "./lib/sidecar-present.mjs";
import { run, withCargoEnv } from "./lib/run.mjs";
import { stageHelper } from "./lib/helper.mjs";
import { decoyTestEnv, realHomeSnapshot, snapshotChanges } from "./lib/decoy-env.mjs";

stageHelper();
if (sidecarMissing()) await run("node", ["scripts/build-sidecar.mjs"], { cwd: DESKTOP_DIR });
const args = process.argv.slice(2);
const base = withCargoEnv();
if (args[0] === "test") {
  const { env, dir } = decoyTestEnv(base);
  const before = realHomeSnapshot();
  try {
    await run("cargo", args, { cwd: TAURI_DIR, env });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const changed = snapshotChanges(before, realHomeSnapshot());
  if (changed.length) {
    console.error(`cargo test changed the real home: ${changed.join(", ")}`);
    process.exitCode = 1;
  }
} else await run("cargo", args, { cwd: TAURI_DIR, env: base });
