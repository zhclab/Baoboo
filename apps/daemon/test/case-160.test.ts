// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeMapper } from "../src/status/mappers/hosts.js";
import { streamOutcome, type StreamEvent } from "../src/session-bind/turns.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";

const SID = "00000000-0000-4000-8000-000000000081";
const RESET_ISO = "2030-01-01T00:50:00.000Z";
const WINDOW = Date.parse(RESET_ISO) / 1000;
const init = { type: "system", subtype: "init", session_id: SID, claude_code_version: "2.1.325" };
const limitRecord = {
  type: "assistant",
  parent_tool_use_id: null,
  error: "rate_limit",
  is_api_error_message: true,
  api_error_status: 429,
  api_error: "usage_limit_reached",
  api_error_params: { rate_limit_info: { status: "rejected", resetsAt: WINDOW } },
  message: {
    content: [{ type: "text", text: "You've hit your 5-hour limit · resets 12:50am (UTC)" }],
  },
};
const toolResult = (parent: string | null) => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
});
const result = (status: number, text: string) => ({
  type: "result",
  is_error: true,
  terminal_reason: "api_error",
  api_error_status: status,
  result: text,
});
function both(evs: object[]) {
  const fork = streamOutcome(evs as StreamEvent[], SID, BUILTIN_HOST_RULES);
  const m = claudeMapper();
  for (const e of evs) m.line(JSON.stringify(e));
  return { fork, headless: m.terminal() };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2029-12-31T22:56:52.000Z"));
});
afterEach(() => vi.useRealTimers());

describe("F: a main-thread tool result after the limit record means the run went on", () => {
  it("limit, tool result, true 429: rate_limited on both lanes", () => {
    const r = both([
      init,
      limitRecord,
      toolResult(null),
      result(429, "API Error: 429 Too Many Requests"),
    ]);
    expect(r.fork).toEqual({ kind: "failed", reason: "rate_limited" });
    expect(r.headless?.reason).toBe("rate_limited");
  });
  it("a subagent's tool result does not drop the main thread's limit record", () => {
    const r = both([init, limitRecord, toolResult("toolu_sub1"), result(429, "API Error: 429")]);
    expect(r.fork).toMatchObject({ reason: "usage_exhausted", resetsAt: RESET_ISO });
    expect(r.headless).toMatchObject({ reason: "usage_exhausted", resetsAt: RESET_ISO });
  });
});

describe("the error record's own window", () => {
  it("with no window event at all, the error record's own rejected window gives the time", () => {
    const r = both([init, limitRecord, result(429, "You've hit your session limit")]);
    expect(r.fork).toMatchObject({ reason: "usage_exhausted", resetsAt: RESET_ISO });
    expect(r.headless).toMatchObject({ reason: "usage_exhausted", resetsAt: RESET_ISO });
  });
  it("a later non-rejected window drops that time (the newest window decides); the reason stays the limit", () => {
    const warn = {
      type: "rate_limit_event",
      rate_limit_info: {
        status: "allowed_warning",
        resetsAt: WINDOW + 7200,
        rateLimitType: "seven_day",
      },
    };
    const r = both([init, limitRecord, warn, result(429, "You've hit your session limit")]);
    expect(r.fork).toEqual({ kind: "failed", reason: "usage_exhausted" });
    expect(r.headless?.reason).toBe("usage_exhausted");
    expect(r.headless?.resetsAt).toBeUndefined();
  });
});
