// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_HINTS, type AskDecision, type AskReason } from "../src/ask/decide.js";
import {
  askStatus,
  PUBLIC_ASK_REASONS,
  REFUSED_REASONS,
  statusLine,
  type HostState,
} from "../src/ask/status.js";

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const names = { ai: "Mochi", owner: "Ann" };
const allow: AskDecision = {
  outcome: "allow",
  rule: "T8",
  lane: "ask_readonly",
  basis: "friend",
  queue: "first",
  charge_stranger: false,
  readiness: "unknown",
};
const refuse = (reason: AskReason): AskDecision => ({
  outcome: "refuse",
  rule: "T3",
  reason,
  visible: "asker",
  hint: ASK_HINTS[reason],
  revoke: false,
});
const HOSTS: HostState[] = ["ready", "away", "paused", "not_set_up"];

describe("state x (promise, decision, line)", () => {
  it.each(HOSTS.flatMap((host) => [false, true].map((own) => [host, own] as const)))(
    "host %s, own use only %s",
    (host, ownUse) => {
      const s = askStatus({
        agentId: "a",
        relation: "friend",
        canChat: true,
        decision: allow,
        host,
        ownUseOnly: ownUse,
      });
      const line = statusLine(s, names, NOW);
      if (ownUse) {
        expect(s.ask).toEqual({ allowed: "no", reason: "own_use_only", action: "none" });
        expect(line?.kind).toBe("refused");
        expect(line?.text).not.toMatch(/wait|reply|answer you soon/i);
        expect(line?.text).toMatch(/owner/i);
        expect(line?.text).toContain("Ann");
      } else {
        expect(s.ask.allowed).toBe("unknown");
        if (host === "away") expect(line?.text).toMatch(/waits/);
      }
    },
  );

  it.each(["owner_limit", "nobody", "not_chosen", "stranger_limit", "answers_off_here"] as const)(
    "a rule's %s is not shown where the send says own_use_only",
    (reason) => {
      const s = askStatus({
        agentId: "a",
        relation: "friend",
        canChat: true,
        decision: refuse(reason),
        host: "away",
        ownUseOnly: true,
      });
      expect(s.ask).toEqual({ allowed: "no", reason: "own_use_only", action: "none" });
    },
  );

  it("a hold by the rule is not shown as 'try later' where the send says own_use_only", () => {
    const hold = {
      outcome: "hold",
      rule: "T9",
      reason: "owner_limit",
      hint: ASK_HINTS.owner_limit,
    } as unknown as AskDecision;
    const s = askStatus({
      agentId: "a",
      relation: "friend",
      canChat: true,
      decision: hold,
      host: "away",
      ownUseOnly: true,
    });
    expect(s.ask).toEqual({ allowed: "no", reason: "own_use_only", action: "none" });
  });

  it.each(["not_friend", "cut", "blocked"] as const)(
    "a %s viewer keeps the rule's reason where the computer is own-use",
    (reason) => {
      const s = askStatus({
        agentId: "a",
        relation: "none",
        canChat: false,
        decision: refuse(reason),
        host: "away",
        ownUseOnly: true,
      });
      expect(s.ask.reason).toBe("not_friend");
      expect(s.ask.reason).not.toBe("own_use_only");
    },
  );

  it("a viewer who may not see the AI's computer is not told it is own-use", () => {
    const s = askStatus({
      agentId: "a",
      relation: "none",
      canChat: false,
      decision: null,
      host: "away",
      showHost: false,
      ownUseOnly: true,
    });
    expect(s.ask.reason).not.toBe("own_use_only");
  });

  it("a person who is not a friend is told what the rule says: they cannot send at all", () => {
    const s = askStatus({
      agentId: "a",
      relation: "none",
      canChat: false,
      decision: refuse("not_friend"),
      host: "away",
      ownUseOnly: true,
    });
    expect(s.ask.reason).toBe("not_friend");
  });

  it("with no decision known (no chat yet) an own-use computer still says so", () => {
    const s = askStatus({
      agentId: "a",
      relation: "friend",
      canChat: false,
      decision: null,
      host: "away",
      ownUseOnly: true,
    });
    expect(s.ask.reason).toBe("own_use_only");
  });

  it("every public reason has a line, and is a reason the refusal event can carry", () => {
    for (const r of PUBLIC_ASK_REASONS) {
      expect(REFUSED_REASONS).toContain(r);
      const line = statusLine(
        {
          v: 1,
          agent_id: "a",
          relation: "friend",
          can_chat: true,
          ask: { allowed: "no", reason: r, action: "none" },
        },
        names,
        NOW,
      );
      expect(line?.text.length, r).toBeGreaterThan(10);
    }
  });
});
