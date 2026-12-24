// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import { type ChildProcess } from "node:child_process";
import { spawnLeashed } from "./leash.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigStore, type AgentConfig } from "../src/core/config.js";
import { connectRunner } from "../src/core/runner-sock.js";
import {
  PAUSE_DRAIN_MS,
  RESTART_EXIT,
  readStateFile,
  startSupervisor,
  type RunnerStatus,
  type Supervisor,
} from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";
import { lockWaitsDuring } from "./lock-open-recorder.js";
import { everyOf } from "./every.js";
import { REPLACED_OWNER_LINE } from "../src/core/replaced.js";
import { describeAi } from "../src/commands/status-background.js";

vi.mock("better-sqlite3", async (orig) =>
  (await import("./lock-open-recorder.js")).recordingSqlite(orig),
);

const here = path.dirname(fileURLToPath(import.meta.url));
const daemonRoot = path.resolve(here, "..");
const FAKE = path.join(here, "fixtures/engine/fake-engine.mjs");

const cleanups: Array<() => Promise<void> | void> = [];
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
  handle: `1000000${n}`,
  actor_id: `0193a5c2-7b1e-7000-8000-0000000000a${n}`,
  device_id: `0193a5c2-7b1e-7000-8000-0000000000d${n}`,
  driver: "claude-code",
  wake: ["channel", "headless"],
  file_roots: [],
});

