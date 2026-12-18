// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_HINTS, type AskDecision, type AskReason } from "../src/ask/decide.js";
import { askStatusFrom, refusedLine, statusLine, type AskStatus } from "../src/ask/status.js";

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const names = { ai: "Mochi", owner: "Ann" };
const refuse = (reason: AskReason): AskDecision => ({
  outcome: "refuse",
  rule: "T",
  reason,
  visible: "asker",
  hint: ASK_HINTS[reason],
  revoke: false,
});
const line = (reason: AskReason) =>
  statusLine(
    {
      v: 1,
      agent_id: "a",
      relation: "none",
      can_chat: true,
      ask: askStatusFrom(refuse(reason), "ready"),
    } as AskStatus,
    names,
    NOW,
  );

describe("refusal lines are true for this asker", () => {
  it("not a friend, cut or blocked: about this asker, never 'only friends can ask here'", () => {
    for (const r of ["not_friend", "cut", "blocked"] as const) {
      const l = line(r)!;
      expect(l.text).toBe("You need to be friends with Mochi to ask it here.");
      expect(l.text).not.toMatch(/only friends/i);
    }
    expect(line("not_friend")!.action).toBe("add_friend");
    expect(line("blocked")).toEqual(line("not_friend"));
    expect(
      refusedLine({ message_id: "m", agent_id: "a", reason: "not_friend" }, names, NOW).text,
    ).toBe("You need to be friends with Mochi to ask it here.");
  });

  it("nobody: no 'try later'; another AI or the owner", () => {
    const l = line("nobody")!;
    expect(l.text).toBe(
      "Mochi isn't taking questions from other people right now. Ask another AI, or ask its owner.",
    );
    expect(l.text).not.toMatch(/try later/i);
    expect(refusedLine({ message_id: "m", agent_id: "a", reason: "nobody" }, names, NOW).text).toBe(
      l.text,
    );
  });
});
