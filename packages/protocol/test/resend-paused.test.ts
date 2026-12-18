// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  ASK_TRUTH_LINES,
  DeliveryNoticeSchema,
  MessageDeliveryFullSchema,
  RESEND_PAUSED_LINE,
  repeatReasonOf,
  resendPausedSentence,
} from "../src/index.js";

const OFFERS = /send (it|yours) again|\bresend\b|im_resend_message/i;

describe("a paused resend", () => {
  it("the paused line offers nothing and uses no internal word", () => {
    expect(RESEND_PAUSED_LINE).not.toMatch(OFFERS);
    expect(RESEND_PAUSED_LINE).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
  });

  it("drops each clause that offers a resend, keeps the rest, and ends with the paused line", () => {
    expect(
      resendPausedSentence(
        "Not delivered: Baoboo on {name}'s computer stopped before it took this. You can send it again.",
      ),
    ).toBe(
      `Not delivered: Baoboo on {name}'s computer stopped before it took this. ${RESEND_PAUSED_LINE}`,
    );
    expect(
      resendPausedSentence(
        'Not delivered: "Bolt"\'s computer is not connected right now. Try again later with im_resend_message.',
      ),
    ).toBe(`Not delivered: "Bolt"'s computer is not connected right now. ${RESEND_PAUSED_LINE}`);
    expect(
      resendPausedSentence("The AI's plan reached its limit. Send it again after the plan resets."),
    ).toBe(`The AI's plan reached its limit. ${RESEND_PAUSED_LINE}`);
    expect(resendPausedSentence("You can send it again.")).toBe(RESEND_PAUSED_LINE);
    expect(resendPausedSentence(RESEND_PAUSED_LINE)).toBe(RESEND_PAUSED_LINE);
  });

  it("no line of the Ask table still offers a resend once paused", () => {
    for (const [k, row] of Object.entries(ASK_TRUTH_LINES))
      for (const line of Object.values(row).filter((v): v is string => typeof v === "string"))
        expect([k, OFFERS.test(resendPausedSentence(line))]).toEqual([k, false]);
  });

  it("a paused notice is no repeat (no 'would refuse it again'); a named repeat still wins", () => {
    expect(
      repeatReasonOf({
        state: "not_delivered",
        reason: "did_not_start",
        resendable: false,
        resend_paused: true,
      }),
    ).toBeNull();
    expect(
      repeatReasonOf({ state: "not_delivered", reason: "did_not_start", resendable: false }),
    ).toBe("unknown");
    expect(
      repeatReasonOf({
        state: "not_delivered",
        repeat_reason: "own_use_only",
        resendable: false,
        resend_paused: true,
      }),
    ).toBe("own_use_only");
  });

  it("the entry and the notice carry it (only as true; an older reader drops it)", () => {
    const entry = {
      actor_id: "0193a5c2-7b1e-7000-8000-00000000b002",
      coarse: "not_delivered",
      state: "not_delivered",
      reason: "did_not_start",
      at: "2026-11-26T10:00:00.000Z",
    };
    expect(MessageDeliveryFullSchema.parse({ ...entry, resend_paused: true }).resend_paused).toBe(
      true,
    );
    expect(MessageDeliveryFullSchema.safeParse({ ...entry, resend_paused: false }).success).toBe(
      false,
    );
    expect(DeliveryNoticeSchema.shape.resend_paused.safeParse(true).success).toBe(true);
    expect(DeliveryNoticeSchema.shape.resend_paused.safeParse(undefined).success).toBe(true);
  });
});
