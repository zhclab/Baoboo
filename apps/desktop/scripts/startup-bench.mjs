// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  APP,
  EXE,
  dropKeychainItem,
  launchApp,
  seedHome,
  sidecarPids,
  stopBackgroundOf,
  sleep,
  throwawayService,
  tmpDir,
} from "./lib/launch.mjs";
import { MILESTONES, startupTimes } from "./lib/startup-check.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : (process.argv[i + 1] ?? true);
};
const runs = Number(arg("runs", 3));
const copy = process.argv.includes("--copy");

const tmp = tmpDir();
const home = seedHome(tmp);
const service = throwawayService();
let exe = EXE;
let app = APP;
if (copy) {
  app = path.join(tmp, "Baoboo.app");
  execFileSync("ditto", [APP, app]);
  exe = path.join(app, "Contents/MacOS/baoboo-desktop");
}
const rows = [];
for (let i = 0; i < runs; i++) {
  const h = launchApp({ home, tmp, keychainService: service, exe });
  const deadline = Date.now() + 120_000;
  let times;
  for (;;) {
    times = startupTimes(h.read(), h.spawnedAt);
    const need = ["first_contentful_paint", "first_text", "sidecar_ready"];
    if (need.every((k) => times[k] !== null) || Date.now() > deadline || h.state.exited !== null)
      break;
    await sleep(100);
  }
  await h.quit();
  rows.push({ run: i === 0 ? (copy ? "cold (fresh copy)" : "first") : `warm #${i}`, ...times });
  await sleep(800);
}
dropKeychainItem(service);
if (sidecarPids(app).length) console.error("warning: a sidecar is still running");
const leftOver = await stopBackgroundOf(home, app);
if (leftOver.length)
  console.error(`warning: background processes still running: ${leftOver.join(",")}`);
console.log(JSON.stringify(rows, null, 1));
console.log(MILESTONES.map(([n]) => n).join(" | "));
fs.rmSync(tmp, { recursive: true, force: true });
