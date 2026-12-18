// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AI_STATUS_DETAIL_MAX,
  AI_STATUS_REASON_INFO,
  HOST_SESSION_OPEN_TEXT,
  hostSessionOpenEnd,
  hostSessionOpenEndedText,
} from "../src/index.js";

describe("host_session_open sentences", () => {
  it("every sentence fits the published detail, so it is never cut", () => {
    for (const s of Object.values(HOST_SESSION_OPEN_TEXT))
      expect(s.length).toBeLessThanOrEqual(AI_STATUS_DETAIL_MAX);
  });
  it("the waiting line is the reason's own text and is not an order to open Codex", () => {
    expect(AI_STATUS_REASON_INFO.host_session_open.text).toBe(HOST_SESSION_OPEN_TEXT.waiting);
    expect(HOST_SESSION_OPEN_TEXT.waiting).not.toMatch(/where Baoboo can't deliver/);
  });
  it("no ended sentence promises a retry", () => {
    expect(HOST_SESSION_OPEN_TEXT.expired).not.toMatch(/can (then )?try/i);
    expect(HOST_SESSION_OPEN_TEXT.error).not.toMatch(/can (then )?try/i);
  });
  it("the end is chosen from the outcome", () => {
    expect(
      hostSessionOpenEnd({ outcome: "no_reply", delivery: "unsupported" }, "unreachable"),
    ).toBe("expired");
    expect(hostSessionOpenEnd({ outcome: "error", delivery: "unsupported" }, "unreachable")).toBe(
      "error",
    );
    expect(hostSessionOpenEnd({ outcome: "no_reply", delivery: "unsupported" }, "queued")).toBe(
      "error",
    );
    expect(hostSessionOpenEnd({ outcome: "no_reply", delivery: "held" }, "queued")).toBe("held");
    expect(hostSessionOpenEndedText("held")).toBe(HOST_SESSION_OPEN_TEXT.waiting);
    expect(hostSessionOpenEndedText("expired")).toBe(HOST_SESSION_OPEN_TEXT.expired);
  });
});
