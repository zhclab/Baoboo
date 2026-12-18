// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ownerRunMsOf } from "../src/tasks/owner-limits.js";
import { buildClaudeArgs, type ClaudeSpec } from "../src/headless/claude-cli.js";

const spec: ClaudeSpec = {
  extraArgs: [],
  sessionId: "11111111-1111-4111-8111-111111111111",
  resume: false,
  mcpConfigPath: "/RUN/mcp.json",
  execPolicy: "allow",
  builtinSandbox: false,
  confined: false,
  denyPaths: [],
  addDirs: [],
  workdir: "/w",
} as ClaudeSpec;

describe("run limits", () => {
  it("nothing set means no limit of its own (never a new default)", () => {
    expect(ownerRunMsOf(undefined)).toBeUndefined();
    expect(ownerRunMsOf({})).toBeUndefined();
    expect(ownerRunMsOf({ concurrent: 2 })).toBeUndefined();
    expect(ownerRunMsOf({ run_minutes: null })).toBeUndefined();
  });
  it("a set value is read in minutes; an older server's 61-120 reads as the maximum; junk narrows, never widens", () => {
    expect(ownerRunMsOf({ run_minutes: 7 })).toBe(7 * 60_000);
    expect(ownerRunMsOf({ run_minutes: 90 })).toBe(60 * 60_000);
    expect(ownerRunMsOf({ run_minutes: "x" })).toBe(60_000);
  });
  it("--max-turns only when asked for", () => {
    expect(buildClaudeArgs(spec)).not.toContain("--max-turns");
    const a = buildClaudeArgs({ ...spec, maxTurns: 300 });
    expect(a[a.indexOf("--max-turns") + 1]).toBe("300");
  });
});
