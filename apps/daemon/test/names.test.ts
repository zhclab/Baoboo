// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ownerCardHints } from "../src/core/owner-pin.js";
import {
  HINT_LOOKALIKE_LETTERS,
  LOOKALIKE_MARK,
  shownName,
} from "../src/session-bind/grants-content.js";
import { cardFor, lookalikeOnly } from "../src/session-bind/roster-content.js";

const OWNER = "0190aaaa-0000-7000-8000-000000000001";
const OTHER = "0190bbbb-0000-7000-8000-000000000002";
const paired = { actor_id: OWNER, baoboo_id: "38076864", name: "Olga" };

describe("the owner line of an approval window", () => {
  it("comes from the pairing record, whatever the server says now", () => {
    expect(
      ownerCardHints(OWNER, paired, { id: OWNER, handle: "99999999", display_name: "Mallory" }),
    ).toEqual({ owner_name: "Olga", owner_baoboo_id: "38076864" });
    expect(ownerCardHints(OWNER, paired, undefined)).toEqual({
      owner_name: "Olga",
      owner_baoboo_id: "38076864",
    });
  });
  it("never names another account (no record: only the server's word for the same owner)", () => {
    expect(
      ownerCardHints(OWNER, undefined, { id: OTHER, handle: "99999999", display_name: "Mallory" }),
    ).toEqual({});
    expect(ownerCardHints(OWNER, { ...paired, actor_id: OTHER }, undefined)).toEqual({});
    expect(
      ownerCardHints(OWNER, undefined, {
        id: OWNER.toUpperCase(),
        handle: "38076864",
        display_name: "Olga",
      }),
    ).toEqual({
      owner_name: "Olga",
      owner_baoboo_id: "38076864",
    });
    expect(ownerCardHints(undefined, paired, undefined)).toEqual({});
  });
});

describe("a name in look-alike letters only", () => {
  it("is marked (Cyrillic and Greek letters that read as Latin); a name with letters of its own is not", () => {
    expect(lookalikeOnly("Ахе")).toBe(true);
    expect(lookalikeOnly("Βοb")).toBe(false);
    expect(lookalikeOnly("Иван")).toBe(false);
    expect(lookalikeOnly("Alex")).toBe(false);
    expect(shownName("Ахе")).toBe(`Ахе${LOOKALIKE_MARK}`);
    expect(shownName("Иван")).toBe("Иван");
    expect(shownName("Воb")).toBe("Bob (mixed alphabets)");
  });
  it("the friends-list window marks it too and says why", () => {
    const c = cardFor({
      ai: { name: "Pip" },
      friends: [{ actor_id: OTHER, name: "Ахе", baoboo_id: "12345678", kind: "human" }],
    } as unknown as Parameters<typeof cardFor>[0]);
    expect(c.items[0]!.name).toBe(`Ахе${LOOKALIKE_MARK}`);
    expect(c.hint).toBe(HINT_LOOKALIKE_LETTERS);
    expect(c.note.startsWith(HINT_LOOKALIKE_LETTERS)).toBe(true);
  });
});
