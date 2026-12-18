// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { askEnv, askSettings } from "../src/tasks/ask-claude.js";
import { sandboxEnv, sandboxSettings } from "../src/tasks/sandbox-claude.js";
import { confinedClaudeSettings } from "../src/headless/claude-cli.js";
import { confinedEnv } from "../src/headless/codex-cli.js";
import { teamSettings } from "../src/team/claude-run.js";
import { adapterEnv } from "../src/adapters/policy.js";
import { getAdapter } from "../src/adapters/registry.js";
import { withoutAutoMemory } from "../src/core/friend-memory.js";

const OWNER_ENV = { PATH: "/usr/bin:/bin", HOME: "/Users/x", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" };

describe("friend runs: auto memory off", () => {
  it("Ask: env and settings, an owner value of 0 does not survive", () => {
    expect(askEnv(OWNER_ENV).CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(JSON.parse(askSettings([]))).toMatchObject({ autoMemoryEnabled: false });
  });
  it("Sandbox task: env and settings", () => {
    expect(sandboxEnv(OWNER_ENV, "/tmp/copy", undefined).CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(
      JSON.parse(sandboxSettings(["/Users"], "/private/tmp/copy", "/private/tmp/run")),
    ).toMatchObject({
      autoMemoryEnabled: false,
    });
  });
  it("headless confined settings carry the setting; confinedEnv itself is untouched", () => {
    const s = confinedClaudeSettings({
      addDirs: [],
      execPolicy: "readonly",
      mainShape: false,
    } as never);
    expect(s).toMatchObject({ autoMemoryEnabled: false, disableAllHooks: true });
    expect(confinedEnv(OWNER_ENV, "claude").CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
  });
  it("the helper overrides an owner value", () => {
    expect(
      withoutAutoMemory({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" }).CLAUDE_CODE_DISABLE_AUTO_MEMORY,
    ).toBe("1");
  });
  it.each(["claude-glm", "claude-kimi", "claude-deepseek"])(
    "review A: a confined %s run has auto memory off even when the owner's env says 0; the owner's own run keeps the owner's value",
    (name) => {
      const spec = getAdapter(name, { adapters: {} })!.spec;
      expect(adapterEnv(spec, OWNER_ENV, true, {}).CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
      expect(adapterEnv(spec, OWNER_ENV, false, {}).CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("0");
    },
  );
  it("review A: another program's confined run is not touched", () => {
    const spec = getAdapter("qwen", { adapters: {} })!.spec;
    expect(adapterEnv(spec, OWNER_ENV, true, {}).CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
  });
  it("the team's Claude settings carry the memory setting", () => {
    expect(
      JSON.parse(teamSettings({ project: "/w/p", denies: [], extraReads: [], readDenyRules: [] })),
    ).toMatchObject({ autoMemoryEnabled: false });
  });
});
