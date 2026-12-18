// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_HINTS, summarizeAll, type AskDecision, type AskReason } from "../src/ask/decide.js";
import {
  actionFor,
  AskRefusalsSchema,
  parseAskRefused,
  parseAskRefusedAll,
  refusedAllLine,
  refusedLine,
} from "../src/ask/status.js";

const refuse = (reason: AskReason, visible: "asker" | "silent" = "asker"): AskDecision => ({
  outcome: "refuse",
  rule: "T",
  reason,
  visible,
  hint: visible === "asker" ? ASK_HINTS[reason] : null,
  revoke: false,
});

const counts = (ds: AskDecision[]) => {
  const told = ds.filter(
    (d): d is Extract<AskDecision, { outcome: "refuse" }> =>
      d.outcome === "refuse" && d.visible === "asker",
  );
  return {
    message_id: "01a23292-a14b-74f8-9794-c8937b8cebdd",
    told: told.length,
    addable: told.filter((d) => actionFor(d.reason, d.hint?.action ?? null) === "add_friend")
      .length,
  };
};

describe("the @all line", () => {
  const cases: AskReason[][] = [
    ["not_friend"],
    ["not_friend", "cut", "stranger_limit"],
    ["nobody"],
    ["nobody", "not_chosen", "answers_off_here"],
    ["nobody", "not_friend"],
    ["blocked", "blocked"],
  ];
  for (const reasons of cases)
    it(`is summarizeAll's line for ${reasons.join(", ")}`, () => {
      const ds = [...reasons.map((r) => refuse(r)), refuse("not_addressed", "silent")];
      const line = refusedAllLine(counts(ds));
      expect(line.text).toBe(summarizeAll(ds)!.text);
      expect(line.kind).toBe("refused");
    });

  it("silent refusals are not counted, and an event with no told AI or more addable than told is no line", () => {
    expect(counts([refuse("not_addressed", "silent")]).told).toBe(0);
    expect(
      parseAskRefusedAll({ message_id: counts([]).message_id, told: 0, addable: 0 }),
    ).toBeNull();
    expect(
      parseAskRefusedAll({ message_id: counts([]).message_id, told: 1, addable: 2 }),
    ).toBeNull();
  });

  it("a refusal keeps the action it was sent with (a block offers nothing to tap)", () => {
    const e = parseAskRefused({
      message_id: counts([]).message_id,
      agent_id: counts([]).message_id,
      reason: "not_friend",
      action: "none",
    })!;
    expect(refusedLine(e, { ai: "Ada", owner: "Ana" }, Date.now()).action).toBe("none");
    const older = parseAskRefused({ ...e, action: undefined })!;
    expect(refusedLine(older, { ai: "Ada", owner: "Ana" }, Date.now()).action).toBe("add_friend");
  });

  it("the read-back list is strict", () => {
    expect(AskRefusalsSchema.safeParse({ refusals: [], all: [] }).success).toBe(true);
    expect(AskRefusalsSchema.safeParse({ refusals: [{ reason: "nobody" }], all: [] }).success).toBe(
      false,
    );
  });
});
