// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  DELIVERY_REASONS,
  DELIVERY_STATES,
  isResendable,
  RESEND_PAUSED_LINE,
} from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { deliverySentence, noticeSentence } from "../src/mcp/delivery-text.js";

const OFFERS = /send (it|yours) again|\bresend\b|im_resend_message/i;
const Q = `"Bolt"`;

describe("a paused resend in the AI's tools", () => {
  it("every resendable state and reason: no offer, the paused line instead; other states are unchanged", () => {
    let n = 0;
    for (const state of DELIVERY_STATES)
      for (const reason of [
        null,
        ...((DELIVERY_REASONS as Record<string, readonly string[]>)[state] ?? []),
      ]) {
        const paused = deliverySentence({ state, reason, resend_paused: true }, Q);
        if (!isResendable(state, reason)) {
          expect(paused).toBe(deliverySentence({ state, reason }, Q));
          continue;
        }
        n += 1;
        expect([state, reason, OFFERS.test(paused)]).toEqual([state, reason, false]);
        expect(paused.endsWith(RESEND_PAUSED_LINE)).toBe(true);
      }
    expect(n).toBeGreaterThan(10);
  });

  it("a paused notice keeps its state's line, not 'would refuse it again'", () => {
    const s = noticeSentence(
      {
        state: "not_delivered",
        reason: "did_not_start",
        message_id: "m1",
        resendable: false,
        resend_paused: true,
      },
      Q,
    );
    expect(s).toContain("couldn't confirm a start");
    expect(s).not.toMatch(/refuse it again/);
    expect(s).not.toMatch(OFFERS);
    expect(s.endsWith(RESEND_PAUSED_LINE)).toBe(true);
  });
});
