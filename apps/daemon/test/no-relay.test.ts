// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, type AgentConfig } from "../src/core/config.js";
import { readLock } from "../src/core/lock.js";
import { connectRunner } from "../src/core/runner-sock.js";
import { startSupervisor } from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";
import { pidFromFile } from "./pid-file.js";
import { leashPids, spawnLeashed } from "./leash.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const daemonRoot = path.resolve(here, "..");
const FAKE = path.join(here, "fixtures/engine/fake-engine.mjs");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const until = async (
  f: () => boolean | Promise<boolean>,
  ms = 15_000,
  what = "",
): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`timed out ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("no socket client can obtain or answer a prompt", () => {
  it("a double-forked, re-parented launcher starts the program with its own secret, and still gets nothing", async () => {
    const home = shortHome();
    const decoy = shortHome();
    const secret = crypto.randomBytes(32).toString("hex");
    const pidFile = path.join(home, "program.pid");
    const second = path.join(home, "second.mjs");
    const first = path.join(home, "first.mjs");
    fs.writeFileSync(
      second,
      `import { spawn } from "node:child_process"; import fs from "node:fs";
const wait = () => new Promise((r) => setTimeout(r, 50));
while (process.ppid !== 1) await wait();
const p = spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(path.join(daemonRoot, "bin/baoboo.mjs"))}, "run"], {
  cwd: ${JSON.stringify(daemonRoot)}, detached: true, stdio: ["pipe", "ignore", "ignore"],
  env: { PATH: process.env.PATH, HOME: ${JSON.stringify(decoy)}, BAOBOO_HOME: ${JSON.stringify(home)}, BAOBOO_STARTED_BY: "desktop",
         BAOBOO_NO_UPDATE_CHECK: "1", BAOBOO_TEST: "1", TMPDIR: ${JSON.stringify(decoy)},
         BAOBOO_TEST_STATE_DIR: ${JSON.stringify(path.join(decoy, "state"))} } }); // never the real state folder
p.stdin.end(${JSON.stringify(secret + "\n")});
fs.writeFileSync(${JSON.stringify(pidFile + ".tmp")}, String(p.pid));
fs.renameSync(${JSON.stringify(pidFile + ".tmp")}, ${JSON.stringify(pidFile)}); // a file that exists is complete
p.unref(); process.exit(0);
`,
    );
    fs.writeFileSync(
      first,
      `import { spawn } from "node:child_process";
spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(second)}], { detached: true, stdio: "ignore" }).unref();
process.exit(0);
`,
    );
    const launcher = spawn(process.execPath, [first], { stdio: "ignore" });
    await new Promise((r) => launcher.once("exit", r));
    await until(() => fs.existsSync(pidFile), 20_000, "program started");
    const pid = pidFromFile(pidFile);
    leashPids({ pids: [pid] });
    cleanups.push(async () => {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
      }
      await until(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        15_000,
        "program gone",
      );
    });
    let c: Awaited<ReturnType<typeof connectRunner>> = { ok: false, why: "none" };
    await until(
      async () => (c = await connectRunner(home, { timeoutMs: 500 })).ok,
      30_000,
      "socket",
    );
    const conn = c as Awaited<ReturnType<typeof connectRunner>>;
    if (!conn.ok) throw new Error("no socket");
    const client = conn.client;
    cleanups.push(() => client.close());
    const proof = crypto.createHmac("sha256", secret).update("windows|").digest("hex");
    await expect(client.request("subscribe", { windows: true, proof })).rejects.toMatchObject({
      code: "no_windows",
    });
    await expect(
      client.request("answer", { ask_id: "a".repeat(32), answer: "allow" }),
    ).rejects.toMatchObject({
      code: "unknown_command",
    });
    await client.request("stop");
    await until(() => readLock(path.join(home, "runner.lock")) === undefined, 15_000, "stopped");
  }, 60_000);

  it("an engine's ask is never passed to any client, and nothing answers it", async () => {
    const home = shortHome();
    const ctl = path.join(home, "fake");
    fs.mkdirSync(ctl);
    const a: AgentConfig = {
      handle: "10000001",
      actor_id: "0193a5c2-7b1e-7000-8000-0000000000a1",
      device_id: "0193a5c2-7b1e-7000-8000-0000000000d1",
      driver: "claude-code",
      wake: ["channel", "headless"],
      file_roots: [],
    };
    const cs = new ConfigStore(home);
    fs.mkdirSync(cs.paths.agentDir(a.device_id), { recursive: true });
    cs.save({ server: "http://127.0.0.1:9", agents: [a], adapters: {} });
    fs.writeFileSync(path.join(ctl, `${a.actor_id}.mode`), "ask");
    const kids: ChildProcess[] = [];
    cleanups.push(() => void kids.forEach((k) => k.kill("SIGKILL")));
    const r = await startSupervisor({
      home,
      env: fixtureApiEnv(home),
      version: "1",
      startedBy: "desktop",
      out: () => undefined,
      spawnEngine: (x) => {
        const k = spawnLeashed(process.execPath, [FAKE, "run", "--agent", x.actor_id], {
          env: { ...process.env, FAKE_ENGINE_DIR: ctl },
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        kids.push(k);
        return k;
      },
    });
    if (!r.ok) throw new Error("not started");
    cleanups.push(async () => void (await r.supervisor.stop("stop")));
    const c = await connectRunner(home);
    if (!c.ok) throw new Error(c.why);
    cleanups.push(() => c.client.close());
    const events: string[] = [];
    c.client.on((e) => events.push(e));
    await c.client.request("subscribe");
    await until(() => r.supervisor.status().ais[0]?.actual === "online", 8000, "online");
    fs.writeFileSync(path.join(ctl, `${a.actor_id}.go`), "");
    await new Promise((res) => setTimeout(res, 1500));
    expect(events).not.toContain("ask");
    expect(fs.existsSync(path.join(ctl, `${a.actor_id}.answer`))).toBe(false);
  });
});
