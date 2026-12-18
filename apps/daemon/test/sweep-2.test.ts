// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { realUninstallDeps } from "../src/commands/uninstall.js";
import { groupAlive, killGroup } from "../src/headless/proc.js";

afterEach(() => vi.restoreAllMocks());
const spyKill = () =>
  vi.spyOn(process, "kill").mockImplementation((() => true) as unknown as typeof process.kill);

describe("no group-wide signal from the program's own kill paths", () => {
  it("killGroup and groupAlive leave 0, 1, -1, NaN and fractions alone", () => {
    const k = spyKill();
    for (const pid of [0, 1, -1, -0, Number.NaN, 2.5, -4242])
      for (const sig of ["SIGTERM", "SIGKILL"] as const) killGroup(pid, sig);
    for (const pid of [0, 1, -1, Number.NaN]) expect(groupAlive(pid)).toBe(false);
    expect(k).not.toHaveBeenCalled();
  });

  it("killGroup still signals an ordinary process group", () => {
    const k = spyKill();
    killGroup(4242, "SIGTERM");
    expect(k).toHaveBeenCalledWith(-4242, "SIGTERM");
  });

  it("uninstall's stopPid refuses 0, 1 and negative ids from a lock file", () => {
    const k = spyKill();
    const d = realUninstallDeps("/nonexistent-home");
    for (const pid of [0, 1, -1, -4242, Number.NaN]) expect(d.stopPid(pid)).toBe(false);
    expect(k).not.toHaveBeenCalled();
    expect(d.stopPid(4242)).toBe(true);
    expect(k).toHaveBeenCalledWith(4242, "SIGTERM");
  });
});
