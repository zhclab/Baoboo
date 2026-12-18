// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { chainStopHere, forgetChainsForTests } from "../src/core/chain-guard.js";

const AI = uuidv7();
const ROOT = uuidv7();
const agent = { id: uuidv7(), type: "agent" } as const;
const person = { id: uuidv7(), type: "human" } as const;
const msg = (
  o: { sender?: { id: string; type: string }; all?: boolean; named?: boolean } = {},
) => ({
  id: uuidv7(),
  sender: (o.sender ?? agent) as never,
  mentions: o.named ? [AI] : [],
  mention_all: o.all ?? true,
});
const wake = (depth: number | undefined, root: string | null = ROOT, hop = 1) => ({
  reason: "mention" as const,
  hop_count: hop,
  ...(depth === undefined ? {} : { chain_depth: depth }),
  chain_root_id: root,
});
const at = (w: ReturnType<typeof wake>, trigger: ReturnType<typeof msg>, type = "group") =>
  chainStopHere({ aiId: AI, wake: w, trigger, conversationType: type });

beforeEach(() => forgetChainsForTests());

describe("RARULE: the chain rule on this computer", () => {
  it("an AI's @all is delivered to depth 3 and not deeper", () => {
    expect(at(wake(3), msg())).toBeNull();
    forgetChainsForTests();
    expect(at(wake(4), msg())).toBe("chain_depth");
  });
  it("an AI's @all in a chain that already reached this AI is not delivered; the same message offered again is", () => {
    const first = msg();
    expect(at(wake(1), first)).toBeNull();
    expect(at(wake(1), first)).toBeNull();
    expect(at(wake(2), msg())).toBe("chain_repeat");
    expect(at(wake(2, uuidv7()), msg())).toBeNull();
  });
  it("a person is never stopped, a name always reaches, and a direct chat is never an @all", () => {
    expect(at(wake(9), msg({ sender: person }))).toBeNull();
    expect(at(wake(9), msg({ all: false, named: true }))).toBeNull();
    expect(at(wake(9), msg(), "dm")).toBeNull();
  });
  it("an older server sends no depth: its hop count stands in", () => {
    expect(at(wake(undefined, ROOT, 4), msg())).toBe("chain_depth");
    forgetChainsForTests();
    expect(at(wake(undefined, ROOT, 2), msg())).toBeNull();
  });
});
