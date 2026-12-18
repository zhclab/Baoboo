// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { addressedBy, addressedByName, reachesThisAi, type AddressFacts } from "../src/index.js";

const base: AddressFacts = {
  conversation_type: "group",
  sender_is_ai: false,
  names_this_ai: false,
  mention_all: false,
  default_ai: false,
};

describe("addressedBy: replies", () => {
  it("a person's reply to this AI is 'name' in a group", () => {
    const f = { ...base, replies_to_this_ai: true };
    expect(addressedBy(f)).toBe("name");
    expect(addressedByName(f)).toBe(true);
  });
  it("a reply to another AI does not reach the default AI", () => {
    expect(reachesThisAi({ ...base, default_ai: true })).toBe(true);
    expect(reachesThisAi({ ...base, default_ai: true, replies_to_other_ai: true })).toBe(false);
  });
  it("an AI's reply does not address by reply", () => {
    expect(addressedBy({ ...base, sender_is_ai: true, replies_to_this_ai: true })).toBeNull();
  });
  it("without the new facts nothing changes", () => {
    expect(addressedBy(base)).toBeNull();
    expect(addressedBy({ ...base, default_ai: true })).toBe("default_ai");
  });
});
