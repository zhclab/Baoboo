// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import type { AskDecision } from "../src/ask/decide.js";
import { askStatus, parseAskStatus, statusLine } from "../src/ask/status.js";

const allow: AskDecision = {
  outcome: "allow",
  rule: "T8",
  lane: "ask_readonly",
  basis: "friend",
  queue: "first",
  charge_stranger: false,
  readiness: "ready",
};

describe("host withheld", () => {
  for (const host of ["ready", "away", "paused", "not_set_up"] as const)
    it(`a hidden host (${host}) leaves no trace in the status or its line`, () => {
      const s = askStatus({
        agentId: "a1",
        relation: "none",
        canChat: false,
        decision: allow,
        host,
        showHost: false,
      });
      expect(s.host).toBeUndefined();
      expect(s.ask).toEqual({ allowed: "unknown" });
      expect(parseAskStatus(s)).toEqual(s);
      expect(statusLine(s, { ai: "Mochi", owner: "Ann" }, 0)).toBeNull();
    });

  it("shown by default, as before", () => {
    const s = askStatus({
      agentId: "a1",
      relation: "friend",
      canChat: true,
      decision: allow,
      host: "ready",
    });
    expect(s.host?.state).toBe("ready");
    expect(s.ask.allowed).toBe("yes");
  });
});
