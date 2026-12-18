// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  DELIVERY_DONE_REASON_CAPABILITY,
  DELIVERY_REASONS,
  DONE_DELIVERY_REASONS,
  SessionDoneWakeRequestSchema,
  deliveryStateFromLegacy,
} from "../src/index.js";

describe("done reasons", () => {
  it("each reason with no_reply arrives as its own end", () => {
    expect(
      deliveryStateFromLegacy({ type: "done", outcome: "no_reply", reason: "shared_turn" }),
    ).toEqual({
      state: "finished_no_reply",
      reason: "shared_turn",
    });
    expect(
      deliveryStateFromLegacy({ type: "done", outcome: "no_reply", reason: "codrive_off" }),
    ).toEqual({
      state: "canceled",
      reason: "codrive_off",
    });
    expect(
      deliveryStateFromLegacy({ type: "done", outcome: "no_reply", reason: "outcome_unknown" }),
    ).toEqual({ state: "outcome_unknown", reason: null });
  });

  it("the reasons are delivery reasons of the states they map to", () => {
    expect(DELIVERY_REASONS.finished_no_reply).toContain("shared_turn");
    expect(DELIVERY_REASONS.canceled).toContain("codrive_off");
  });

  it("without a reason, or with another outcome, the old mapping stands", () => {
    expect(deliveryStateFromLegacy({ type: "done", outcome: "no_reply" })).toEqual({
      state: "finished_no_reply",
      reason: null,
    });
    for (const reason of DONE_DELIVERY_REASONS) {
      expect(deliveryStateFromLegacy({ type: "done", outcome: "replied", reason })).toEqual({
        state: "replied",
        reason: null,
      });
      expect(deliveryStateFromLegacy({ type: "done", outcome: "error", reason })).toEqual({
        state: "failed",
        reason: null,
      });
    }
    expect(
      deliveryStateFromLegacy({
        type: "done",
        outcome: "no_reply",
        reason: "constructor" as never,
      }),
    ).toEqual({ state: "finished_no_reply", reason: null });
  });

  it("a status post naming codrive_off is a withdrawal, before and after the start", () => {
    for (const started of [false, true])
      expect(
        deliveryStateFromLegacy({ type: "status", phase: "error", reason: "codrive_off", started }),
      ).toEqual({ state: "canceled", reason: "codrive_off" });
  });

  it("the done request takes exactly these reasons; an older body still parses", () => {
    for (const r of DONE_DELIVERY_REASONS)
      expect(
        SessionDoneWakeRequestSchema.safeParse({ v: 1, outcome: "no_reply", delivery_reason: r })
          .success,
      ).toBe(true);
    expect(
      SessionDoneWakeRequestSchema.safeParse({
        v: 1,
        outcome: "no_reply",
        delivery_reason: "failed",
      }).success,
    ).toBe(false);
    expect(SessionDoneWakeRequestSchema.safeParse({ v: 1, outcome: "no_reply" }).success).toBe(
      true,
    );
    expect(DELIVERY_DONE_REASON_CAPABILITY).toBe("delivery.done_reason.v1");
  });

  it("the prompt bound: waiting shows waiting_for_owner_allow; its end is failed/owner_did_not_answer (sender-visible)", () => {
    expect(
      deliveryStateFromLegacy({
        type: "status",
        phase: "error",
        reason: "owner_did_not_answer",
        started: true,
      }),
    ).toEqual({ state: "failed", reason: "owner_did_not_answer" });
    expect(
      deliveryStateFromLegacy({
        type: "status",
        phase: "waiting_approval",
        reason: "waiting_for_owner_allow",
        started: false,
      }),
    ).toEqual({ state: "on_computer", reason: "held_for_owner" });
  });
});