function world(n: number) {
  const home = shortHome();
  const ctl = path.join(home, "fake");
  fs.mkdirSync(ctl);
  const cs = new ConfigStore(home);
  const agents = Array.from({ length: n }, (_, i) => ai(i + 1));
  for (const a of agents) fs.mkdirSync(cs.paths.agentDir(a.device_id), { recursive: true });
  cs.save({ server: "http://127.0.0.1:9", agents, adapters: {} });
  const kids: ChildProcess[] = [];
  cleanups.push(() => {
    for (const k of kids) k.kill("SIGKILL");
    fs.rmSync(home, { recursive: true, force: true });
  });
  const mode = (a: AgentConfig, m: string) =>
    fs.writeFileSync(path.join(ctl, `${a.actor_id}.mode`), m);
  const started = (a: AgentConfig): string[] =>
    fs.readdirSync(ctl).filter((f) => f.startsWith(`${a.actor_id}.`) && f.endsWith(".started"));
  const spawnEngine = (a: AgentConfig): ChildProcess => {
    const k = spawnLeashed(process.execPath, [FAKE, "run", "--agent", a.actor_id], {
      env: { ...process.env, FAKE_ENGINE_DIR: ctl },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    kids.push(k);
    return k;
  };
  return { home, ctl, cs, agents, mode, started, spawnEngine, kids };
}

async function start(
  w: ReturnType<typeof world>,
  over: Partial<Parameters<typeof startSupervisor>[0]> = {},
) {
  const lines: string[] = [];
  const r = await startSupervisor({
    home: w.home,
    env: fixtureApiEnv(w.home),
    version: "9.9.9",
    startedBy: "run",
    out: (l) => lines.push(l),
    spawnEngine: w.spawnEngine,
    reconcileMs: 60_000,
    heldRetryMs: 300,
    backoffMs: [200, 400, 800],
    killGraceMs: 2000,
    ...over,
  });
  if (!r.ok) throw new Error("not started");
  const s = r.supervisor;
  cleanups.push(async () => {
    await s.stop("stop");
  });
  return { s, lines };
}
const aiOf = (s: Supervisor, a: AgentConfig) =>
  s.status().ais.find((x) => x.device_id === a.device_id)!;

describe("one engine process per AI", () => {
  it("starts one engine per paired AI, each with its own process and state file; reports them online", async () => {
    const w = world(3);
    const { s } = await start(w);
    await until(() => everyOf(s.status().ais, (a) => a.actual === "online", 3), 8000, "all online");
    const pids = s.status().ais.map((a) => a.engine_pid);
    expect(new Set(pids).size).toBe(3);
    for (const a of w.agents) {
      expect(w.started(a)).toHaveLength(1);
      const f = readStateFile(w.home, a.device_id)!;
      expect(f).toMatchObject({ desired: "running", actual: "online", host: "claude-code" });
      expect(f.engine_pid).toBe(aiOf(s, a).engine_pid);
      expect(fs.statSync(path.join(w.home, "agents", a.device_id, "state.json")).mode & 0o777).toBe(
        0o600,
      );
    }
  });

  it("a crash of one engine does not touch the others; it is started again with backoff and recorded as failed meanwhile", async () => {
    const w = world(2);
    const [a, b] = w.agents as [AgentConfig, AgentConfig];
    w.mode(a, "crash");
    const { s, lines } = await start(w, { backoffMs: [300, 600, 1200] });
    await until(() => aiOf(s, b).actual === "online", 8000, "b online");
    const bPid = aiOf(s, b).engine_pid;
    await until(() => aiOf(s, a).actual === "failed", 8000, "a failed");
    expect(aiOf(s, a)).toMatchObject({
      reason: "crashed",
      detail: "stopped unexpectedly (exit code 1); Baoboo will try again",
    });
    expect(readStateFile(w.home, a.device_id)).toMatchObject({
      actual: "failed",
      reason: "crashed",
    });
    await until(() => w.started(a).length >= 3, 10_000, "a restarted twice");
    expect(aiOf(s, a).restarts).toBeGreaterThanOrEqual(2);
    expect(lines.join("\n")).toMatch(
      /stopped unexpectedly\. Baoboo will try again\.[\s\S]*Detail: exit code 1\./,
    );
    expect(aiOf(s, b).engine_pid).toBe(bPid);
    expect(w.started(b)).toHaveLength(1);
    w.mode(a, "ok");
    await until(() => aiOf(s, a).actual === "online", 10_000, "a back online");
  }, 20_000);

  it("picks up a newly paired, a changed and a removed AI from config.yaml without a restart", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    const { s } = await start(w);
    await until(() => aiOf(s, a)?.actual === "online", 8000, "a online");
    const aPid = aiOf(s, a).engine_pid;
    const b = ai(2);
    fs.mkdirSync(w.cs.paths.agentDir(b.device_id), { recursive: true });
    w.cs.upsertAgent(b);
    await until(() => aiOf(s, b)?.actual === "online", 8000, "b online");
    expect(aiOf(s, a).engine_pid).toBe(aPid);
    w.cs.upsertAgent({ ...b, model: "other" });
    await until(
      () => w.started(b).length === 2 && aiOf(s, b).actual === "online",
      8000,
      "b restarted",
    );
    expect(
      fs.readdirSync(w.ctl).some((f) => f.startsWith(`${b.actor_id}.`) && f.endsWith(".drained")),
    ).toBe(true);
    expect(aiOf(s, a).engine_pid).toBe(aPid);
    w.cs.removeAgent(a.device_id);
    await until(() => !s.status().ais.some((x) => x.device_id === a.device_id), 8000, "a removed");
    expect(readStateFile(w.home, a.device_id)).toMatchObject({ actual: "removed" });
    expect(w.started(a)).toHaveLength(1);
  });

  it("`desired: stopped` and the app's pause stop engines; taking them away starts them again", async () => {
    const w = world(2);
    const [a, b] = w.agents as [AgentConfig, AgentConfig];
    const { s } = await start(w);
    await until(() => everyOf(s.status().ais, (x) => x.actual === "online", 2), 8000, "online");
    const raw = fs.readFileSync(w.cs.paths.config, "utf8");
    fs.writeFileSync(
      w.cs.paths.config,
      raw.replace(`device_id: ${a.device_id}`, `device_id: ${a.device_id}\n    desired: stopped`),
    );
    await until(() => aiOf(s, a).actual === "stopped", 8000, "a stopped");
    expect(aiOf(s, a)).toMatchObject({ desired: "stopped", reason: "owner" });
    expect(aiOf(s, b).actual).toBe("online");
    fs.writeFileSync(path.join(w.home, "desktop-paused"), "");
    await until(() => aiOf(s, b).actual === "paused", 8000, "b paused");
    fs.rmSync(path.join(w.home, "desktop-paused"));
    fs.writeFileSync(w.cs.paths.config, raw);
    await until(() => everyOf(s.status().ais, (x) => x.actual === "online", 2), 8000, "both back");
  });

  it("a change of config.yaml or the pause file counts within seconds even when the folder watch never fires", async () => {
    const watch = vi.spyOn(fs, "watch").mockImplementation(() => {
      throw new Error("no watch here");
    });
    cleanups.push(() => watch.mockRestore());
    const w = world(2);
    const [a, b] = w.agents as [AgentConfig, AgentConfig];
    const { s } = await start(w);
    await until(() => everyOf(s.status().ais, (x) => x.actual === "online", 2), 8000, "online");
    const raw = fs.readFileSync(w.cs.paths.config, "utf8");
    fs.writeFileSync(
      w.cs.paths.config,
      raw.replace(`device_id: ${a.device_id}`, `device_id: ${a.device_id}\n    desired: stopped`),
    );
    await until(() => aiOf(s, a).actual === "stopped", 4000, "a stopped");
    fs.writeFileSync(path.join(w.home, "desktop-paused"), "");
    await until(() => aiOf(s, b).actual === "paused", 4000, "b paused");
    fs.rmSync(path.join(w.home, "desktop-paused"));
    fs.writeFileSync(w.cs.paths.config, raw);
    await until(() => everyOf(s.status().ais, (x) => x.actual === "online", 2), 6000, "both back");
  });

  it("an AI kept online by another process is left alone, shown with who holds it, and tried again", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "held");
    const holder = spawnLeashed(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      stdio: "ignore",
    });
    cleanups.push(() => void holder.kill("SIGKILL"));
    fs.writeFileSync(
      path.join(w.home, "agents", a.device_id, "engine.lock"),
      JSON.stringify({ pid: holder.pid, role: "run", since: new Date().toISOString() }),
    );
    const { s } = await start(w);
    await until(() => aiOf(s, a)?.reason === "kept_elsewhere", 8000, "held");
    expect(aiOf(s, a)).toMatchObject({
      actual: "offline",
      detail: `\`baoboo run\` (process ${holder.pid})`,
      held_old: true,
    });
    await new Promise((r) => setTimeout(r, 1000));
    expect(w.started(a)).toHaveLength(0);
    holder.kill("SIGKILL");
    w.mode(a, "ok");
    await until(() => aiOf(s, a).actual === "online", 8000, "taken over");
  });

  it("an AI whose live holder lost its record (kernel lock held, no engine.lock) never stalls the loop", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    const db = path.join(w.home, "agents", a.device_id, "engine.lock.db");
    const holder = spawnLeashed(
      process.execPath,
      [
        "-e",
        `const D=require("better-sqlite3");const d=new D(${JSON.stringify(db)});d.exec("BEGIN EXCLUSIVE");` +
          `process.stdout.write("held\\n");setInterval(()=>{},1000);`,
      ],
      { cwd: daemonRoot, stdio: ["ignore", "pipe", "inherit"] },
    );
    cleanups.push(() => void holder.kill("SIGKILL"));
    await new Promise<void>((r) => holder.stdout!.once("data", () => r()));
    const { monitorEventLoopDelay } = await import("node:perf_hooks");
    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    const { s } = await start(w, { heldRetryMs: 50 });
    await until(() => aiOf(s, a)?.reason === "kept_elsewhere", 8000, "held");
    const { opens, waits } = await lockWaitsDuring(
      () => new Promise((r) => setTimeout(r, 1500)),
      (f) => f === db,
    );
    h.disable();
    const maxMs = h.max / 1e6;
    process.stdout.write(`supervisor loop: longest stall ${maxMs.toFixed(1)} ms (informational)\n`);
    expect(aiOf(s, a)).toMatchObject({ actual: "offline", detail: "another Baoboo program" });
    expect(w.started(a)).toHaveLength(0);
    expect(opens.length).toBeGreaterThan(1);
    expect(waits).toEqual([]);
  });

  it("config.lock held by another process never stalls the loop; the settings are read once it is free", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    const { s } = await start(w);
    await until(() => aiOf(s, a)?.actual === "online", 8000, "online");
    const holder = spawnLeashed(
      process.execPath,
      [
        "-e",
        `const D=require("better-sqlite3");const d=new D(${JSON.stringify(path.join(w.home, "config.lock.db"))});` +
          `d.exec("BEGIN EXCLUSIVE");process.stdout.write("held\\n");setTimeout(()=>{d.exec("ROLLBACK");d.close();process.exit(0);},1500);`,
      ],
      { cwd: daemonRoot, stdio: ["ignore", "pipe", "inherit"] },
    );
    cleanups.push(() => void holder.kill("SIGKILL"));
    await new Promise<void>((r) => holder.stdout!.once("data", () => r()));
    const raw = fs.readFileSync(w.cs.paths.config, "utf8");
    fs.writeFileSync(
      w.cs.paths.config,
      raw.replace(`device_id: ${a.device_id}`, `device_id: ${a.device_id}\n    desired: stopped`),
    );
    const { monitorEventLoopDelay } = await import("node:perf_hooks");
    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    const { opens, waits } = await lockWaitsDuring(
      async () => {
        for (let i = 0; i < 5; i++) {
          s.reconcile();
          await new Promise((r) => setTimeout(r, 100));
        }
      },
      (f) => f.endsWith("config.lock.db"),
    );
    h.disable();
    const maxMs = h.max / 1e6;
    process.stdout.write(
      `supervisor loop with config.lock held: longest stall ${maxMs.toFixed(1)} ms (informational)\n`,
    );
    expect(opens.length).toBeGreaterThan(0);
    expect(waits).toEqual([]);
    expect(aiOf(s, a).actual).toBe("online");
    await until(() => aiOf(s, a).actual === "stopped", 8000, "read once free");
  });

  it("an AI disconnected for good is not started again until its row changes", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "ended");
    const { s } = await start(w);
    await until(() => aiOf(s, a)?.reason === "ended", 8000, "ended");
    await new Promise((r) => setTimeout(r, 600));
    s.reconcile();
    expect(w.started(a)).toHaveLength(1);
    w.mode(a, "ok");
    w.cs.upsertAgent({ ...a, model: "new" });
    await until(() => aiOf(s, a).actual === "online", 8000, "started after change");
  });

  it("an AI whose connection kept being taken over says so and is not started again until its row changes", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "replaced");
    const { s, lines } = await start(w);
    await until(() => aiOf(s, a)?.reason === "replaced", 8000, "replaced");
    expect(lines.some((l) => l.includes(REPLACED_OWNER_LINE))).toBe(true);
    const shown = describeAi(aiOf(s, a), Date.now(), true);
    expect(shown).toContain("kept taking over its connection");
    expect(shown).not.toMatch(/4409|daemon|bind/);
    await new Promise((r) => setTimeout(r, 600));
    s.reconcile();
    expect(w.started(a)).toHaveLength(1);
  });
});

