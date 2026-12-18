// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { claudeSandboxSettings } from "../src/headless/sandbox.js";
import { askSettings } from "../src/tasks/ask-claude.js";
import { sandboxSettings } from "../src/tasks/sandbox-claude.js";
import { teamSettings } from "../src/team/claude-run.js";

const hooksOff = (s: unknown): unknown =>
  (typeof s === "string"
    ? (JSON.parse(s) as Record<string, unknown>)
    : (s as Record<string, unknown>)
  ).disableAllHooks;

describe("no owner hook runs in a run made for someone else", () => {
  it("Ask", () => expect(hooksOff(askSettings())).toBe(true));
  it("the sandbox fork", () =>
    expect(hooksOff(sandboxSettings(["/Users"], "/private/tmp/copy", "/private/tmp/run"))).toBe(
      true,
    ));
  it("the team fork", () =>
    expect(
      hooksOff(teamSettings({ project: "/w/ai", denies: [], extraReads: [], readDenyRules: [] })),
    ).toBe(true));
  it("the confined headless run, in both of its shapes", () => {
    for (const execPolicy of ["confirm", "allow", "readonly"] as const) {
      expect(
        hooksOff(claudeSandboxSettings({ execPolicy, denyPaths: [], workdir: "/w" })),
        execPolicy,
      ).toBe(true);
      expect(
        hooksOff(
          claudeSandboxSettings({ execPolicy, denyPaths: [], workdir: "/w", mainShape: true }),
        ),
        `${execPolicy} main shape`,
      ).toBe(true);
    }
  });
});
