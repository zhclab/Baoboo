// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { acquireLock, readLock, UNKNOWN_HOLDER } from "../src/core/lock.js";
import { RunnerServer, serverSocketPath } from "../src/core/runner-sock.js";
import { shortHome } from "./helpers.js";
import { CLIENT_VERSION } from "../src/core/agent-context.js";
import {
  buildPlist,
  oldCopyGone,
  plistPath,
  serviceCommand,
  type ServiceDeps,
} from "../src/commands/service.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "service-home-"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const tmp = (): string => fs.mkdtempSync(path.join(base, `t${++n}-`));

function measuredLaunchd(o: { goneAfter: number; neverGone?: boolean; bootstrapFails?: boolean }) {
  const calls: string[][] = [];
  let loaded = true;
  let leaving = -1;
  const launchctl: ServiceDeps["launchctl"] = async (a) => {
    calls.push(a);
    switch (a[0]) {
      case "bootout":
        if (loaded) leaving = o.goneAfter;
        return { code: 0, out: "" };
      case "print":
        if (leaving >= 0 && !o.neverGone && leaving-- === 0) loaded = false;
        return loaded
          ? { code: 0, out: "state = running" }
          : { code: 113, out: "Could not find service" };
      case "bootstrap":
        if (loaded || o.bootstrapFails)
          return { code: 37, out: "Bootstrap failed: 37: Operation already in progress" };
        loaded = true;
        leaving = -1;
        return { code: 0, out: "" };
      default:
        return { code: 0, out: "" };
    }
  };
  return { calls, launchctl, isLoaded: () => loaded };
}

async function install(l: ReturnType<typeof measuredLaunchd>) {
  const userHome = tmp();
  const home = tmp();
  const script = path.join(tmp(), "baoboo.mjs");
  fs.writeFileSync(script, "");
  fs.mkdirSync(path.dirname(plistPath(userHome)), { recursive: true });
  fs.writeFileSync(
    plistPath(userHome),
    buildPlist({ node: process.execPath, script: "/old/baoboo.mjs", home, path: "/usr/bin" }),
  );
  const out: string[] = [];
  const code = await serviceCommand({
    sub: "install",
    home,
    argv1: script,
    env: { PATH: "/usr/bin" },
    out: (x) => out.push(x),
    deps: {
      platform: "darwin",
      userHome,
      uid: 501,
      launchctl: l.launchctl,
      sleep: async () => undefined,
    },
  });
  return { code, out: out.join("\n"), plist: plistPath(userHome) };
}

describe("macOS: service install over a running service", () => {
  it("waits until launchd has really let go of the old job, then loads the new one: a service runs afterwards", async () => {
    const l = measuredLaunchd({ goneAfter: 5 });
    const r = await install(l);
    expect(r.code).toBe(0);
    expect(l.isLoaded()).toBe(true);
    const order = l.calls.map((c) => c[0]);
    expect(order.indexOf("bootout")).toBeLessThan(order.lastIndexOf("bootstrap"));
    expect(l.calls.filter((c) => c[0] === "bootstrap")).toHaveLength(1);
    expect(r.out).toMatch(/^Installed\./m);
  });

  it("a job that does not go away: no bootstrap into it; says plainly that the old copy keeps running and what to do", async () => {
    const l = measuredLaunchd({ goneAfter: 0, neverGone: true });
    const r = await install(l);
    expect(r.code).toBe(1);
    expect(l.calls.some((c) => c[0] === "bootstrap")).toBe(false);
    expect(r.out).toMatch(/did not stop/);
    expect(r.out).toMatch(/baoboo service install/);
  });

  it("a bootstrap that keeps failing is retried, then said plainly: kept for the next login, and the exact command", async () => {
    const l = measuredLaunchd({ goneAfter: 1, bootstrapFails: true });
    const r = await install(l);
    expect(r.code).toBe(1);
    expect(l.calls.filter((c) => c[0] === "bootstrap").length).toBeGreaterThan(1);
    expect(r.out).toMatch(
      /It is kept, so Baoboo starts again the next time you log in on the Mac's own screen/,
    );
    expect(r.out).toMatch(/To start it now, run:\n {2}baoboo service install/);
    expect(fs.existsSync(r.plist)).toBe(true);
  });
});

