// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AI_STATUS_DETAIL_MAX,
  ANSWER_REWRITE_STATUS_REASON,
  ANSWER_REWRITE_STATUS_TEXT,
  FRIENDS_FIRST_STATUS_REASON,
  FRIENDS_FIRST_STATUS_TEXT,
  SERVER_ONLY_STATUS_REASONS,
  SHARING_PAUSED_REASON,
  isServerOnlyStatusReason,
} from "../src/index.js";

describe("groupstatus1 status lines", () => {
  it("say what is true, fit the detail limit, and never promise 'next'", () => {
    const long = "N".repeat(40);
    for (const s of [FRIENDS_FIRST_STATUS_TEXT(long), ANSWER_REWRITE_STATUS_TEXT(long)]) {
      expect(s.length).toBeLessThanOrEqual(AI_STATUS_DETAIL_MAX);
      expect(s).not.toMatch(/next/i);
    }
    expect(FRIENDS_FIRST_STATUS_TEXT("Rex")).toBe(
      "Waiting behind other questions to Rex. Yours is in line.",
    );
    expect(ANSWER_REWRITE_STATUS_TEXT("Rex")).toBe(
      "Someone joined, so Rex is preparing a fresh answer.",
    );
    expect(FRIENDS_FIRST_STATUS_REASON).toBe("friends_first");
    expect(ANSWER_REWRITE_STATUS_REASON).toBe("answer_rewrite");
  });

  it("the server-only reasons list holds every reason the server writes, and none a computer may post", () => {
    expect(SERVER_ONLY_STATUS_REASONS).toEqual([
      FRIENDS_FIRST_STATUS_REASON,
      ANSWER_REWRITE_STATUS_REASON,
      SHARING_PAUSED_REASON,
      "owner_limit",
    ]);
    expect(isServerOnlyStatusReason("answer_rewrite")).toBe(true);
    expect(isServerOnlyStatusReason("rate_limited")).toBe(false);
    expect(isServerOnlyStatusReason(null)).toBe(false);
  });
});