describe("drain", () => {
  it("the app's pause lets an answer that is already running finish instead of cutting it", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "busy");
    const { s } = await start(w);
    await until(() => aiOf(s, a)?.busy === 1, 8000, "busy");
    fs.writeFileSync(path.join(w.home, "desktop-paused"), "");
    await new Promise((r) => setTimeout(r, 1500));
    expect(aiOf(s, a).actual).not.toBe("paused");
    fs.writeFileSync(path.join(w.ctl, `${a.actor_id}.done`), "");
    await until(() => aiOf(s, a).actual === "paused", 8000, "paused after the answer");
    const drained = fs.readdirSync(w.ctl).filter((f) => f.endsWith(".drained"));
    expect(drained.map((f) => fs.readFileSync(path.join(w.ctl, f), "utf8"))).toEqual(["idle"]);
    fs.rmSync(path.join(w.home, "desktop-paused"));
  });

  it("the pause's wait is short and fixed", () => {
    expect(PAUSE_DRAIN_MS).toBe(20_000);
  });

  it("stop: no engine is killed while it works; the program exits when the work has ended", async () => {
    const w = world(2);
    const [a, b] = w.agents as [AgentConfig, AgentConfig];
    w.mode(a, "busy");
    const { s } = await start(w);
    await until(() => aiOf(s, a)?.busy === 1 && aiOf(s, b)?.actual === "online", 8000, "busy");
    expect(s.busy()).toBe(true);
    let code: number | undefined;
    void s.stop("stop").then((c) => (code = c));
    await until(() => w.kids.filter((k) => k.exitCode !== null).length === 1, 8000, "b drained");
    await new Promise((r) => setTimeout(r, 400));
    expect(code).toBeUndefined();
    expect(s.status().stopping).toBe("stop");
    expect(aiOf(s, a).finishing).toBe("stop");
    fs.writeFileSync(path.join(w.ctl, `${a.actor_id}.done`), "");
    await until(() => code !== undefined, 8000, "stopped");
    expect(code).toBe(0);
    const drained = fs.readdirSync(w.ctl).filter((f) => f.endsWith(".drained"));
    expect(drained.map((f) => fs.readFileSync(path.join(w.ctl, f), "utf8")).sort()).toEqual([
      "idle",
      "idle",
    ]);
    expect(readStateFile(w.home, a.device_id)).toMatchObject({ actual: "stopped" });
    const again = await startSupervisor({
      home: w.home,
      env: fixtureApiEnv(w.home),
      version: "9.9.9",
      startedBy: "run",
      socket: false,
      spawnEngine: w.spawnEngine,
      out: () => undefined,
    });
    expect(again.ok).toBe(true);
    if (again.ok) await again.supervisor.stop("stop");
  });

  it("an engine that does not keep its drain bound is killed after it, plus the grace", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "busy");
    const { s } = await start(w, { killGraceMs: 300 });
    await until(() => aiOf(s, a)?.busy === 1, 8000, "busy");
    const t0 = Date.now();
    expect(await s.stop("stop")).toBe(0);
    expect(Date.now() - t0).toBeLessThan(15_000);
  });

  it("an engine whose drain never ends is stopped after its bound plus the grace, and that is said", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "stuck");
    const { s, lines } = await start(w, { killGraceMs: 300 });
    await until(() => aiOf(s, a)?.busy === 1, 8000, "busy");
    const t0 = Date.now();
    expect(await s.stop("stop")).toBe(0);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4000);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(lines.join("\n")).toMatch(
      /did not finish its work within 1 min of being asked to stop, so it was stopped/,
    );
  });

  it("an update under a login service exits with the restart code after draining", async () => {
    const w = world(1);
    const { s } = await start(w, { service: true, startedBy: "service" });
    await until(() => s.status().ais[0]?.actual === "online", 8000, "online");
    expect(await s.stop("restart")).toBe(RESTART_EXIT);
  });

  it("a stop during a restart wins: the program exits as stopped, so the login service does not start it again", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "stuck");
    const { s } = await start(w, { service: true, startedBy: "service", killGraceMs: 300 });
    await until(() => aiOf(s, a)?.busy === 1, 8000, "busy");
    const restarting = s.stop("restart");
    await until(() => aiOf(s, a)?.actual !== "online", 8000, "restart begun");
    const stopping = s.stop("stop");
    expect(await stopping).toBe(0);
    expect(await restarting).toBe(0);
    expect(s.status().ais[0]?.reason).not.toBe("updating");
  }, 60_000);
});