describe("macOS reinstall: the old copy has gone even when its successor took the lock in the same instant", () => {
  it("held by the old copy: not gone; old process ended and the lock held at once by a new one: gone; no holder: gone", async () => {
    const dir = tmp();
    const lockFile = path.join(dir, "runner.lock");
    const release = acquireLock(lockFile, "supervisor")!;
    try {
      const held = readLock(lockFile)!;
      expect(oldCopyGone(held, lockFile)).toBe(false);
      const child = spawnSync(
        process.execPath,
        ["-e", "process.stdout.write(String(process.pid))"],
        {
          encoding: "utf8",
        },
      );
      const ended = { ...held, pid: Number(child.stdout) };
      expect(oldCopyGone(ended, lockFile)).toBe(true);
      expect(oldCopyGone({ ...held, since: "2000-01-01T00:00:00.000Z" }, lockFile)).toBe(true);
    } finally {
      release();
    }
    expect(oldCopyGone({ pid: process.pid, role: "supervisor", since: "x" }, lockFile)).toBe(true);
  });
});

describe("macOS reinstall over a busy service whose successor takes the lock at once", () => {
  it("asks the running copy to restart, sees it gone when the lock changes hands without a gap, then loads the new job", async () => {
    const userHome = tmp();
    const home = shortHome();
    expect(serverSocketPath(home, "darwin", [])).toBe(path.join(home, "runner.sock"));
    const script = path.join(tmp(), "baoboo.mjs");
    fs.writeFileSync(script, "");
    fs.mkdirSync(path.dirname(plistPath(userHome)), { recursive: true });
    fs.writeFileSync(
      plistPath(userHome),
      buildPlist({ node: process.execPath, script: "/old/baoboo.mjs", home, path: "/usr/bin" }),
    );
    const lockFile = path.join(home, "runner.lock");
    let release = acquireLock(lockFile, "supervisor")!;
    const asked: string[] = [];
    const srv = new RunnerServer(home, CLIENT_VERSION, {
      request: (cmd) => {
        asked.push(cmd);
        if (cmd === "status") return { service: true };
        if (cmd === "restart") return { restarting: true };
        throw new Error(`unexpected ${cmd}`);
      },
    });
    await srv.start();
    let handedOver = false;
    const l = measuredLaunchd({ goneAfter: 2 });
    try {
      const out: string[] = [];
      const code = await serviceCommand({
        sub: "install",
        home,
        argv1: script,
        env: { PATH: "/usr/bin" },
        out: (x) => out.push(x),
        deps: {
          platform: "darwin",
          userHome,
          uid: 501,
          launchctl: l.launchctl,
          drainWaitMs: 3000,
          sleep: async () => {
            if (handedOver || !asked.includes("restart")) return;
            handedOver = true;
            const before = readLock(lockFile)!;
            release();
            while (new Date().toISOString() === before.since) {
            }
            release = acquireLock(lockFile, "supervisor")!;
          },
        },
      });
      expect(asked).toEqual(["status", "restart"]);
      expect(handedOver).toBe(true);
      expect(readLock(lockFile)).toBeDefined();
      expect(code, out.join("\n")).toBe(0);
      expect(l.isLoaded()).toBe(true);
      expect(l.calls.map((c) => c[0])).toContain("bootstrap");
    } finally {
      await srv.close();
      release();
    }
  }, 20_000);

  it("a holder that cannot be told (pid 0) is never taken for gone while the lock is held; free: gone", () => {
    const lockFile = path.join(tmp(), "runner.lock");
    const release = acquireLock(lockFile, "supervisor")!;
    try {
      expect(oldCopyGone(UNKNOWN_HOLDER, lockFile)).toBe(false);
    } finally {
      release();
    }
    expect(oldCopyGone(UNKNOWN_HOLDER, lockFile)).toBe(true);
  });
});
