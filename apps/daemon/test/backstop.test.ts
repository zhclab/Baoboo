// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import os from "node:os";
import { describe, expect, it } from "vitest";
import { groupAlive, killGroup, startProcess } from "../src/headless/proc.js";

const stall = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (groupAlive(pid)) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
  return true;
}

describe("the backstop does not call a stopped run 'not stopped'", () => {
  it("the group is gone when the loop wakes after the backstop was due: the run ends as stopped, not abandoned", async () => {
    const h = startProcess({
      command: "/bin/sh",
      env: { PATH: "/usr/bin:/bin" },
      cwd: os.tmpdir(),
      args: ["-c", "trap '' TERM; sleep 30"],
      timeoutMs: 60_000,
      killGraceMs: 50,
      backstopMs: 300,
      signals: {
        alive: groupAlive,
        kill: (pid, sig) => {
          if (sig !== "SIGKILL") return killGroup(pid, sig);
          setTimeout(() => {
            killGroup(pid, sig);
            setImmediate(() => stall(1500));
          }, 20);
        },
      },
    });
    await new Promise((r) => setTimeout(r, 300));
    h.cancel(50);
    const r = await h.result;
    expect(r.cancelled).toBe(true);
    expect(r.abandoned).toBeUndefined();
    expect(r.signal ?? r.exitCode).not.toBeNull();
  });

  it("a group the probe still calls alive (EPERM) but ps shows dead ends as stopped, not abandoned", async () => {
    const h = startProcess({
      command: "/bin/sh",
      env: { PATH: "/usr/bin:/bin" },
      cwd: os.tmpdir(),
      args: ["-c", "/usr/bin/perl -e 'use POSIX; setsid(); sleep 2' & trap '' TERM; sleep 30"],
      timeoutMs: 60_000,
      killGraceMs: 50,
      backstopMs: 300,
      waitForTree: true,
      signals: { alive: () => true, kill: killGroup },
    });
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    h.cancel(50);
    const r = await h.result;
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.cancelled).toBe(true);
    expect(r.abandoned).toBeUndefined();
    expect(await goneWithin(h.pid!, 2000)).toBe(true);
    await new Promise((res) => setTimeout(res, 2000));
  });

  it("a member the first SIGKILL missed is killed by the next one: stopped, not abandoned", async () => {
    let kills = 0;
    const h = startProcess({
      command: "/bin/sh",
      env: { PATH: "/usr/bin:/bin" },
      cwd: os.tmpdir(),
      args: ["-c", "trap '' TERM; sleep 30"],
      timeoutMs: 60_000,
      killGraceMs: 50,
      backstopMs: 2000,
      signals: {
        alive: groupAlive,
        kill: (pid, sig) => {
          if (sig === "SIGKILL" && kills++ === 0) return;
          killGroup(pid, sig);
        },
      },
    });
    await new Promise((r) => setTimeout(r, 200));
    h.cancel(50);
    const r = await h.result;
    expect(r.cancelled).toBe(true);
    expect(r.abandoned).toBeUndefined();
    expect(kills).toBeGreaterThanOrEqual(2);
    expect(await goneWithin(h.pid!, 2000)).toBe(true);
  });

  it("control: a group that really outlives the backstop is still abandoned (a member we may not signal)", async () => {
    const h = startProcess({
      command: "/bin/sh",
      env: { PATH: "/usr/bin:/bin" },
      cwd: os.tmpdir(),
      args: ["-c", "sleep 3"],
      timeoutMs: 60_000,
      killGraceMs: 50,
      backstopMs: 300,
      signals: { alive: groupAlive, kill: () => undefined },
    });
    await new Promise((r) => setTimeout(r, 200));
    h.cancel(50);
    const r = await h.result;
    expect(r.abandoned).toBe(true);
    expect(r.abandonedMembers?.join("\n")).toMatch(/\bsleep\b/);
    killGroup(h.pid!, "SIGKILL");
    while (groupAlive(h.pid!)) await new Promise((res) => setTimeout(res, 20));
  });
});
