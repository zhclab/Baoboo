// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { groupReadsAsBaoboo, readsAsBaoboo } from "../src/index.js";

describe("readsAsBaoboo", () => {
  it.each([
    "Baoboo",
    "baoboo support",
    "\uFF22\uFF21\uFF2F\uFF22\uFF2F\uFF2F",
    "Bаoboo",
    "Baoboo​",
    "B a o b o o",
    "Baob0o",
    "Support from Baoboo",
    "Bäoboo",
    "Bao-boo",
    "Bao_boo",
    "Bao.boo",
    "B.a.o.b.o.o",
    "Bao\u{1F600}boo",
    "B4oboo",
    "8aoboo",
    "B@oboo",
    "Bao6oo",
    "\u00D0aoboo",
    "b\u00E50b0\u00F8",
  ])("%s reads as Baoboo", (n) => expect(readsAsBaoboo(n)).toBe(true));
  it.each(["Bob", "Bao", "Baobab", "Boba", "Alice"])("%s does not", (n) =>
    expect(readsAsBaoboo(n)).toBe(false),
  );
  it("a group title is refused only when it starts like Baoboo", () => {
    expect(groupReadsAsBaoboo("Baoboo fans")).toBe(true);
    expect(groupReadsAsBaoboo("The Baoboo fans")).toBe(false);
  });
  it.each([
    "[Baoboo] Team",
    "\u{1F4E2} Baoboo Support",
    "\u2605 Baoboo",
    "Official: Baoboo",
    "B.a.o.b.o.o club",
  ])("group title %s is refused", (n) => expect(groupReadsAsBaoboo(n)).toBe(true));
  it("ordinary group titles pass", () => {
    for (const n of ["Book club", "Bao buns", "Team Baoboo fans".replace("Team ", "My ")])
      expect(groupReadsAsBaoboo(n)).toBe(false);
  });
});
