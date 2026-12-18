// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { FAILURE_SENTENCES } from "../src/status/lifecycle.js";
import { ASK_MAX_TURNS, askArgs } from "../src/tasks/ask-claude.js";

const base = {
  sourceSessionId: "11111111-1111-4111-8111-111111111111",
  forkId: "22222222-2222-4222-8222-222222222222",
  mcpConfigPath: "/m",
  settingsPath: "/s",
};

describe("an Ask run's turn bound", () => {
  it("every way a fork starts carries --max-turns, set far above an ordinary answer", () => {
    for (const v of [
      { continueFork: false },
      { continueFork: true },
      { continueFork: false, preparedFork: true, cutAt: "a1" },
    ]) {
      const a = askArgs({ ...base, ...v });
      expect(a.filter((x) => x === "--max-turns")).toHaveLength(1);
      expect(a[a.indexOf("--max-turns") + 1]).toBe(String(ASK_MAX_TURNS));
    }
    expect(ASK_MAX_TURNS).toBeGreaterThanOrEqual(200);
  });

  it("the asker's line when it is met is plain and names no limit", () => {
    expect(FAILURE_SENTENCES.timeout).toBe("The AI ran out of time before it finished.");
  });
});