describe("an update restart", () => {
  it("says updating (never online) while a running answer finishes, and waits for it", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "busy");
    const { s } = await start(w, { service: true, startedBy: "service" });
    await until(() => aiOf(s, a)?.busy === 1, 8000, "busy");
    const restarting = s.stop("restart");
    await until(() => aiOf(s, a)?.reason === "updating", 8000, "updating");
    expect(aiOf(s, a).actual).not.toBe("online");
    fs.writeFileSync(path.join(w.ctl, `${a.actor_id}.done`), "1");
    expect(await restarting).toBe(RESTART_EXIT);
    expect(
      fs
        .readdirSync(w.ctl)
        .filter((f) => f.endsWith(".drained"))
        .map((f) => fs.readFileSync(path.join(w.ctl, f), "utf8")),
    ).toEqual(["idle"]);
  }, 30_000);

  it("tells the update guard of an engine that crashes with no reason, and of nothing else", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "crash");
    let crashes = 0;
    const { s } = await start(w, { backoffMs: [100, 100], onEngineCrash: () => crashes++ });
    await until(() => crashes >= 2, 10_000, "two crashes told");
    expect(aiOf(s, a).reason).toBe("crashed");
  });

  it("tells the first time an AI is online once", async () => {
    const w = world(2);
    let n = 0;
    const { s } = await start(w, { onFirstOnline: () => n++ });
    await until(() => everyOf(s.status().ais, (x) => x.actual === "online", 2), 8000, "online");
    expect(n).toBe(1);
  });
});

