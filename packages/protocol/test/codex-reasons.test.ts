// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  CODEX_CODRIVE_REASONS,
  DELIVERY_REASONS,
  DeliveryReasonSchema,
  SENDER_MASKED_REASONS,
  senderVisibleReason,
} from "../src/index.js";

describe("Codex co-drive reasons", () => {
  const all = Object.entries(CODEX_CODRIVE_REASONS).flatMap(([state, rs]) =>
    rs.map((r) => [state, r] as const),
  );

  it("names exactly the five reasons of design §5", () => {
    expect(all.map(([s, r]) => `${s}/${r}`).sort()).toEqual([
      "canceled/codrive_off",
      "failed/owner_did_not_answer",
      "failed/turn_interrupted",
      "finished_no_reply/shared_turn",
      "not_delivered/host_version_unverified",
    ]);
  });

  it.each(all)(
    "%s/%s is a known reason of its state, valid on the wire and shown to the sender as is",
    (state, r) => {
      const known = (DELIVERY_REASONS as Record<string, readonly string[]>)[state];
      expect(known).toContain(r);
      expect(DeliveryReasonSchema.parse(r)).toBe(r);
      expect(Object.hasOwn(SENDER_MASKED_REASONS, r)).toBe(false);
      expect(senderVisibleReason(r)).toBe(r);
    },
  );

  it("keeps the reasons the Codex lanes reuse", () => {
    for (const r of ["session_did_not_take_it", "session_state_unknown", "session_busy"])
      expect(DELIVERY_REASONS.not_delivered).toContain(r);
    expect(DELIVERY_REASONS.failed).toContain("timeout");
  });
});
