// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  autoUpdateEnabled,
  BAD_VERSION_EXIT,
  autoUpdateOnce,
  setAutoUpdate,
  startAutoUpdater,
  type AutoUpdateDeps,
  runShell,
  realAutoUpdateDeps,
} from "../src/core/auto-update.js";
import { makeTestReleaseKey, signingFetch } from "./release-test-key.js";
import { takeLastUpdate } from "../src/core/update-guard.js";
import { NO_REPLY } from "../src/commands/install-readiness.js";
import { restartSupervisorForUpdate } from "../src/commands/run-modes.js";
import { RESTART_EXIT } from "../src/core/supervisor.js";

const KEY = makeTestReleaseKey();
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const sha = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");

function setup(
  o: {
    latest?: string;
    exit?: number;
    busy?: () => boolean;
    base?: boolean;
    latestHash?: string;
  } = {},
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-au-"));
  dirs.push(home);
  if (o.base !== false) fs.writeFileSync(path.join(home, "dl-base"), "https://dl.test/x");
  const latest = o.latest ?? "9.0.0";
  const tgz = Buffer.from(`tarball ${latest}`);
  const installs: Array<{ script: string; env: NodeJS.ProcessEnv }> = [];
  const restarts: number[] = [];
  const logs: string[] = [];
  const fetchFn = (async (url: string) => {
    const name = url.split("/").pop()!;
    if (name === "latest.json")
      return new Response(
        JSON.stringify({
          version: latest,
          ...(o.latestHash === "none" ? {} : { sha256: o.latestHash ?? sha(tgz) }),
        }),
      );
    if (name === "install.sh") return new Response("#!/bin/sh\necho the installer\n");
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  const deps: AutoUpdateDeps = {
    home,
    env: { HOME: home },
    fetch: signingFetch(KEY, fetchFn),
    releaseKeys: [KEY.pub],
    currentVersion: "0.1.0",
    inFlight: o.busy ?? (() => false),
    runInstaller: async (script, env) => (installs.push({ script, env }), o.exit ?? 0),
    restartService: async () => (restarts.push(1), { kind: "requested" }),
    observeInstalled: async () => NO_REPLY,
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
  };
  return { deps, installs, restarts, home, logs, tgz };
}

describe("auto-update: the release information's hash", () => {
  it("the installer is told the hash latest.json names (it refuses a download that does not match it)", async () => {
    const t = setup({ latestHash: "1".repeat(64) });
    expect(await autoUpdateOnce(t.deps, true)).toBe("restart_requested");
    expect(t.installs[0]!.env.BAOBOO_EXPECT_SHA256).toBe("1".repeat(64));
  });
  it("latest.json without a hash: nothing is installed", async () => {
    const t = setup({ latestHash: "none" });
    expect(await autoUpdateOnce(t.deps, true)).toBe("error");
    expect(t.installs).toEqual([]);
  });
  it("an update address that is not https is not used (a saved http address is ignored in a release build)", async () => {
    const t = setup();
    fs.writeFileSync(path.join(t.home, "dl-base"), "http://dl.test/x");
    expect(await autoUpdateOnce(t.deps, true)).toBe("no_base");
  });
});

describe("auto-update", () => {
  it("leaves the data guard's recovery alone and does not record an install or restart", async () => {
    const s = setup({ exit: 3 });
    const advice = "Baoboo refused to open newer data. Check it with:\n  baoboo doctor";
    s.deps.runInstaller = async () => {
      s.logs.push(advice);
      return { code: 3, kind: "exited", advice: "shown" };
    };
    s.deps.settleSwap = () => undefined;
    expect(await autoUpdateOnce(s.deps, true)).toBe("kept_old");
    expect(s.logs).toEqual([advice, "The update didn't finish."]);
    expect(s.restarts).toEqual([]);
    expect(fs.existsSync(path.join(s.home, "update-pending.json"))).toBe(false);
  });

  it.each([
    ["silent", "exit 13", true],
    [
      "current installer progress",
      "printf 'baoboo-install-v1\n' >&3; echo 'Checking package'; exit 13",
      true,
    ],
    [
      "current installer advice",
      "printf 'baoboo-install-v1\nrecovery\n' >&3; echo 'Run the install command again.' >&2; exit 13",
      false,
    ],
  ] as const)(
    "gives one fallback only when the %s failure needs it",
    async (_name, script, fallback) => {
      const s = setup();
      const output: string[] = [];
      const log = (line: string) => {
        output.push(line);
      };
      const current = realAutoUpdateDeps({
        home: s.home,
        ...(s.deps.env ? { env: s.deps.env } : {}),
        log: { warn: log, info: log },
        inFlight: s.deps.inFlight,
        restartService: s.deps.restartService,
      });
      s.deps.runInstaller = (_installer, env) => current.runInstaller(script, env);
      s.deps.settleSwap = () => undefined;
      expect(await autoUpdateOnce(s.deps, true)).toBe("kept_old");
      const commands = s.logs.join("\n").match(/^ {2}baoboo .+$/gm) ?? [];
      expect(commands).toEqual(fallback ? ["  baoboo doctor"] : []);
      expect(output.join("\n").includes("Run the install command again.")).toBe(!fallback);
      expect(s.restarts).toHaveLength(0);
      expect(fs.existsSync(path.join(s.home, "update-pending.json"))).toBe(false);
    },
  );

  it("a failed restart has one recovery, no success notice, and retries only the installed copy", async () => {
    const s = setup();
    s.deps.restartService = async () => {
      s.restarts.push(1);
      if (s.restarts.length === 1) throw new Error("restart could not be requested");
      return { kind: "requested" };
    };
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).not.toMatch(/updated|is ready|restart was requested/i);
    expect(s.logs.join("\n").match(/^ {2}baoboo .+$/gm)).toHaveLength(1);
    expect(takeLastUpdate(s.home)).toBeUndefined();
    expect(
      JSON.parse(fs.readFileSync(path.join(s.home, "update-pending.json"), "utf8")),
    ).toMatchObject({ to: "9.0.0", starts: 0 });
    expect(JSON.parse(fs.readFileSync(path.join(s.home, "auto-update.json"), "utf8"))).toEqual({
      restart: { from: "0.1.0", to: "9.0.0" },
    });

    const fetch = vi.fn<NonNullable<AutoUpdateDeps["fetch"]>>();
    expect(await autoUpdateOnce({ ...s.deps, fetch })).toBe("restart_requested");
    expect(fetch).not.toHaveBeenCalled();
    expect(s.restarts).toHaveLength(2);
    expect(s.installs).toHaveLength(1);
    expect(s.logs[1]).toContain("A restart was requested; the new version hasn't been verified");
    expect(s.logs[1]).not.toContain("is ready");
    expect(takeLastUpdate(s.home)).toBeUndefined();

    const observeInstalled = vi.fn<NonNullable<AutoUpdateDeps["observeInstalled"]>>(
      async () => NO_REPLY,
    );
    expect(await autoUpdateOnce({ ...s.deps, fetch, observeInstalled }, true)).toBe(
      "restart_requested",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(observeInstalled).toHaveBeenCalledTimes(1);
    expect(s.restarts).toHaveLength(2);
    expect(
      JSON.parse(fs.readFileSync(path.join(s.home, "auto-update.json"), "utf8")),
    ).toMatchObject({
      restart: { phase: "requested" },
    });
  });

  it("a resolved not-restarted disposition stays pending; an exact ready runner ends retries without restarting it", async () => {
    const s = setup();
    s.deps.restartService = async () => (s.restarts.push(1), { kind: "refused", reason: "failed" });
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    s.deps.observeInstalled = async () => ({ code: 4, reason: "draining" });
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    expect(s.logs.at(-1)).toMatch(/status --ready.*9\.0\.0/);
    s.deps.observeInstalled = async () => ({ code: 0, reason: "ready", version: "9.0.0" });
    expect(await autoUpdateOnce(s.deps, true)).toBe("ready");
    expect(s.logs.at(-1)).toBe("Baoboo is ready (version 9.0.0).");
    expect(s.restarts).toHaveLength(1);
    expect(s.installs).toHaveLength(1);
    expect(
      JSON.parse(fs.readFileSync(path.join(s.home, "auto-update.json"), "utf8")),
    ).toMatchObject({
      restart: { phase: "verified" },
    });
  });

  it.each(["requested", "verified"] as const)(
    "a cached %s phase cannot substitute for a live exact-version probe",
    async (phase) => {
      const s = setup();
      s.deps.now = () => 100_000;
      await autoUpdateOnce(s.deps, true);
      const state = path.join(s.home, "auto-update.json");
      fs.writeFileSync(
        state,
        JSON.stringify({ checked_at: 100_000, restart: { from: "0.1.0", to: "9.0.0", phase } }),
      );
      const fetch = vi.fn<NonNullable<AutoUpdateDeps["fetch"]>>();
      const observeInstalled = vi
        .fn<NonNullable<AutoUpdateDeps["observeInstalled"]>>()
        .mockResolvedValueOnce({ code: 0, reason: "ready", version: "9.0.0" })
        .mockResolvedValueOnce({ code: 0, reason: "ready", version: "0.1.0" })
        .mockResolvedValueOnce({ code: 4, reason: "draining" });
      expect(await autoUpdateOnce({ ...s.deps, fetch, observeInstalled })).toBe("ready");
      expect(await autoUpdateOnce({ ...s.deps, fetch, observeInstalled }, true)).toBe(
        "restart_pending",
      );
      expect(await autoUpdateOnce({ ...s.deps, fetch, observeInstalled }, true)).toBe(
        "restart_pending",
      );
      expect(observeInstalled).toHaveBeenCalledTimes(3);
      expect(fetch).not.toHaveBeenCalled();
      expect(s.installs).toHaveLength(1);
      expect(s.restarts).toHaveLength(1);
      expect(s.logs.filter((line) => line.includes("is ready"))).toEqual(
        phase === "requested" ? ["Baoboo is ready (version 9.0.0)."] : [],
      );
    },
  );

  it.each(["daily", "nudge"] as const)(
    "%s verifies a requested restart without making another request",
    async (mode) => {
      vi.useFakeTimers();
      const s = setup();
      s.deps.observeInstalled = vi
        .fn<NonNullable<AutoUpdateDeps["observeInstalled"]>>()
        .mockResolvedValueOnce(NO_REPLY)
        .mockResolvedValue({ code: 0, reason: "ready", version: "9.0.0" });
      const stop = startAutoUpdater(s.deps, {
        firstMs: mode === "daily" ? 5 : 60_000,
        dayMs: 60_000,
        retryWaitsMs: [40],
      });
      try {
        if (mode === "nudge") stop.nudge(() => true);
        await vi.advanceTimersByTimeAsync(150);
        expect(s.deps.observeInstalled).toHaveBeenCalledTimes(2);
        expect(s.restarts).toHaveLength(1);
        expect(s.installs).toHaveLength(1);
        expect(s.logs.at(-1)).toBe("Baoboo is ready (version 9.0.0).");
      } finally {
        stop();
        vi.useRealTimers();
      }
    },
  );

  it("checks every cached phase against fresh local evidence before returning ready", async () => {
    type Observation = Awaited<ReturnType<NonNullable<AutoUpdateDeps["observeInstalled"]>>>;
    const evidence: readonly Observation[] = [
      NO_REPLY,
      { code: 0, reason: "ready", version: "9.0.0" },
      { code: 0, reason: "ready", version: "0.1.0" },
      { code: 0, reason: "ready", version: "7.0.0" },
      { code: 2, reason: "other_version", version: "7.0.0" },
      { code: 3, reason: "starting" },
      { code: 4, reason: "holder" },
      { code: 4, reason: "draining" },
      { code: 8, reason: "inconclusive" },
    ];
    for (const phase of [undefined, "requested", "verified"] as const) {
      for (const elapsed of [0, 24 * 60 * 60 * 1000]) {
        for (const observation of evidence) {
          const s = setup();
          s.deps.now = () => 100_000 + elapsed;
          await autoUpdateOnce(s.deps, true);
          fs.writeFileSync(
            path.join(s.home, "auto-update.json"),
            JSON.stringify({ checked_at: 100_000, restart: { from: "0.1.0", to: "9.0.0", phase } }),
          );
          const fetch = vi.fn<NonNullable<AutoUpdateDeps["fetch"]>>();
          const observeInstalled = vi.fn(async () => observation);
          const result = await autoUpdateOnce({ ...s.deps, fetch, observeInstalled });
          expect(result === "ready").toBe(
            observation.code === 0 && observation.version === "9.0.0",
          );
          expect(observeInstalled).toHaveBeenCalledTimes(1);
          const restartable =
            observation.code === 1 || (observation.code === 0 && observation.version === "0.1.0");
          expect(s.restarts).toHaveLength(restartable && (!phase || elapsed > 0) ? 2 : 1);
          expect(fetch).not.toHaveBeenCalled();
          expect(s.installs).toHaveLength(1);
        }
      }
    }
  });

  it("measures the restart cooldown from acceptance and rebases it once if the clock goes back", async () => {
    const s = setup();
    const day = 24 * 60 * 60 * 1000;
    let now = day * 3;
    s.deps.now = () => now;
    const restart = s.deps.restartService;
    s.deps.restartService = async () => {
      now += 60_000;
      return restart();
    };
    const state = () => JSON.parse(fs.readFileSync(path.join(s.home, "auto-update.json"), "utf8"));
    await autoUpdateOnce(s.deps, true);
    expect(state().checked_at).toBe(day * 3 + 60_000);
    now = day;
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    expect(state().checked_at).toBe(day);
    now = day * 2 - 1;
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    expect(state().checked_at).toBe(day);
    expect(s.restarts).toHaveLength(1);
    now++;
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    expect(s.restarts).toHaveLength(2);
    expect(s.installs).toHaveLength(1);
  });

  it("does not use a readiness reply after the pending package enters rollback", async () => {
    const s = setup();
    let now = 100_000;
    s.deps.now = () => now;
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    now += 24 * 60 * 60 * 1000;
    s.deps.observeInstalled = async () => {
      const state = path.join(s.home, "update-pending.json");
      fs.writeFileSync(
        state,
        JSON.stringify({ ...JSON.parse(fs.readFileSync(state, "utf8")), rollback_wanted: true }),
      );
      return NO_REPLY;
    };
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    expect(s.restarts).toHaveLength(1);
    expect(s.installs).toHaveLength(1);
  });

  it("a manually started copy gets one honest recovery, without an updated notice", async () => {
    const s = setup();
    const stop = vi.fn(async () => RESTART_EXIT);
    s.deps.restartService = () => restartSupervisorForUpdate(false, stop);
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    expect(stop).not.toHaveBeenCalled();
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).not.toMatch(/was updated|is ready|restart was requested/i);
    expect(s.logs.join("\n").match(/^ {2}baoboo .+$/gm)).toHaveLength(1);
    expect(takeLastUpdate(s.home)).toBeUndefined();
  });

  it("a managed snapshot reports only the drain disposition, including an owner stop that wins", async () => {
    const service = setup();
    const stop = vi.fn(async () => RESTART_EXIT);
    service.deps.restartService = () => restartSupervisorForUpdate(true, stop);
    expect(await autoUpdateOnce(service.deps, true)).toBe("restart_requested");
    expect(stop).toHaveBeenCalledExactlyOnceWith("restart");
    expect(service.logs[0]).not.toContain("is ready");
    expect(takeLastUpdate(service.home)).toBeUndefined();

    const cancelled = setup();
    cancelled.deps.restartService = () => restartSupervisorForUpdate(true, async () => 0);
    expect(await autoUpdateOnce(cancelled.deps, true)).toBe("restart_pending");
    expect(cancelled.logs).toHaveLength(1);
    expect(cancelled.logs[0]).toContain("Baoboo was stopped for the update.");
    expect(cancelled.logs[0]).not.toContain("A restart was requested");
    expect(takeLastUpdate(cancelled.home)).toBeUndefined();
  });

  it("an adapter that lost its runtime result was not accepted", async () => {
    const s = setup();
    s.deps.restartService = vi.fn().mockResolvedValue(undefined);
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    expect(takeLastUpdate(s.home)).toBeUndefined();
    expect(s.logs[0]).not.toMatch(/updated|is ready|restart was requested/i);
  });

  it("opt-out and in-flight delivery still block a pending restart", async () => {
    let busy = false;
    const s = setup({ busy: () => busy });
    s.deps.restartService = async () => (s.restarts.push(1), { kind: "refused", reason: "busy" });
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_pending");
    busy = true;
    expect(await autoUpdateOnce(s.deps, true)).toBe("busy");
    setAutoUpdate(s.home, false);
    busy = false;
    expect(await autoUpdateOnce(s.deps, true, { tooOld: true })).toBe("disabled");
    expect(s.restarts).toHaveLength(1);
    expect(s.installs).toHaveLength(1);
  });

  it.each(["daily", "nudge"] as const)(
    "%s timer retries only a failed restart and stops once requested",
    async (mode) => {
      vi.useFakeTimers();
      const s = setup();
      s.deps.restartService = async () => (
        s.restarts.push(1),
        s.restarts.length === 1 ? { kind: "refused", reason: "failed" } : { kind: "requested" }
      );
      const stop = startAutoUpdater(s.deps, {
        firstMs: mode === "daily" ? 5 : 60_000,
        dayMs: 60_000,
        retryWaitsMs: [40],
      });
      try {
        if (mode === "nudge") stop.nudge(() => true);
        await vi.advanceTimersByTimeAsync(20);
        expect(s.restarts).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(150);
        expect(s.restarts).toHaveLength(2);
        expect(s.installs).toHaveLength(1);
      } finally {
        stop();
        vi.useRealTimers();
      }
    },
  );

  it("a daily/urgent overlap cannot start a second installer or restart", async () => {
    const s = setup();
    const install = s.deps.runInstaller;
    let started!: () => void;
    const sawInstaller = new Promise<void>((done) => {
      started = done;
    });
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    s.deps.runInstaller = async (script, env) => {
      started();
      await held;
      return install(script, env);
    };
    const check = autoUpdateOnce(s.deps, true);
    await sawInstaller;
    try {
      expect(await autoUpdateOnce({ ...s.deps }, true, { tooOld: true })).toBe("busy");
    } finally {
      release();
    }
    expect(await check).toBe("restart_requested");
    expect(s.installs).toHaveLength(1);
    expect(s.restarts).toHaveLength(1);
  });

  it("runs the release's signed installer for the new version, then restarts the service", async () => {
    const s = setup();
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    expect(s.installs.map((i) => i.script)).toEqual(["#!/bin/sh\necho the installer\n"]);
    expect(s.installs[0]!.env).toMatchObject({
      BAOBOO_VERSION: "9.0.0",
      BAOBOO_DL_BASE: "https://dl.test/x",
      BAOBOO_RESTARTS_AFTER: "1",
      HOME: s.home,
    });
    expect(s.restarts).toHaveLength(1);
    const fetch = vi.fn<NonNullable<AutoUpdateDeps["fetch"]>>();
    const observeInstalled = vi.fn<NonNullable<AutoUpdateDeps["observeInstalled"]>>(
      async () => NO_REPLY,
    );
    expect(await autoUpdateOnce({ ...s.deps, fetch, observeInstalled })).toBe("restart_requested");
    expect(fetch).not.toHaveBeenCalled();
    expect(observeInstalled).toHaveBeenCalledTimes(1);
    expect(s.installs).toHaveLength(1);
    expect(s.restarts).toHaveLength(1);
  });
  it("an installer that fails keeps the copy that runs: no restart, said in the log; a broken download is tried again at once, not tomorrow", async () => {
    const s = setup({ exit: 1 });
    expect(await autoUpdateOnce(s.deps, true)).toBe("kept_old");
    expect(s.restarts).toEqual([]);
    expect(s.logs.join("\n")).toContain("The update didn't finish");
    expect(await autoUpdateOnce(s.deps, true)).toBe("kept_old");
    expect(s.installs).toHaveLength(2);
  });
  it("a new copy that would not start (exit 4) is a bad version: not tried again for a day, unless the server says too old", async () => {
    const s = setup({ exit: BAD_VERSION_EXIT });
    expect(await autoUpdateOnce(s.deps, true)).toBe("kept_old");
    expect(await autoUpdateOnce(s.deps, true)).toBe("not_due");
    expect(s.installs).toHaveLength(1);
    expect(await autoUpdateOnce(s.deps, true, { tooOld: true })).toBe("kept_old");
    expect(s.installs).toHaveLength(2);
  });
  it("too old overrides the mark of a rolled-back version, but never the owner's `auto off`", async () => {
    const s = setup();
    fs.writeFileSync(
      path.join(s.home, "auto-update.json"),
      JSON.stringify({ failed: { version: "9.0.0", at: Date.now() } }),
    );
    expect(await autoUpdateOnce(s.deps, true)).toBe("not_due");
    expect(await autoUpdateOnce(s.deps, true, { tooOld: true })).toBe("restart_requested");
    setAutoUpdate(s.home, false);
    expect(await autoUpdateOnce(s.deps, true, { tooOld: true })).toBe("disabled");
    expect(s.installs).toHaveLength(1);
  });
  it("a failed installer settles a half-done swap before anything else", async () => {
    const s = setup({ exit: 1 });
    let settled = 0;
    s.deps.settleSwap = () => void settled++;
    await autoUpdateOnce(s.deps, true);
    expect(settled).toBe(1);
  });
  it("the server's too-old nudge goes past a one-day mark and repeats with growing waits until it works", async () => {
    const s = setup({ exit: 1 });
    fs.writeFileSync(
      path.join(s.home, "auto-update.json"),
      JSON.stringify({ failed: { version: "9.0.0", at: Date.now() } }),
    );
    const stop = startAutoUpdater(s.deps, {
      firstMs: 60_000,
      dayMs: 60_000,
      retryWaitsMs: [20, 40],
    });
    stop.nudge(() => true);
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(s.installs.length).toBeGreaterThanOrEqual(3);
  });
  it("the timer retries a broken update within minutes, with growing waits, and stops when it works", async () => {
    const s = setup({ exit: 1 });
    const stop = startAutoUpdater(s.deps, { firstMs: 5, dayMs: 60_000, retryWaitsMs: [20, 40] });
    await new Promise((r) => setTimeout(r, 400));
    stop();
    expect(s.installs.length).toBeGreaterThanOrEqual(4);
  });
  it("never during an in-flight delivery; asked again later", async () => {
    let busy = true;
    const s = setup({ busy: () => busy });
    expect(await autoUpdateOnce(s.deps, true)).toBe("busy");
    expect(s.installs).toEqual([]);
    busy = false;
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
  });
  it("off by setting or environment, and without a remembered download address", async () => {
    const s = setup();
    setAutoUpdate(s.home, false);
    expect(autoUpdateEnabled(s.home)).toBe(false);
    expect(await autoUpdateOnce(s.deps, true)).toBe("disabled");
    setAutoUpdate(s.home, true);
    expect(autoUpdateEnabled(s.home)).toBe(true);
    expect(await autoUpdateOnce({ ...s.deps, env: { BAOBOO_NO_UPDATE_CHECK: "1" } }, true)).toBe(
      "disabled",
    );
    expect(await autoUpdateOnce(setup({ base: false }).deps, true)).toBe("no_base");
  });
  it("the timer checks once, later, and stops", async () => {
    const s = setup();
    const stop = startAutoUpdater(s.deps, { firstMs: 5, dayMs: 60_000 });
    await new Promise((r) => setTimeout(r, 200));
    stop();
    expect(s.installs).toHaveLength(1);
  });
});

describe("auto-update: the owner's `auto off` during a check", () => {
  it("turned off while the installer is being downloaded: the installer does not run", async () => {
    const s = setup();
    const inner = s.deps.fetch!;
    s.deps.fetch = (async (url: string, init?: RequestInit) => {
      const r = await inner(url, init);
      if (String(url).endsWith("install.sh")) expect(setAutoUpdate(s.home, false)).toBe(true);
      return r;
    }) as typeof fetch;
    expect(await autoUpdateOnce(s.deps, true)).toBe("disabled");
    expect(s.installs).toHaveLength(0);
    expect(s.restarts).toHaveLength(0);
  });
  it("turned off while the installer runs: the answer written afterwards does not bring auto back on", async () => {
    const s = setup();
    s.deps.runInstaller = async (script, env) => (
      s.installs.push({ script, env }),
      setAutoUpdate(s.home, false),
      0
    );
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    expect(autoUpdateEnabled(s.home)).toBe(false);
    expect(
      JSON.parse(fs.readFileSync(path.join(s.home, "auto-update.json"), "utf8")),
    ).toMatchObject({
      auto: false,
    });
  });
  it("still on: the update runs (the re-check does not hold back a normal update), and `on` after `off` works", async () => {
    const s = setup();
    setAutoUpdate(s.home, false);
    setAutoUpdate(s.home, true);
    expect(await autoUpdateOnce(s.deps, true)).toBe("restart_requested");
    expect(s.installs).toHaveLength(1);
  });
});

describe("auto-update: the installer never runs for ever", () => {
  it("a script that does not end is stopped with everything it started, and the exit is not 0", async () => {
    const mark = path.join(os.tmpdir(), `au-long-${process.pid}-${Date.now()}`);
    const warn: string[] = [];
    const t0 = Date.now();
    const code = await runShell(
      `sleep 300 & echo $! > ${mark}; wait`,
      { PATH: "/usr/bin:/bin" },
      { warn: (m: string) => warn.push(m), info: () => undefined, error: () => undefined } as never,
      400,
    );
    expect(code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(warn.join("\n")).toContain("ran too long");
    const pid = Number(fs.readFileSync(mark, "utf8").trim());
    fs.rmSync(mark, { force: true });
    await new Promise((r) => setTimeout(r, 300));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive, "the sleep it started is still running").toBe(false);
  });
});
