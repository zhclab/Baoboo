// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  REFUSALS_THAT_REPEAT,
  REPEAT_LINES,
  repeatLineKey,
  repeatReasonOf,
  repeatSentence,
} from "../src/index.js";

describe("repeat lines", () => {
  it("every refusal that repeats has its own row; anything else is the generic row", () => {
    for (const r of REFUSALS_THAT_REPEAT) expect(repeatLineKey(r)).toBe(r);
    expect(repeatLineKey("something_new")).toBe("other");
  });

  it("no line offers a resend, and none uses the internal words", () => {
    for (const row of Object.values(REPEAT_LINES))
      for (const line of [row.asker, row.owner]) {
        expect(line).not.toMatch(/resend|you can send it again|\b(bind|roster|daemon|wake)\b/i);
        expect(line.length).toBeGreaterThan(20);
      }
  });

  it("fills the name", () => {
    expect(repeatSentence("own_use_only", `"Bolt"`)).toContain(`"Bolt" is for its owner only`);
  });

  it("reads a delivery entry or a notice", () => {
    expect(repeatReasonOf({ state: "not_delivered", repeat_reason: "own_use_only" })).toBe(
      "own_use_only",
    );
    expect(repeatReasonOf({ state: "expired", resendable: false })).toBe("unknown");
    expect(repeatReasonOf({ state: "canceled", resendable: false })).toBeNull();
    expect(repeatReasonOf({ state: "not_delivered", reason: "did_not_start" })).toBeNull();
  });
});
