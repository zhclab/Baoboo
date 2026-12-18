// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { cutUtf16 } from "../src/text.js";
import { describe, expect, it } from "vitest";
import { hasCjk, parseUserCode, stripInvisibleKeeping, textMentionsAll } from "../src/index.js";

describe("a pairing code in any decimal digits", () => {
  it.each([
    "ABCD-\u0661\u0662\u0663\u0664",
    "ABCD-\u06f1\u06f2\u06f3\u06f4",
    "ABCD-\u0967\u0968\u0969\u096a",
    "\uff21\uff22\uff23\uff24\uff0d\uff11\uff12\uff13\uff14",
  ])("%s", (typed) => expect(parseUserCode(typed)).toBe(parseUserCode("ABCD-1234")));
  it("reads as a code at all", () => expect(parseUserCode("ABCD-1234")).not.toBeNull());
});

describe("@all next to Chinese, Japanese and Korean text", () => {
  it.each([
    "@all\u5927\u5bb6\u597d",
    "\u5927\u5bb6\u597d@all",
    "\u5927\u5bb6\u597d\uff0c@all \u660e\u5929\u89c1",
    "\u3002@all",
    "\u30e6\u30fc\u30b6\u30fc@all",
    "@all\uc548\ub155",
  ])("%s", (text) => expect(textMentionsAll(text)).toBe(true));
  it.each(["a@all", "@allison", "x.y@all", "\uff20all", "(@all", "café@all"])(
    "%s is still not it",
    (text) => expect(textMentionsAll(text)).toBe(false),
  );
});

describe("one CJK rule, long vowel mark included", () => {
  it("knows U+30FC and not CJK punctuation", () => {
    expect(hasCjk("\u30fc")).toBe(true);
    expect(hasCjk("\u738b")).toBe(true);
    expect(hasCjk("\u3002")).toBe(false);
    expect(hasCjk("a")).toBe(false);
  });
});

describe("/removed characters may leave a space", () => {
  it("keeps the joiner of a script and replaces the others", () => {
    const inv = (c: string) => /\p{C}/u.test(c);
    expect(stripInvisibleKeeping("\u0645\u06cc\u200c\u062e a\u200bb", inv, " ")).toBe(
      "\u0645\u06cc\u200c\u062e a b",
    );
  });
});

describe("sweep: a limit counted in UTF-16 units still cuts between characters", () => {
  it("never leaves half an emoji and never passes the limit", () => {
    expect(cutUtf16("ab\u{1F600}", 3)).toBe("ab");
    expect(cutUtf16("ab\u{1F600}", 4)).toBe("ab\u{1F600}");
    expect(cutUtf16("abc", 10)).toBe("abc");
  });
});
