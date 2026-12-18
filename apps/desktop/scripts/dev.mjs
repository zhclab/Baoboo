// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import { DESKTOP_DIR, WEB_DIR } from "./lib/paths.mjs";
import { run, withCargoEnv } from "./lib/run.mjs";

await run("node", ["scripts/build-sidecar.mjs"], { cwd: DESKTOP_DIR });
const expo = spawn("pnpm", ["exec", "expo", "start", "--web", "--port", "8081"], {
  cwd: WEB_DIR,
  stdio: "inherit",
});
const stop = () => expo.kill();
process.on("exit", stop);
process.on("SIGINT", () => process.exit(130));
try {
  await run("pnpm", ["exec", "tauri", "dev", "--no-watch"], {
    cwd: DESKTOP_DIR,
    env: withCargoEnv(),
  });
} finally {
  stop();
}
