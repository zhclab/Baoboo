// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { checkHosts, type DoctorDeps } from "../src/commands/doctor.js";
import type { AgentConfig } from "../src/core/config.js";

const deps = (run: () => Promise<string>) =>
  ({
    env: {},
    which: (b: string) => (b === "claude" ? "/fake/claude" : undefined),
    run,
    readText: () => undefined,
    claudeLogin: async () => "ok",
  }) as unknown as DoctorDeps;

describe("the version line of the checkup", () => {
  it("says what the program printed when no version is in it", async () => {
    const c = (
      await checkHosts(
        deps(async () => "error: unknown option '--version' token=abc123"),
        [] as AgentConfig[],
      )
    ).find((x) => x.id === "claude");
    expect(c?.level).toBe("warn");
    expect(c?.detail).toMatch(/Baoboo could not read this version: error: unknown option/);
    expect(c?.detail).not.toContain("abc123");
  });
  it("says the error when the program cannot be run", async () => {
    const c = (
      await checkHosts(
        deps(async () => {
          throw new Error("spawn EACCES");
        }),
        [] as AgentConfig[],
      )
    ).find((x) => x.id === "claude");
    expect(c?.detail).toMatch(/could not read this version: spawn EACCES/);
  });
});
