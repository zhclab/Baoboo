// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  BioSchema,
  blankInvisibles,
  cleanBioText,
  cleanMessageText,
  cleanVisibleText,
  hiddenCharCount,
  longestHiddenRun,
  stripInvisibleKeeping,
} from "../src/index.js";

const MONGOLIAN_A = "\u1820";
const FVS1 = "\u180B";
const VS16 = "\uFE0F";
const GRIN = "\u{1F600}";
const HAN = "\u6F22";
const IVS = "\u{E0100}";

describe("at most one selector after a visible character", () => {
  it("Mongolian letter + 100 free variation selectors keeps one and counts the rest", () => {
    const t = MONGOLIAN_A + FVS1.repeat(100);
    expect(cleanMessageText(t)).toBe(MONGOLIAN_A + FVS1);
    expect(longestHiddenRun(t)).toBe(99);
    expect(hiddenCharCount(t)).toBe(99);
  });

  it("an emoji + 100 x U+FE0F + U+FE01 keeps one U+FE0F", () => {
    const t = GRIN + VS16.repeat(100) + "\uFE01";
    expect(cleanMessageText(t)).toBe(GRIN + VS16);
    expect(longestHiddenRun(t)).toBe(100);
  });

  it("a Han character + several ideographic selectors keeps one", () => {
    expect(cleanMessageText(HAN + IVS + IVS + IVS)).toBe(HAN + IVS);
  });

  it("BioSchema stores a Mongolian letter + 279 selectors as the letter and one selector", () => {
    const r = BioSchema.safeParse(MONGOLIAN_A + FVS1.repeat(279));
    expect(r.success).toBe(true);
    expect(r.success && r.data).toBe(MONGOLIAN_A + FVS1);
    expect(cleanBioText(MONGOLIAN_A + FVS1.repeat(279))).toBe(MONGOLIAN_A + FVS1);
  });

  it("names and blanked lines keep one selector too (same class, and cleaners)", () => {
    expect(cleanVisibleText(`Ann ${GRIN}${VS16.repeat(50)}`)).toBe(`Ann ${GRIN}${VS16}`);
    expect(stripInvisibleKeeping(GRIN + VS16.repeat(50), (c) => c === VS16)).toBe(GRIN + VS16);
    expect(blankInvisibles(GRIN + VS16.repeat(3))).toBe(GRIN + VS16 + "  ");
    expect(stripInvisibleKeeping("1" + VS16 + VS16 + "\u20E3", (c) => c === VS16)).toBe(
      "1" + VS16 + "\u20E3",
    );
  });

  it("what writing needs stays: a red heart on fire, a keycap, a family, a Mongolian word with a selector", () => {
    const fire = "\u2764\uFE0F\u200D\u{1F525}";
    const keycap = "1\uFE0F\u20E3";
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const word = "\u1820\u180B\u1821\u1822";
    for (const s of [fire, keycap, family, word, HAN + IVS]) {
      expect(cleanMessageText(s)).toBe(s);
      expect(longestHiddenRun(s)).toBe(0);
    }
    expect(cleanVisibleText(fire)).toBe(fire);
    expect(cleanVisibleText(keycap)).toBe(keycap);
    expect(blankInvisibles(fire)).toBe(fire);
  });
});
