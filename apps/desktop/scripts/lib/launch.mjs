// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TAURI_DIR } from "./paths.mjs";

export const APP = path.join(TAURI_DIR, "target/release/bundle/macos/Baoboo.app");
export const EXE = path.join(APP, "Contents/MacOS/baoboo-desktop");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function seedHome(tmp) {
  const home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, "agents/smoke-device"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(home, "agents/smoke-device/device.key"),
    crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    "server: http://127.0.0.1:9\nagents:\n  - handle: '11111111'\n    actor_id: smoke-actor\n    device_id: smoke-device\n    driver: claude-code\n",
    { mode: 0o600 },
  );
  return home;
}

function appNodeProcesses(app) {
  const node = `${app}/Contents/MacOS/baoboo-node `;
  let out;
  try {
    out = execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" });
  } catch {
    return [];
  }
  return out
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m && m[2].startsWith(node))
    .map((m) => ({ pid: m[1], args: m[2].slice(node.length).trim().split(/\s+/).slice(1) }));
}

export function sidecarPids(app = APP) {
  return appNodeProcesses(app)
    .filter((p) => p.args[0] === "serve")
    .map((p) => p.pid);
}

export function backgroundPids(app = APP) {
  return appNodeProcesses(app)
    .filter((p) => p.args[0] === "run")
    .map((p) => p.pid);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
function elapsedMs(pid) {
  let t;
  try {
    t = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return undefined;
  }
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(t);
  return m ? (((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 60 + +m[3]) * 60 + +m[4]) * 1000 : undefined;
}
const lockPid = (file, app) => {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    const n = Number(j.pid);
    const since = Date.parse(j.since);
    if (!Number.isSafeInteger(n) || n <= 1 || !Number.isFinite(since)) return undefined;
    if (!appNodeProcesses(app).some((p) => Number(p.pid) === n)) return undefined;
    const el = elapsedMs(n);
    return el !== undefined && Date.now() - el <= since + 2000 ? n : undefined;
  } catch {
    return undefined;
  }
};

export async function stopBackgroundOf(home, app = APP, waitMs = 20_000) {
  const pids = [lockPid(path.join(home, "runner.lock"), app)];
  try {
    for (const d of fs.readdirSync(path.join(home, "agents")))
      pids.push(lockPid(path.join(home, "agents", d, "engine.lock"), app));
  } catch {
  }
  for (const pid of pids.filter((p) => p && alive(p))) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
    }
  }
  const end = Date.now() + waitMs;
  while (Date.now() < end && pids.some((p) => p && alive(p))) await sleep(200);
  for (const pid of pids.filter((p) => p && alive(p))) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }
  await sleep(200);
  return backgroundPids(app).filter((p) => pids.includes(Number(p)));
}

export function launchApp({ home, tmp, keychainService, exe = EXE, extraEnv = {}, arch }) {
  const out = path.join(tmp, `report-${crypto.randomBytes(3).toString("hex")}.json`);
  const spawnedAt = Date.now();
  const child = spawn(arch ? "arch" : exe, arch ? [`-${arch}`, exe] : [], {
    env: {
      ...process.env,
      BAOBOO_HOME: home,
      BAOBOO_SMOKE_OUT: out,
      BAOBOO_KEYCHAIN_SERVICE: keychainService,
      ...extraEnv,
    },
    stdio: "ignore",
  });
  const state = { exited: null };
  child.on("exit", (code) => (state.exited = code ?? -1));
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(out, "utf8"));
    } catch {
      return {};
    }
  };
  const quit = async () => {
    fs.writeFileSync(`${out}.quit`, "");
    for (let i = 0; i < 40 && state.exited === null; i++) await sleep(250);
    if (state.exited === null) {
      child.kill("SIGKILL");
      return false;
    }
    return true;
  };
  return { child, state, read, quit, spawnedAt, out };
}

export function throwawayService() {
  return `com.heybaoboo.desktop.smoke.${crypto.randomBytes(4).toString("hex")}`;
}

export function dropKeychainItem(service) {
  if (!/^com\.heybaoboo\.desktop\.smoke\.[0-9a-f]{8}$/.test(service))
    throw new Error(`refusing to delete a Keychain item that is not a throwaway one: ${service}`);
  try {
    execFileSync("security", ["delete-generic-password", "-s", service], { stdio: "ignore" });
  } catch {
  }
}

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-smoke-"));
}