describe("one owner per data folder", () => {
  it("a second background program on the same data folder does not start, and names the one that runs", async () => {
    const w = world(1);
    const script = path.join(w.home, "first.mts");
    fs.writeFileSync(
      script,
      `import { startSupervisor } from ${JSON.stringify(path.join(daemonRoot, "src/core/supervisor.ts"))};
const r = await startSupervisor({ home: ${JSON.stringify(w.home)}, env: { ...process.env, BAOBOO_SERVER: ${JSON.stringify(fixtureApiEnv(w.home).BAOBOO_SERVER)} }, version: "1", startedBy: "run", socket: false, spawnEngine: () => { throw new Error("none"); }, out: () => {} });
process.stdout.write(r.ok ? "held\\n" : "refused\\n");
setInterval(() => {}, 1000);
`,
    );
    const first = spawnLeashed(process.execPath, ["--import", "tsx", script], {
      cwd: daemonRoot,
      stdio: ["ignore", "pipe", "inherit"],
    });
    cleanups.push(() => void first.kill("SIGKILL"));
    let said = "";
    first.stdout!.on("data", (d) => (said += String(d)));
    await until(() => said.includes("held"), 15_000, "first holds");
    const second = await startSupervisor({
      home: w.home,
      env: fixtureApiEnv(w.home),
      version: "1",
      startedBy: "run",
      socket: false,
      spawnEngine: w.spawnEngine,
      out: () => undefined,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.holder).toMatchObject({ pid: first.pid, role: "supervisor" });
    expect(w.started(w.agents[0]!)).toHaveLength(0);
    first.kill("SIGKILL");
    await new Promise((r) => first.once("exit", r));
    const third = await startSupervisor({
      home: w.home,
      env: fixtureApiEnv(w.home),
      version: "1",
      startedBy: "run",
      socket: false,
      spawnEngine: w.spawnEngine,
      out: () => undefined,
    });
    expect(third.ok).toBe(true);
    if (third.ok) await third.supervisor.stop("stop");
  }, 30_000);
});

describe("runner.sock", () => {
  it("status, reload and stop over the socket; status events reach a subscriber; an engine's open window is reported", async () => {
    const w = world(2);
    const [a] = w.agents as [AgentConfig, AgentConfig];
    w.mode(a, "window");
    const { s } = await start(w);
    const c = await connectRunner(w.home);
    if (!c.ok) throw new Error(`not connected: ${c.why}`);
    cleanups.push(() => c.client.close());
    expect(c.client.version).toBe("9.9.9");
    const events: Array<[string, unknown]> = [];
    c.client.on((e, d) => events.push([e, d]));
    const st = await c.client.request<RunnerStatus>("subscribe");
    expect(st).toMatchObject({
      proto: 1,
      version: "9.9.9",
      pid: process.pid,
      started_by: "run",
      service: false,
    });
    await until(
      () => events.some(([e, d]) => e === "status" && (d as RunnerStatus).ais.length === 2),
      8000,
      "status events",
    );
    await until(() => aiOf(s, a)?.window_open === "roster", 8000, "window notice");
    await expect(c.client.request("reload")).resolves.toMatchObject({ proto: 1 });
    await expect(c.client.request("restart")).rejects.toMatchObject({ code: "no_service" });
    await c.client.request("stop");
    expect(await s.done).toBe(0);
  });
});

describe("window notices are counted", () => {
  it("approval + roster open; approval closes -> roster; roster closes -> none", async () => {
    const w = world(1);
    const [a] = w.agents as [AgentConfig];
    w.mode(a, "windows");
    const { s } = await start(w);
    const step = (n: number) => fs.writeFileSync(path.join(w.ctl, `${a.actor_id}.step${n}`), "");
    step(0);
    await until(() => aiOf(s, a)?.window_open === "roster", 8000, "roster open");
    step(1);
    await until(() => aiOf(s, a)?.window_open === "approval", 8000, "approval open");
    step(2);
    await until(() => aiOf(s, a)?.window_open === "roster", 8000, "back to roster");
    step(3);
    await until(() => aiOf(s, a)?.window_open === undefined, 8000, "none");
  }, 30_000);
});

describe("an engine that cannot start", () => {
  it("is started once, not in a loop; failed with its reason; the others stay online", async () => {
    const w = world(2);
    w.mode(w.agents[0]!, "unusable");
    const { s } = await start(w);
    await until(() => aiOf(s, w.agents[0]!).actual === "failed", 8000, "failed");
    await until(() => aiOf(s, w.agents[1]!).actual === "online", 8000, "the other online");
    await new Promise((r) => setTimeout(r, 1500));
    expect(w.started(w.agents[0]!)).toHaveLength(1);
    expect(aiOf(s, w.agents[0]!)).toMatchObject({ actual: "failed", reason: "adapter_unknown" });
  });
});

describe("fixing the adapter re-arms the AI", () => {
  it("unusable, then the owner adds the adapter: started again, without a change to the AI's own row", async () => {
    const w = world(1);
    const a = { ...w.agents[0]!, cli: "nope" };
    w.cs.upsertAgent(a);
    w.mode(a, "unusable");
    const { s } = await start(w);
    await until(() => aiOf(s, a).actual === "failed", 8000, "failed");
    expect(aiOf(s, a)).toMatchObject({ reason: "adapter_unknown" });
    w.mode(a, "ok");
    const cfg = w.cs.load();
    w.cs.save({ ...cfg, adapters: { nope: { extends: "opencode" } } });
    expect(w.cs.load().agents[0]).toEqual(cfg.agents[0]);
    s.reconcile();
    await until(() => aiOf(s, a).actual === "online", 8000, "online again");
    expect(w.started(a)).toHaveLength(2);
  });
});
