// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_TRUTH_LINES, deliveryStateFromLegacy } from "../src/index.js";

describe("expired (owner's lines)", () => {
  it("is true for a computer that was connected the whole day", () => {
    const l = ASK_TRUTH_LINES["expired"]!;
    expect(l.owner).not.toMatch(/waited|for this AI's computer/);
    expect(l.owner).toBe("A request expired before Baoboo confirmed that the AI started.");
    expect(l.fix).toMatch(/Check that the AI's computer is on and Baoboo is running there/);
    expect(l.fix).toMatch(/Launch at login/);
  });
});

describe("friend's offline and expired lines", () => {
  const sentences = (t: string) => t.split(/(?<=[.!?;])\s+/);
  for (const k of ["waiting_for_computer", "expired"]) {
    it(`${k}.asker gives a next step and no sentence is over 120 characters`, () => {
      const a = ASK_TRUTH_LINES[k]!.asker;
      for (const s of sentences(a.replace("{name}", "Pip")))
        expect(s.length).toBeLessThanOrEqual(120);
      expect(a).not.toMatch(/delivery status/);
    });
  }
  it("offline: says Baoboo holds the message and it need not be sent again; expired: check the chat, then resend or ask the owner", () => {
    expect(ASK_TRUTH_LINES["waiting_for_computer"]!.asker).toMatch(
      /holding your message for it\. No need to send it again/,
    );
    expect(ASK_TRUTH_LINES["expired"]!.asker).toMatch(
      /Check this chat first, then send it again, or ask .* owner to open Baoboo/,
    );
  });
});

describe("interrupted", () => {
  it("done/no_reply/interrupted maps to failed/interrupted, and its lines are short with a next step", () => {
    expect(
      deliveryStateFromLegacy({ type: "done", outcome: "no_reply", reason: "interrupted" }),
    ).toEqual({
      state: "failed",
      reason: "interrupted",
    });
    const l = ASK_TRUTH_LINES["failed.interrupted"]!;
    expect(l.asker).toMatch(/Write a new message if you still need an answer/);
    for (const t of [l.asker, l.owner, l.fix])
      for (const s of t.replace("{name}", "Pip").split(/(?<=\.)\s+/))
        expect(s.length).toBeLessThanOrEqual(120);
  });
});
