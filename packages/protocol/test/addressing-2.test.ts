// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AI_CHAIN_LIMITS,
  CHAIN_STOP_LINE,
  chainDepthOf,
  chainStop,
  addressedBy,
  addressedByName,
  addressedHere,
  reachesThisAi,
  type AddressFacts,
  type AudienceAttestation,
} from "../src/index.js";
import * as grantsEntry from "../src/grants.js";

const f = (o: Partial<AddressFacts> = {}): AddressFacts => ({
  conversation_type: "group",
  sender_is_ai: false,
  names_this_ai: false,
  mention_all: false,
  default_ai: false,
  ...o,
});

describe("RARULE: the one addressing rule", () => {
  it("a person in a group: by name, by @all, or as the default AI; nothing else", () => {
    expect(addressedBy(f({ names_this_ai: true }))).toBe("name");
    expect(addressedBy(f({ mention_all: true }))).toBe("all");
    expect(addressedBy(f({ default_ai: true }))).toBe("default_ai");
    expect(addressedBy(f())).toBeNull();
    expect(addressedBy(f({ names_this_ai: true, mention_all: true }))).toBe("name");
  });
  it("an AI in a group: by name or by @all; never as the default AI", () => {
    expect(addressedBy(f({ sender_is_ai: true, names_this_ai: true }))).toBe("name");
    expect(addressedBy(f({ sender_is_ai: true, mention_all: true }))).toBe("all");
    expect(reachesThisAi(f({ sender_is_ai: true, default_ai: true }))).toBe(false);
  });
  it("a direct chat reaches always; only `dm` is a direct chat", () => {
    expect(addressedBy(f({ conversation_type: "dm" }))).toBe("dm");
    expect(addressedBy(f({ conversation_type: "dm", sender_is_ai: true }))).toBe("dm");
    for (const t of ["channel", "consult", "flash", "something-new"])
      expect(reachesThisAi(f({ conversation_type: t })), t).toBe(false);
    expect(reachesThisAi(f({ conversation_type: "channel", mention_all: true }))).toBe(true);
  });
  it("`Wake.addressed` is by name or a direct chat; @all and the default AI are not by name", () => {
    expect(addressedByName(f({ names_this_ai: true }))).toBe(true);
    expect(addressedByName(f({ conversation_type: "dm" }))).toBe(true);
    expect(addressedByName(f({ mention_all: true }))).toBe(false);
    expect(addressedByName(f({ default_ai: true }))).toBe(false);
  });
  it("the attestation form reads the same rule, with the sender's type", () => {
    const a = (o: Partial<AudienceAttestation>): AudienceAttestation => ({
      sender_relation: "friend",
      mentions_this_ai: false,
      default_responder: false,
      host: "claude-code",
      native_session_id: "s",
      ...o,
    });
    for (const [o, person] of [
      [{ mentions_this_ai: true }, true],
      [{ mention_all: true }, true],
      [{ default_responder: true }, true],
      [{}, false],
    ] as const) {
      expect(addressedHere(a(o), "group", "human")).toBe(person);
      expect(addressedHere(a(o), "group", "agent")).toBe(!("default_responder" in o) && person);
      expect(addressedHere(a(o), "dm", "agent")).toBe(true);
    }
  });
  it("both protocol entries carry the rule (the server and the computer import it from either)", () => {
    expect(grantsEntry.reachesThisAi).toBe(reachesThisAi);
  });
});

describe("RARULE the chain rule", () => {
  const stop = (o: Partial<Parameters<typeof chainStop>[0]> = {}) =>
    chainStop({ sender_is_ai: true, by: "all", depth: 1, reached_by_ai_in_chain: false, ...o });
  it("depth: a person's message is 0; an AI's is one more than what it answers, 1 when it answers nothing", () => {
    expect(chainDepthOf({ sender_is_ai: false, answered_depth: 7 })).toBe(0);
    expect(chainDepthOf({ sender_is_ai: true, answered_depth: 0 })).toBe(1);
    expect(chainDepthOf({ sender_is_ai: true, answered_depth: 3 })).toBe(4);
    expect(chainDepthOf({ sender_is_ai: true, answered_depth: null })).toBe(1);
  });
  it(`an AI's @all reaches to depth ${AI_CHAIN_LIMITS.depth_max} and not deeper`, () => {
    expect(AI_CHAIN_LIMITS.depth_max).toBe(3);
    for (const d of [1, 2, 3]) expect(stop({ depth: d }), String(d)).toBeNull();
    expect(stop({ depth: 4 })).toBe("chain_depth");
    expect(stop({ depth: 40 })).toBe("chain_depth");
  });
  it("an AI's @all never reaches an AI an AI already reached in this chain", () => {
    expect(stop({ reached_by_ai_in_chain: true })).toBe("chain_repeat");
  });
  it("a person is never stopped; an AI's name is stopped like its @all", () => {
    expect(stop({ sender_is_ai: false, depth: 99, reached_by_ai_in_chain: true })).toBeNull();
    expect(
      stop({ sender_is_ai: false, by: "name", depth: 99, reached_by_ai_in_chain: true }),
    ).toBeNull();
    for (const d of [1, 3, 4, 40]) expect(stop({ by: "name", depth: d }), String(d)).toBeNull();
    expect(stop({ by: "name", depth: 2, reached_by_ai_in_chain: true })).toBe("chain_repeat");
    expect(
      stop({ by: "name", depth: 2, reached_by_ai_in_chain: true, target_asked_sender: true }),
    ).toBeNull();
    expect(stop({ reached_by_ai_in_chain: true, target_asked_sender: true })).toBe("chain_repeat");
    expect(stop({ by: "dm", depth: 99 })).toBeNull();
    expect(stop({ by: null, depth: 99 })).toBeNull();
  });
  it("the chat's line promises nothing the rule does not keep", () => {
    expect(CHAIN_STOP_LINE).not.toMatch(/until|no other AI|nobody|never/i);
    expect(CHAIN_STOP_LINE).toMatch(/to avoid a loop\./);
    expect(CHAIN_STOP_LINE).toMatch(/A person can send a new message\.$/);
  });
  it("the chat's line is one plain sentence of at most 120 characters, with no AI names or inner words", () => {
    expect(CHAIN_STOP_LINE.length).toBeLessThanOrEqual(120);
    expect(CHAIN_STOP_LINE).not.toMatch(/\b(bind|roster|daemon|wake)/i);
  });
});
