// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_DIR } from "./lib/paths.mjs";
import {
  APP,
  EXE,
  dropKeychainItem,
  launchApp,
  seedHome,
  sidecarPids,
  backgroundPids,
  stopBackgroundOf,
  sleep,
  throwawayService,
  tmpDir,
} from "./lib/launch.mjs";
import { run } from "./lib/run.mjs";
import { evaluateSmoke } from "./lib/smoke-check.mjs";
import { startupProblems, startupTimes } from "./lib/startup-check.mjs";

const TIMEOUT_MS = 90_000;
const MAX_FCP_MS = Number(process.env.BAOBOO_SMOKE_MAX_FCP_MS || 2000);
const appArg = process.argv.indexOf("--app");
const app = appArg > 0 ? path.resolve(process.argv[appArg + 1]) : APP;
const archArg = process.argv.indexOf("--arch");
const arch = archArg > 0 ? process.argv[archArg + 1] : undefined;
const exe = appArg > 0 ? path.join(app, "Contents/MacOS/baoboo-desktop") : EXE;

if (!process.argv.includes("--no-build") && appArg < 0) {
  await run("node", ["scripts/build-app.mjs"], {
    cwd: DESKTOP_DIR,
    env: { ...process.env, BAOBOO_BUNDLES: "app" },
  });
}
if (!fs.existsSync(exe)) throw new Error(`no bundle at ${app}; run pnpm build:app`);

const tmp = tmpDir();
const home = seedHome(tmp);
const service = throwawayService();
const problems = [];

async function launchOnce(label, budgetMs) {
  const h = launchApp({ home, tmp, keychainService: service, exe, arch });
  const started = Date.now();
  let p = ["timed out"];
  while (Date.now() - started < TIMEOUT_MS && h.state.exited === null) {
    p = evaluateSmoke(h.read(), { expectAgents: 1 });
    if (p.length === 0) break;
    await sleep(250);
  }
  const report = h.read();
  const sidecars = sidecarPids(app);
  const times = startupTimes(report, h.spawnedAt);
  const timing = startupProblems(times, { maxFirstPaintMs: budgetMs });
  let screenshot = "(screencapture unavailable)";
  if (label === "warm") {
    try {
      screenshot = path.join(tmp, "window.png");
      execFileSync("screencapture", ["-x", screenshot], { stdio: "ignore" });
    } catch {
    }
  }
  const quit = await h.quit();
  if (!quit) problems.push(`${label}: the app did not quit when asked`);
  await sleep(500);
  const left = sidecarPids(app);
  if (left.length) problems.push(`${label}: sidecar still running after quit: ${left.join(",")}`);
  if (backgroundPids(app).length === 0)
    problems.push(`${label}: the background program did not keep running after the app quit`);
  if (sidecars.length === 0)
    problems.push(`${label}: no sidecar process was running during the test`);
  problems.push(...p.map((x) => `${label}: ${x}`), ...timing.map((x) => `${label}: ${x}`));
  return { times, report, screenshot };
}

const first = await launchOnce("first", MAX_FCP_MS * 10);
const warm = await launchOnce("warm", MAX_FCP_MS);

console.log(
  JSON.stringify(
    {
      ok: problems.length === 0,
      problems,
      budget_ms: { warm_first_contentful_paint: MAX_FCP_MS },
      startup_ms_since_spawn: { first: first.times, warm: warm.times },
      report: warm.report,
      screenshot: warm.screenshot,
    },
    null,
    2,
  ),
);
const leftOver = await stopBackgroundOf(home, app);
if (leftOver.length)
  console.error(`warning: background processes still running: ${leftOver.join(",")}`);
dropKeychainItem(service);
fs.rmSync(home, { recursive: true, force: true });
process.exit(problems.length === 0 ? 0 : 1);
