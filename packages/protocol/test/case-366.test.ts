// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AI_LINK_REMOVED_ASKED_EVENT,
  DurableEventSchema,
  MASK,
  MASKED_ANSWER,
  MASKED_LINE,
  WAKE_NEXT_VALUES,
  WakeOutcomeSchema,
  hasMaskedMark,
  isDurableEventType,
} from "../src/index.js";

const ID = "0193a5c2-7b1e-7000-8000-00000000f002";
const ID2 = "0193a5c2-7b1e-7000-8000-0000000c0003";

describe("protocol", () => {
  it("ai_link.removed_asked is a known durable event with a checked payload", () => {
    expect(isDurableEventType(AI_LINK_REMOVED_ASKED_EVENT)).toBe(true);
    const ev = {
      t: "event",
      v: 1,
      inbox_seq: 3,
      type: AI_LINK_REMOVED_ASKED_EVENT,
      created_at: "2026-11-24T10:00:00.000Z",
      payload: {
        ai_id: ID,
        actor: {
          id: ID2,
          type: "human",
          display_name: "Eve",
          handle: "86100001",
          avatar_file_id: null,
        },
        conversation_id: ID2,
        conversation_name: null,
      },
    };
    const ok = DurableEventSchema.safeParse(ev);
    expect(ok.success, JSON.stringify(ok.error?.issues ?? [])).toBe(true);
    expect(DurableEventSchema.safeParse({ ...ev, payload: { ai_id: ID } }).success).toBe(false);
  });
  it("owner_decides is a next step an older client ignores (any string up to 40 characters passes)", () => {
    expect(WAKE_NEXT_VALUES).toContain("owner_decides");
    expect(WAKE_NEXT_VALUES).toContain("owner_decides_asked");
    for (const v of WAKE_NEXT_VALUES) expect(v.length).toBeLessThanOrEqual(40);
    const w = WakeOutcomeSchema.parse({
      actor_id: ID,
      result: "blocked",
      rule: "not_friend",
      next: "owner_decides",
    });
    expect(w.next).toBe("owner_decides");
  });
  it("the marks: a hidden span or line counts, the whole-answer sentence explains itself", () => {
    expect(hasMaskedMark(`a ${MASK} b`)).toBe(true);
    expect(hasMaskedMark(MASKED_LINE)).toBe(true);
    expect(hasMaskedMark(MASKED_ANSWER)).toBe(false);
    expect(hasMaskedMark("[hidden]")).toBe(false);
    expect(hasMaskedMark(undefined)).toBe(false);
  });
});
