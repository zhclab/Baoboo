// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  PAIR_REFUSAL_REASONS,
  PAIR_REQUEST_STATUSES,
  PairPollResponseSchema,
} from "../src/index.js";

describe("the pairing poll's refused status", () => {
  it("refused is a status, with a reason code", () => {
    expect(PAIR_REQUEST_STATUSES).toContain("refused");
    expect(PAIR_REFUSAL_REASONS).toContain("no_free_slot");
    expect(
      PairPollResponseSchema.parse({ v: 1, status: "refused", reason: "no_free_slot" }),
    ).toEqual({ v: 1, status: "refused", reason: "no_free_slot" });
  });

  it("a reason this build does not know reads as unknown; a missing reason stays missing", () => {
    expect(
      PairPollResponseSchema.parse({ v: 1, status: "refused", reason: "a_new_reason" }).reason,
    ).toBe("unknown");
    expect(PairPollResponseSchema.parse({ v: 1, status: "refused" }).reason).toBeUndefined();
  });

  it("an older answer (no reason field) parses as before", () => {
    expect(PairPollResponseSchema.parse({ v: 1, status: "pending" })).toEqual({
      v: 1,
      status: "pending",
    });
  });
});

describe("the owner's decline can say why", () => {
  it("the decline takes the no-free-slot reason, and nothing else; an empty body still declines", async () => {
    const { PairDenyRequestSchema } = await import("../src/index.js");
    expect(PairDenyRequestSchema.safeParse({ v: 1 }).success).toBe(true);
    expect(PairDenyRequestSchema.safeParse({ v: 1, reason: "no_free_slot" }).success).toBe(true);
    expect(PairDenyRequestSchema.safeParse({ v: 1, reason: "something" }).success).toBe(false);
  });
});
