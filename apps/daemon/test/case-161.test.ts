// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { classifyHostFailure, classifyHostText } from "../src/status/host-failure.js";
import { claudeResult } from "../src/status/mappers/hosts.js";
import { classifyProbe } from "../src/core/realhost.js";

const LIMIT_TEXTS = [
  "You've hit your 5-hour limit · resets 5:10am (UTC)",
  "You've hit your 5-hour limit · resets 4:50pm (America/New_York)",
  "You've hit your weekly limit",
  "You’ve hit your weekly limit · resets Nov 20 at 3pm",
  "You've hit your limit · resets 3pm",
  "You've hit your Opus limit · resets 3pm",
  "You've hit your Opus 4 weekly limit · resets Mon 9am",
  "You've hit your Sonnet 5.5 5-hour limit",
  "You’ve hit your usage limit. Upgrade to Pro or try again at Nov 20th, 2026 8:32 PM.",
];

describe("usage-limit wording", () => {
  it.each(LIMIT_TEXTS)("classifyHostText: %s is usage_exhausted", (t) => {
    expect(classifyHostText(t)).toBe("usage_exhausted");
    expect(classifyHostFailure({ host: "claude-code", text: t })).toBe("usage_exhausted");
  });
  it("a Claude error result with that text is a usage failure, not host_error", () => {
    for (const t of LIMIT_TEXTS)
      expect(JSON.stringify(claudeResult({ is_error: true, result: t }))).toContain(
        "usage_exhausted",
      );
  });
  it("the measuring probe recognises a limit with a model name too", () => {
    for (const t of LIMIT_TEXTS)
      expect(classifyProbe({ status: 1, stdout: t, stderr: "" })).toMatch(
        /usage limit \(host said/,
      );
  });
  it("ordinary sentences are not taken as a limit", () => {
    for (const t of [
      "Well, you hit your limit of patience.",
      "If you hit your daily step goal, you win",
      "I hit your endpoint and it returned 200",
    ])
      expect(classifyHostText(t)).toBeUndefined();
  });
  it("unknown text stays unknown", () => {
    expect(classifyHostFailure({ host: "claude-code", text: "something odd happened" })).toBe(
      "host_error",
    );
  });
});
