// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { classifyHostFailure, classifyHostText } from "../src/status/host-failure.js";
import { claudeResult } from "../src/status/mappers/hosts.js";
import { resultStatus } from "../src/session-bind/turns.js";

describe("A: only a host limit line beats rate words or a 429; loose usage words do not (as on main)", () => {
  const RATE = [
    "Concurrency limit reached, try again in 5 seconds",
    "429 quota exceeded",
    "Server overloaded, connection limit reached",
  ];
  it.each(RATE)("text alone: %s is rate_limited", (t) => {
    expect(classifyHostText(t)).toBe("rate_limited");
    expect(classifyHostFailure({ host: "other", text: t })).toBe("rate_limited");
  });
  it.each(RATE)("with a 429 status: %s is rate_limited", (t) => {
    const ev = { type: "result", is_error: true, api_error_status: 429, result: t };
    expect(claudeResult(ev)).toMatchObject({ kind: "failed", reason: "rate_limited" });
    expect(resultStatus(ev as never).reason).toBe("rate_limited");
    expect(classifyHostFailure({ host: "claude-code", status: 429, text: t })).toBe("rate_limited");
  });
  it("a limit line still wins over 'try again in' and over a 429", () => {
    const t = "You've hit your 5-hour limit. Try again in 3 hours";
    expect(classifyHostText(t)).toBe("usage_exhausted");
    expect(classifyHostFailure({ host: "claude-code", status: 429, text: t })).toBe(
      "usage_exhausted",
    );
  });
});

describe("B: the binary's literal prefix without a full stop", () => {
  it.each([
    "Fable 5 requires usage credits",
    "Fable 5 requires usage credits · switch models to continue",
    "Opus 5.5 requires usage credits.",
  ])("%s is usage_exhausted", (t) => expect(classifyHostText(t)).toBe("usage_exhausted"));
  it("not at a line start, it is not the host's limit line", () =>
    expect(classifyHostText("the doc says Fable 5 requires usage credits")).not.toBe(
      "usage_exhausted",
    ));
});
