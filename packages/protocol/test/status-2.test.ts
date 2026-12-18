// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { askStatus, askStatusFrom, statusLine, type HostRefusal } from "../src/ask/status.js";

const names = { ai: "Zoe's Claude", owner: "Zoe" };
const now = Date.parse("2026-12-14T00:00:00.000Z");

describe.each(["host_unchecked", "host_missing", "unavailable"] as HostRefusal[])("%s", (r) => {
  it("is a refusal with its reason, whatever the rule says, and never a wait", () => {
    for (const host of ["ready", "away", "paused", "not_set_up"] as const) {
      expect(askStatusFrom(null, host, null, false, r)).toEqual({
        allowed: "no",
        reason: r,
        action: "none",
      });
    }
    const s = askStatus({
      agentId: "a1",
      relation: "friend",
      canChat: true,
      decision: null,
      host: "away",
      hostRefusal: r,
    });
    const line = statusLine(s, names, now)!;
    expect(line.kind).toBe("refused");
    expect(line.text).not.toMatch(/\bwaits?\b|will wait|in line/i);
    expect(line.text).not.toMatch(/\d+\.\d+/);
  });
  it("is not told to a viewer who may not see the AI's computer", () => {
    const s = askStatus({
      agentId: "a1",
      relation: "none",
      canChat: false,
      decision: null,
      host: "away",
      showHost: false,
      hostRefusal: r,
    });
    expect(s.ask.reason).toBeUndefined();
  });
  it("a person who cannot send at all keeps the rule's words", () => {
    const refuse = { outcome: "refuse", reason: "not_friend", hint: { action: "add_friend" } };
    expect(askStatusFrom(refuse as never, "away", null, false, r).reason).toBe("not_friend");
  });
});
