// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import { type ChildProcess } from "node:child_process";
import { spawnLeashed } from "./leash.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, type AgentConfig } from "../src/core/config.js";
import { startSupervisor } from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(here, "fixtures/engine/fake-engine.mjs");
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const until = async (f: () => boolean, ms = 8000, what = "condition"): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const ai = (n: number): AgentConfig => ({
  handle: `2000000${n}`,
  actor_id: `0193a5c2-7b1e-7000-8000-0000000004a${n}`,
  device_id: `0193a5c2-7b1e-7000-8000-0000000004d${n}`,
  driver: "claude-code",
  wake: ["channel", "headless"],
  file_roots: [],
});

describe("T-second: a second AI paired while the program runs", () => {
  it("the hook runs before the new engine starts (and not for the AIs of the first start); the running engine restarts after it", async () => {
    const home = shortHome();
    const ctl = path.join(home, "fake");
    fs.mkdirSync(ctl);
    const cs = new ConfigStore(home);
    const a = ai(1);
    const b = ai(2);
    fs.mkdirSync(cs.paths.agentDir(a.device_id), { recursive: true });
    cs.save({ server: "http://127.0.0.1:9", agents: [a], adapters: {} });
    const kids: ChildProcess[] = [];
    const spawned: string[] = [];
    cleanups.push(() => {
      for (const k of kids) k.kill("SIGKILL");
      fs.rmSync(home, { recursive: true, force: true });
    });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const r = await startSupervisor({
      home,
      env: fixtureApiEnv(home),
      version: "9.9.9",
      startedBy: "run",
      out: () => undefined,
      beforeEngines: async () => undefined,
      onAddedAi: async (x) => {
        order.push(`hook:${x.actor_id}`);
        await gate;
        return { kind: "ran" };
      },
      spawnEngine: (x) => {
        order.push(`spawn:${x.actor_id}`);
        spawned.push(x.actor_id);
        const k = spawnLeashed(process.execPath, [FAKE, "run", "--agent", x.actor_id], {
          env: { ...process.env, FAKE_ENGINE_DIR: ctl },
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        kids.push(k);
        return k;
      },
      reconcileMs: 60_000,
      heldRetryMs: 300,
      backoffMs: [200, 400, 800],
      killGraceMs: 2000,
    });
    if (!r.ok) throw new Error("not started");
    const s = r.supervisor;
    cleanups.push(() => s.stop("stop"));
    const st = (x: AgentConfig) => s.status().ais.find((y) => y.device_id === x.device_id);
    await until(() => st(a)?.actual === "online", 8000, "a online");
    expect(order).toEqual([`spawn:${a.actor_id}`]);
    fs.mkdirSync(cs.paths.agentDir(b.device_id), { recursive: true });
    cs.upsertAgent(b);
    s.reconcile();
    await until(() => order.includes(`hook:${b.actor_id}`), 8000, "hook");
    await new Promise((x) => setTimeout(x, 300));
    expect(spawned).not.toContain(b.actor_id);
    release();
    await until(() => st(b)?.actual === "online", 8000, "b online");
    await until(() => spawned.filter((x) => x === a.actor_id).length === 2, 8000, "a restarted");
    await until(() => st(a)?.actual === "online", 8000, "a online again");
    expect(order.indexOf(`hook:${b.actor_id}`)).toBeLessThan(order.indexOf(`spawn:${b.actor_id}`));
  }, 30_000);
});
