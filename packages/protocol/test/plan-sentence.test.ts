// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_TRUTH_LINES, HOST_FAILURES } from "../src/index.js";

describe("plan limit wording", () => {
  const h = HOST_FAILURES.usage_exhausted;
  const lines = ["not_delivered", "failed"].map((s) => ASK_TRUTH_LINES[`${s}.usage_exhausted`]!);
  it("pins the merged sentence", () => {
    expect(h.full).toBe("The AI service account this AI uses hit a usage or billing limit.");
    for (const l of lines)
      expect(l.asker).toMatch(
        /the AI service account this AI uses hit a usage or billing limit\./i,
      );
  });
  it("never tells the owner there is nothing to fix", () => {
    for (const t of [h.ownerFix, ...lines.map((l) => l.fix)]) {
      expect(t, t).not.toMatch(/Nothing to fix/i);
      expect(t, t).toMatch(/usage and billing/);
    }
  });
  it("keeps sentences short", () => {
    for (const t of [h.full, h.ownerFix, ...lines.flatMap((l) => [l.owner, l.fix, l.asker])])
      for (const sentence of t.split(/(?<=[.!?])\s+/))
        expect(sentence.length, sentence).toBeLessThanOrEqual(160);
  });
  it("still heals and never blocks the host (nobody is stopped from asking)", () => {
    expect(h).toMatchObject({ heals: true, resend: "now", blocksHost: false });
  });
});
