// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { type ChildProcess } from "node:child_process";
import { spawnLeashed } from "../../daemon/test/leash.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, type AgentConfig } from "../../daemon/src/core/config.js";
import { connectRunner } from "../../daemon/src/core/runner-sock.js";
import { readLock } from "../../daemon/src/core/lock.js";
import {
  RESTART_EXIT,
  startSupervisor,
  type RunnerStatus,
  type Supervisor,
} from "../../daemon/src/core/supervisor.js";
import {
  BackgroundClient,
  serviceRunsThisCopy,
  serviceRunsOtherCopy,
  stopBackgroundService,
  viewOf,
} from "../sidecar/background.js";
import { Controller, type ControlDeps, type EventMsg } from "../sidecar/control.js";
import { everyOf } from "../../daemon/test/every.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.resolve(here, "../../daemon/test/fixtures/engine/fake-engine.mjs");

const cleanups: Array<() => Promise<void> | void> = [];
const PROCESS_TEST_MS = 30_000;
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
}, PROCESS_TEST_MS);
const until = async (f: () => boolean, ms = 8000, what = ""): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out ${what}`);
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

function world(n = 2, bootMs = 0) {
  const home = fs.mkdtempSync(path.join(process.env.BAOBOO_TEST_RUN_ROOT!, "d"));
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
  const startSup = async (
    version = "9.9.9",
    startedBy: RunnerStatus["started_by"] = "service",
    service = false,
  ): Promise<Supervisor> => {
    const r = await startSupervisor({
      home,
      version,
      startedBy,
      service,
      out: () => undefined,
      spawnEngine: (a) => {
        const k = spawnLeashed(
          process.execPath,
          [
            ...(bootMs > 0
              ? [
                  "--import",
                  `data:text/javascript,Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${bootMs})`,
                ]
              : []),
            FAKE,
            "run",
            "--agent",
            a.actor_id,
          ],
          {
            env: { ...process.env, FAKE_ENGINE_DIR: ctl },
            stdio: ["ignore", "inherit", "inherit", "ipc"],
          },
        );
        kids.push(k);
        return k;
      },
    });
    if (!r.ok) throw new Error("supervisor not started");
    cleanups.push(() => void r.supervisor.stop("stop"));
    return r.supervisor;
  };
  return { home, ctl, cs, agents, startSup };
}

function app(
  w: ReturnType<typeof world>,
  o: {
    spawn?: () => void;
    version?: string;
    serviceRunsThisCopy?: () => boolean;
    serviceRunsOtherCopy?: () => boolean;
    connect?: () => ReturnType<typeof connectRunner>;
    stopBackground?: ControlDeps["stopBackground"];
  } = {},
) {
  const events: EventMsg[] = [];
  let paused = false;
  const deps: ControlDeps = {
    version: o.version ?? "9.9.9",
    home: w.home,
    loadConfig: () => w.cs.load(),
    startRun: () =>
      new BackgroundClient({
        version: o.version ?? "9.9.9",
        connect: o.connect ?? (() => connectRunner(w.home, { timeoutMs: 500 })),
        spawnBackground: o.spawn ?? (() => undefined),
        serviceRunsThisCopy: o.serviceRunsThisCopy,
        serviceRunsOtherCopy: o.serviceRunsOtherCopy,
        retryMs: 50,
        spawnEveryMs: 200,
      }),
    pair: async () => {
      throw new Error("not here");
    },
    stopBackground: o.stopBackground,
    readPaused: () => paused,
    writePaused: (p) => {
      paused = p;
      if (p) fs.writeFileSync(path.join(w.home, "desktop-paused"), "");
      else fs.rmSync(path.join(w.home, "desktop-paused"), { force: true });
    },
    formatId: (h) => h,
    lockHolder: () => ({ role: "engine", pid: 1 }),
    holderLabel: () => "WRONG",
  };
  const ctl = new Controller(deps, (e) => events.push(e));
  cleanups.push(() => ctl.stop());
  return { ctl, events };
}

describe(
  "the desktop app as a client of the background program",
  { timeout: PROCESS_TEST_MS },
  () => {
    it("attaches to a running program and shows each AI as the program reports it", async () => {
      const w = world(2);
      const sup = await w.startSup();
      const { ctl, events } = app(w);
      ctl.start();
      expect(ctl.status().agents.map((a) => a.state)).toEqual(["connecting", "connecting"]);
      await until(
        () => everyOf(ctl.status().agents, (a) => a.state === "online", 2),
        8000,
        "online",
      );
      expect(ctl.status().state).toBe("online");
      expect(ctl.status().agents.some((a) => "held_by" in a)).toBe(false);
      expect(events.some((e) => e.event === "status")).toBe(true);
      expect(sup.status().ais).toHaveLength(2);
    });

    it("AIs whose programs start slowly (past the test runner's default limit) are still shown online", async () => {
      const w = world(2, 5500);
      await w.startSup();
      const { ctl } = app(w);
      ctl.start();
      await until(
        () => everyOf(ctl.status().agents, (a) => a.state === "online", 2),
        20_000,
        "online",
      );
      expect(ctl.status().state).toBe("online");
    });

    it("quitting the app does not take the AIs offline", async () => {
      const w = world(2);
      const sup = await w.startSup();
      const { ctl } = app(w);
      ctl.start();
      await until(
        () => everyOf(ctl.status().agents, (a) => a.state === "online", 2),
        8000,
        "online",
      );
      const pids = sup.status().ais.map((a) => a.engine_pid);
      ctl.stop();
      await new Promise((r) => setTimeout(r, 300));
      expect(sup.status().ais.map((a) => a.actual)).toEqual(["online", "online"]);
      expect(sup.status().ais.map((a) => a.engine_pid)).toEqual(pids);
      expect(sup.status().stopping).toBe(false);
    });

    it("starts the program when none runs, then attaches", async () => {
      const w = world(1);
      let spawned = 0;
      const { ctl } = app(w, {
        spawn: () => {
          spawned++;
          void w.startSup("9.9.9", "desktop");
        },
      });
      ctl.start();
      await until(() => ctl.status().agents[0]?.state === "online", 8000, "online");
      expect(spawned).toBe(1);
    });

    it("the app relays no prompt; it is only told that the AI's own approval window is open", async () => {
      const w = world(2);
      const [a, b] = w.agents as [AgentConfig, AgentConfig];
      fs.writeFileSync(path.join(w.ctl, `${a.actor_id}.mode`), "window");
      fs.writeFileSync(path.join(w.ctl, `${b.actor_id}.mode`), "ask");
      await w.startSup("9.9.9", "desktop");
      const { ctl, events } = app(w);
      ctl.start();
      await until(
        () => everyOf(ctl.status().agents, (x) => x.state === "online", 2),
        8000,
        "online",
      );
      fs.writeFileSync(path.join(w.ctl, `${b.actor_id}.go`), "");
      await until(
        () => ctl.status().agents.find((x) => x.actor_id === a.actor_id)?.window_open === "roster",
        8000,
        "window notice",
      );
      await new Promise((r) => setTimeout(r, 800));
      expect(
        events.some((e) => e.event === "roster_prompt" || e.event === "approval_request"),
      ).toBe(false);
      expect(fs.existsSync(path.join(w.ctl, `${b.actor_id}.answer`))).toBe(false);
    });

    it("the program the app starts gets nothing on stdin", () => {
      const src = fs.readFileSync(path.resolve(here, "../sidecar/background.ts"), "utf8");
      expect(src).toMatch(/stdio: \["ignore", fd, fd\]/);
      expect(src).not.toMatch(/randomBytes|windowsProof|secret/);
    });

    it("a program of another version is looked at every 30 s, not every half second", async () => {
      const w = world(0);
      let calls = 0;
      const { ctl } = app(w, {
        connect: async () => {
          calls++;
          return { ok: false, why: "protocol", detail: "0.1.0" } as const;
        },
      });
      ctl.start();
      await new Promise((r) => setTimeout(r, 1500));
      expect(calls).toBe(1);
    });

    it("a program that keeps turning the app away is reported as such, not as connecting forever", async () => {
      const w = world(1);
      const { ctl } = app(w, {
        connect: async () => ({ ok: false, why: "protocol", detail: "0.1.0" }) as const,
      });
      ctl.start();
      await until(() => ctl.status().background_refused !== undefined, 4000, "the refusal");
      const st = ctl.status();
      expect(st.background_refused).toBe("protocol");
      expect(st.state).toBe("offline");
    });

    it("a program that never answers after several starts is reported as not started, not as connecting", async () => {
      const w = world(1);
      let spawned = 0;
      const { ctl } = app(w, {
        connect: async () => ({ ok: false, why: "none" }) as const,
        spawn: () => void spawned++,
      });
      ctl.start();
      expect(ctl.status().background_start_failed).toBeUndefined();
      await until(() => ctl.status().background_start_failed === true, 4000, "the start failure");
      expect(spawned).toBeGreaterThanOrEqual(7);
      expect(ctl.status().state).toBe("offline");
    });

    it("a refusing program that another copy's login item starts is said so (a restart would not end it)", async () => {
      for (const other of [true, false]) {
        const w = world(1);
        const { ctl } = app(w, {
          connect: async () => ({ ok: false, why: "protocol", detail: "0.1.0" }) as const,
          serviceRunsOtherCopy: () => other,
        });
        ctl.start();
        await until(() => ctl.status().background_refused !== undefined, 4000, "the refusal");
        expect(ctl.status().background_refused_other_copy).toBe(other ? true : undefined);
      }
    });

    it("the app's stop ends the program for real and unloads the login item, and nothing starts it again", async () => {
      const w = world(2);
      let spawned = 0;
      let sup: Supervisor | undefined;
      const unloads: number[] = [];
      const { ctl } = app(w, {
        spawn: () => {
          spawned++;
          void w.startSup("9.9.9", "desktop").then((s) => (sup = s));
        },
        stopBackground: () =>
          stopBackgroundService({
            connect: () => connectRunner(w.home, { timeoutMs: 500 }),
            running: () => readLock(path.join(w.home, "runner.lock")) !== undefined,
            serviceInstalled: () => true,
            unloadService: async () => {
              unloads.push(Date.now());
              return { code: 113, out: "Could not find service in domain" };
            },
            pollMs: 50,
            waitMs: 15_000,
          }),
      });
      ctl.start();
      await until(
        () => everyOf(ctl.status().agents, (a) => a.state === "online", 2),
        8000,
        "online",
      );
      expect(spawned).toBe(1);
      const r = await ctl.handle({ id: 1, cmd: "stop_background" });
      expect(r).toMatchObject({
        ok: true,
        data: { stopped: true, asked: true, service: "unloaded" },
      });
      expect(unloads).toHaveLength(1);
      expect(sup?.status().stopping).toBe("stop");
      expect(sup?.status().ais.map((a) => a.actual)).toEqual(["stopped", "stopped"]);
      expect((await connectRunner(w.home, { timeoutMs: 500 })).ok).toBe(false);
      await new Promise((res) => setTimeout(res, 600));
      expect(spawned).toBe(1);
      expect(fs.existsSync(path.join(w.home, "desktop-paused"))).toBe(false);
    });

    it("the stop says when the program is still there or launchctl refused", async () => {
      const r = await stopBackgroundService({
        connect: async () => ({ ok: false, why: "protocol" }),
        running: () => true,
        serviceInstalled: () => true,
        unloadService: async () => ({ code: 5, out: "Input/output error" }),
        pollMs: 10,
        waitMs: 50,
      });
      expect(r).toEqual({ stopped: false, asked: false, service: "failed" });
      const none = await stopBackgroundService({
        connect: async () => ({ ok: false, why: "none" }),
        running: () => false,
        serviceInstalled: () => false,
        unloadService: async () => {
          throw new Error("not called without a login item");
        },
      });
      expect(none).toEqual({ stopped: true, asked: false, service: "none" });
      const busy = {
        request: async () => ({ stopping: true }),
        close: () => undefined,
      } as unknown as Extract<Awaited<ReturnType<typeof connectRunner>>, { ok: true }>["client"];
      const finishing = await stopBackgroundService({
        connect: async () => ({ ok: true, client: busy }),
        running: () => true,
        serviceInstalled: () => false,
        unloadService: async () => ({ code: 0, out: "" }),
        pollMs: 10,
        waitMs: 50,
      });
      expect(finishing).toEqual({ stopped: false, asked: true, service: "none" });
    });

    it("a program that holds its lock but does not answer is not stopped", async () => {
      const w = world(1);
      const sup = await w.startSup();
      const real = await connectRunner(w.home, { timeoutMs: 500 });
      expect(real.ok).toBe(true);
      if (real.ok) real.client.close();
      const r = await stopBackgroundService({
        connect: async () => ({ ok: false, why: "none" }),
        running: () => readLock(path.join(w.home, "runner.lock")) !== undefined,
        serviceInstalled: () => true,
        unloadService: async () => ({ code: 0, out: "" }),
        pollMs: 10,
        waitMs: 200,
      });
      expect(r).toEqual({ stopped: false, asked: false, service: "unloaded" });
      expect(sup.status().stopping).toBe(false);
    });

    it("pause and resume in the app reach every AI through the program", async () => {
      const w = world(2);
      const sup = await w.startSup();
      const { ctl } = app(w);
      ctl.start();
      await until(
        () => everyOf(ctl.status().agents, (x) => x.state === "online", 2),
        8000,
        "online",
      );
      await ctl.handle({ id: 1, cmd: "pause" });
      await until(() => everyOf(sup.status().ais, (x) => x.actual === "paused", 2), 8000, "paused");
      expect(ctl.status().state).toBe("paused");
      await ctl.handle({ id: 2, cmd: "resume" });
      await until(
        () => everyOf(ctl.status().agents, (x) => x.state === "online", 2),
        8000,
        "back online",
      );
    });

    it("a program an older copy of the app started is asked to finish and stop; one the login item started is left alone", async () => {
      const w = world(1);
      const old = await w.startSup("0.0.1", "desktop");
      const { ctl } = app(w, { version: "9.9.9" });
      ctl.start();
      expect(await old.done).toBe(0);
      ctl.stop();
      const w2 = world(1);
      const svc = await w2.startSup("0.0.1", "service");
      const b = app(w2, { version: "9.9.9" });
      b.ctl.start();
      await until(() => b.ctl.status().agents[0]?.state === "online", 8000, "online");
      expect(svc.status().stopping).toBe(false);
    });

    it("an older program the login item starts from this copy is restarted; one from another copy is left alone", async () => {
      const w = world(1);
      const old = await w.startSup("0.0.1", "service", true);
      const { ctl } = app(w, { version: "9.9.9", serviceRunsThisCopy: () => true });
      ctl.start();
      expect(await old.done).toBe(RESTART_EXIT);
      ctl.stop();
      const w2 = world(1);
      const other = await w2.startSup("0.0.1", "service", true);
      const b = app(w2, { version: "9.9.9", serviceRunsThisCopy: () => false });
      b.ctl.start();
      await until(() => b.ctl.status().agents[0]?.state === "online", 8000, "online");
      expect(other.status().stopping).toBe(false);
    });

    it("the login item counts as this copy's only by its whole path", () => {
      const dir = fs.mkdtempSync(path.join(process.env.BAOBOO_TEST_RUN_ROOT!, "p"));
      cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
      const plist = path.join(dir, "com.heybaoboo.baoboo-daemon.plist");
      const node = (app: string) => `${app}/Contents/MacOS/baoboo-node`;
      fs.writeFileSync(
        plist,
        `<array>\n    <string>${node("/Users/u/Applications/Baoboo.app")}</string>\n</array>`,
      );
      expect(serviceRunsThisCopy(node("/Users/u/Applications/Baoboo.app"), plist)).toBe(true);
      expect(serviceRunsThisCopy(node("/Applications/Baoboo.app"), plist)).toBe(false);
      expect(serviceRunsThisCopy("/usr/local/bin/node", plist)).toBe(false);
      expect(
        serviceRunsThisCopy(node("/Users/u/Applications/Baoboo.app"), path.join(dir, "none")),
      ).toBe(false);
    });

    it("a login item of another copy is told apart from none and from this copy's own", () => {
      const dir = fs.mkdtempSync(path.join(process.env.BAOBOO_TEST_RUN_ROOT!, "q"));
      cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
      const plist = path.join(dir, "com.heybaoboo.baoboo-daemon.plist");
      const node = (app: string) => `${app}/Contents/MacOS/baoboo-node`;
      expect(serviceRunsOtherCopy(node("/Applications/Baoboo.app"), plist)).toBe(false);
      fs.writeFileSync(
        plist,
        `<array>\n    <string>${node("/Applications/Baoboo.app")}</string>\n</array>`,
      );
      expect(serviceRunsOtherCopy(node("/Applications/Baoboo.app"), plist)).toBe(false);
      expect(serviceRunsOtherCopy(node("/Users/u/Applications/Baoboo.app"), plist)).toBe(true);
      fs.writeFileSync(plist, `<array>\n    <string>/usr/local/bin/node</string>\n</array>`);
      expect(serviceRunsOtherCopy(node("/Applications/Baoboo.app"), plist)).toBe(true);
    });

    it("an AI another process keeps online shows who holds it", () => {
      expect(
        viewOf({
          actual: "offline",
          reason: "kept_elsewhere",
          detail: "`baoboo run` (process 7)",
        } as never),
      ).toEqual({ state: "offline", held_by: "`baoboo run` (process 7)" });
      expect(viewOf({ actual: "failed", reason: "crashed" } as never)).toEqual({
        state: "offline",
      });
    });
  },
);
