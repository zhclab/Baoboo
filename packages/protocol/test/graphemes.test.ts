// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { countGraphemes, countGraphemesApprox, EmojiSchema } from "../src/messages.js";

const SAMPLES = [
  "👍",
  "❤️",
  "😂",
  "🎉",
  "👍🏽",
  "👨‍👩‍👧‍👦",
  "🏳️‍🌈",
  "🇺🇸",
  "1️⃣",
  "é",
  "é",
  "👍👍",
  "🇺🇸🇩🇪",
  "ab",
  "",
  "\u0939\u093f",
  "\u0e01\u0e31",
  "\u0628\u064e",
  "\u05e9\u05c1",
  "a\u1dc4",
];

describe("grapheme counting without Intl.Segmenter", () => {
  it("one counter: the reaction check and the text cuts count the same way", async () => {
    const { graphemeLength, fallbackGraphemes } = await import("../src/text.js");
    for (const s of SAMPLES) {
      expect(countGraphemes(s), JSON.stringify(s)).toBe(graphemeLength(s));
      expect(countGraphemesApprox(s), JSON.stringify(s)).toBe([...fallbackGraphemes(s)].length);
    }
  });
  it("agrees with the real segmenter on common emoji and text", () => {
    for (const s of SAMPLES)
      expect(countGraphemesApprox(s), JSON.stringify(s)).toBe(countGraphemes(s));
  });
  it("the reaction schema still accepts one emoji and refuses two", () => {
    expect(EmojiSchema.safeParse("👍🏽").success).toBe(true);
    expect(EmojiSchema.safeParse("👍👍").success).toBe(false);
    expect(EmojiSchema.safeParse("").success).toBe(false);
  });
});
