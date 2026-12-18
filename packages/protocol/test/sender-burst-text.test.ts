// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { AI_STATUS_DETAIL_MAX } from "../src/status/index.js";
import {
  SENDER_BURST_HOUR_STATUS_TEXT,
  SENDER_BURST_STATUS_TEXT,
} from "../src/session/sender-burst.js";

describe("flood-guard status lines", () => {
  it.each([
    ["minute", SENDER_BURST_STATUS_TEXT],
    ["hour", SENDER_BURST_HOUR_STATUS_TEXT],
  ])("the %s line fits the status detail limit", (_k, text) => {
    expect(text.length).toBeLessThanOrEqual(AI_STATUS_DETAIL_MAX);
  });
  it("only the minute line asks to wait a minute", () => {
    expect(SENDER_BURST_STATUS_TEXT).toMatch(/minute/);
    expect(SENDER_BURST_HOUR_STATUS_TEXT).not.toMatch(/minute/);
  });
  it.each([
    ["minute", SENDER_BURST_STATUS_TEXT],
    ["hour", SENDER_BURST_HOUR_STATUS_TEXT],
  ])("the %s line says the AI did not get it, not that it was not delivered", (_k, text) => {
    expect(text).toMatch(/This message is in the chat\. The AI didn't get this question\./);
    expect(text).not.toMatch(/not delivered/i);
  });
});
