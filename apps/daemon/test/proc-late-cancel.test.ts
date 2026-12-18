// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startProcess } from "../src/headless/proc.js";

afterEach(() => vi.restoreAllMocks());
const timers = (): number => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

describe("a cancel after the run ended", () => {
  it("sends no signal to the finished run's group and leaves no timer", async () => {
    const h = startProcess({
      command: process.execPath,
      args: ["-e", ""],
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      cwd: os.tmpdir(),
      timeoutMs: 30_000,
      killGraceMs: 200,
    });
    await h.result;
    const pid = h.pid!;
    expect(pid).toBeGreaterThan(0);
    const before = timers();
    const calls: Array<[number, string | number | undefined]> = [];
    const real = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((p: number, s?: string | number) => {
      calls.push([p, s]);
      return real(p, s);
    });
    h.cancel(100);
    expect(timers()).toBeLessThanOrEqual(before);
    await new Promise((r) => setTimeout(r, 500));
    expect(calls.filter(([p]) => Math.abs(p) === pid)).toEqual([]);
    expect(timers()).toBeLessThanOrEqual(before);
  });
});
