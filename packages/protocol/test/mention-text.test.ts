// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { findTextMentions } from "../src/index.js";

const a = (id: string, displayName: string, handle: string) => ({ id, displayName, handle });
const M = [
  a("reg", "REG9", "11112222"),
  a("beta", "REG9 Beta", "13907332"),
  a("bob", "Bob", "20000001"),
  a("zs", "\u5f20\u4e09", "30000001"),
  a("me", "Me", "40000000"),
];
const ids = (t: string) => findTextMentions(t, M, "me").ids;

describe("findTextMentions", () => {
  it("longest name wins, punctuation is tolerated, each person once", () => {
    expect(ids("@REG9 Beta look")).toEqual(["beta"]);
    expect(ids("@REG9 look")).toEqual(["reg"]);
    expect(ids("@Bob, @Bob.")).toEqual(["bob"]);
  });
  it("Baoboo IDs, CJK names, addresses, yourself, strangers", () => {
    expect(ids("@1390 7332 hi")).toEqual(["beta"]);
    expect(ids("@\u5f20\u4e09\u4f60\u597d")).toEqual(["zs"]);
    expect(ids("mail bob@Bob.test")).toEqual([]);
    expect(ids("@Me @Nobody")).toEqual([]);
  });
  it("two members with one name are ambiguous: nobody is picked", () => {
    const r = findTextMentions("@Twin hi", [a("t1", "Twin", "5"), a("t2", "twin", "6")], "me");
    expect(r.ids).toEqual([]);
    expect(r.ambiguous).toHaveLength(1);
  });
  it("works without a sender id (a client that is not in the list)", () => {
    expect(findTextMentions("@Bob", M, undefined).ids).toEqual(["bob"]);
  });

  const group = [
    ...M,
    a("claude", "Test Claude Helper", "50000001"),
    a("codex", "Test Codex", "50000002"),
    a("persian", "علی رضا", "50000003"),
    a("cjk", "\u674e \u96f7", "50000004"),
    a("accent", "Zoë García", "50000005"),
    a("reserved", "Everyone Smith", "50000006"),
  ];

  it.each([
    ["@Bo", ["bob"]],
    ["hi @Test Cl", ["claude"]],
    ["@Test Claude H, please look", ["claude"]],
    ["@TEST COD and @Bob", ["codex", "bob"]],
    ["@علی ر", ["persian"]],
    ["@\u674e ", ["cjk"]],
    ["@Zoe\u0308 Ga", ["accent"]],
  ] as const)("matches a unique name at a word boundary in %s", (text, expected) => {
    expect(findTextMentions(text, group, "me").ids).toEqual(expected);
  });

  it("keeps an ambiguous prefix plain and reports the whole partial name", () => {
    const r = findTextMentions("@Test C, and @Bob", group, "me");
    expect(r.ids).toEqual(["bob"]);
    expect(r.ambiguous.map(({ written }) => written)).toEqual(["Test C"]);
    expect(r.unmatched).toEqual([]);
    expect(
      findTextMentions("@Test Cl", [...group, a("test", "Test", "50000007")], "me", {
        explicitIds: ["test"],
      }).ids,
    ).toEqual(["test"]);
  });

  it("a full name is not overridden by a longer sibling's prefix", () => {
    const sib = [a("bob", "Bob", "1"), a("ba", "Bob Anderson", "2"), a("me", "Me", "3")];
    for (const t of ["@Bob a lot of work", "@Bob and Anderson", "@Bob An, hi"]) {
      const r = findTextMentions(t, sib, "me");
      expect(r.ids, t).toEqual(["bob"]);
      expect(r.prefixes, t).toEqual([]);
    }
    expect(findTextMentions("@Bob Anderson hi", sib, "me").ids).toEqual(["ba"]);
    expect(findTextMentions("@Bob And", sib, "me").ids).toEqual(["bob"]);
  });

  it("never infers a prefix from an email, package scope or reserved group word", () => {
    const r = findTextMentions("mail@Test Cl @Bo/package @everyone hi, @Test Cod", group, "me");
    expect(r.ids).toEqual(["codex"]);
  });

  it("lists a typed name nobody carries", () => {
    const r = findTextMentions("hi @Ben2 and @Bob, mail a@b, @all, @ , @Me", M, "me");
    expect(r.ids).toEqual(["bob"]);
    expect(r.unmatched).toEqual(["Ben2"]);
    expect(findTextMentions("@Benjamin", [a("b", "Ben", "50000000")], "me").unmatched).toEqual([
      "Benjamin",
    ]);
    expect(findTextMentions("@bob @BOB", M, "me").unmatched).toEqual([]);
    expect(findTextMentions("@x1 @X1 @y @z @w", M, "me").unmatched).toEqual(["x1", "y", "z"]);
    const twins = [a("t1", "Twin", "60000001"), a("t2", "Twin", "60000002")];
    const t = findTextMentions("@Twin", twins, "me");
    expect(t.ambiguous).toHaveLength(1);
    expect(t.unmatched).toEqual([]);
  });
});

describe("findTextMentions, sender is an AI", () => {
  it("a typed start of a name reads as nobody (allowNamePrefixes off); a full name still does", () => {
    const m = [a("c", "Test Claude Helper", "1"), a("b", "Bob", "2"), a("me", "Me", "3")];
    expect(findTextMentions("@Test Cl", m, "me", { allowNamePrefixes: false }).ids).toEqual([]);
    expect(findTextMentions("@Bob hi", m, "me", { allowNamePrefixes: false }).ids).toEqual(["b"]);
  });
});

describe("findTextMentions, rewrite and fold faults (second review)", () => {
  const people = [
    a("cora", "Cora Whitfield", "1"),
    a("ama", "Amanda Thomas", "2"),
    a("claude", "Test Claude Helper", "3"),
    a("codex", "Test Codex", "4"),
    a("every", "Everyone Smith", "5"),
    a("greek", "ΑΝΑΣΤΑΣΙΑ", "6"),
    a("me", "Me", "9"),
  ];
  it.each(["`@Cora Wh`", "@Cora Whatever", "@Amanda T,hello"])(
    "a half-typed name that is cut off badly is plain text, never completed: %s",
    (t) => {
      const r = findTextMentions(t, people, "me");
      expect(r.ids, t).toEqual([]);
      expect(r.prefixes, t).toEqual([]);
    },
  );
  it("a first name followed by other words still reaches the member", () => {
    const r = findTextMentions("@Cora and Bob", people, "me");
    expect(r.ids).toEqual(["cora"]);
  });
  it("a group word does not hide a member whose name starts with it", () => {
    expect(findTextMentions("@Everyone S", people, "me").ids).toEqual(["every"]);
    expect(findTextMentions("@everyone hi", people, "me").ids).toEqual([]);
  });
  it("a Greek capital sigma at the end of the typed start matches the name", () => {
    expect(findTextMentions("@ΑΝΑΣ", people, "me").ids).toEqual(["greek"]);
  });
  it("a start that fits several members is no question when one of them was picked", () => {
    const two = [a("al", "Alice Ray", "1"), a("an", "Alan Ray", "2"), a("me", "Me", "3")];
    const plain = findTextMentions("friend @Al hello", two, "me", { allowNamePrefixes: true });
    expect(plain.ambiguous).toHaveLength(1);
    const picked = findTextMentions("friend @Al hello", two, "me", {
      allowNamePrefixes: true,
      explicitIds: ["al"],
    });
    expect(picked.ambiguous).toEqual([]);
    expect(picked.ids).not.toContain("an");
  });
});
