// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  codepointLength,
  cutCodepoints,
  cutUtf8Bytes,
  firstGrapheme,
  graphemeLength,
  graphemes,
} from "../src/index.js";

const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u;

describe("text helpers", () => {
  it("a 59-letter name plus an emoji cut at 60 keeps the emoji whole or drops it, never half of it", () => {
    const name = "a".repeat(59) + "🎉";
    expect(name.slice(0, 60)).toMatch(/\ud83c$/);
    expect(cutCodepoints(name, 60)).toBe(name);
    const longer = "a".repeat(59) + "🎉🎉";
    expect(cutCodepoints(longer, 60)).toBe(name);
    expect(lone.test(cutCodepoints(longer, 60))).toBe(false);
  });

  it("never splits a family emoji, a flag or a combining accent", () => {
    const family = "👨\u200d👩\u200d👧\u200d👦";
    expect(cutCodepoints("ab" + family, 5)).toBe("ab");
    expect(cutCodepoints("ab" + family, 9)).toBe("ab" + family);
    expect(cutCodepoints("x🇯🇵", 2)).toBe("x");
    expect(cutCodepoints("Cafe\u0301", 4)).toBe("Caf");
    expect(cutCodepoints("Cafe\u0301", 5)).toBe("Cafe\u0301");
  });

  it("counts the same as the server's limit (code points), so 32 family emoji... fit 32 code points only by whole ones", () => {
    const four = "👨\u200d👩\u200d👧\u200d👦".repeat(4);
    expect(four.length).toBeGreaterThan(32);
    expect(codepointLength(four)).toBeLessThanOrEqual(32);
    expect(cutCodepoints(four, 32)).toBe(four);
  });

  it("first grapheme: a whole accent, a whole flag", () => {
    expect(firstGrapheme("e\u0301clair")).toBe("e\u0301");
    expect(firstGrapheme("🇯🇵Tokyo")).toBe("🇯🇵");
    expect(firstGrapheme("\u5f20\u4f1f")).toBe("\u5f20");
    expect(firstGrapheme("")).toBe("");
    expect(graphemeLength("👨\u200d👩\u200d👧\u200d👦🇯🇵e\u0301")).toBe(3);
  });

  it("a cut by UTF-8 bytes keeps whole graphemes", () => {
    const s = "e\u0301".repeat(100);
    const out = cutUtf8Bytes(s, 255);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(255);
    expect(out).toBe("e\u0301".repeat(85));
    expect(cutUtf8Bytes("e\u0301".repeat(100), 4)).toBe("e\u0301");
  });

  it("one grapheme larger than the bound is cut by code points instead of vanishing", () => {
    const zalgo = "a" + "\u0301".repeat(50);
    expect(cutCodepoints(zalgo, 10)).toBe("a" + "\u0301".repeat(9));
  });

  it("graphemes() splits by what a reader sees", () => {
    expect([...graphemes("a🇯🇵b")]).toEqual(["a", "🇯🇵", "b"]);
  });
});

describe("graphemes without Intl.Segmenter (older Hermes)", () => {
  it("keeps accents, flags, skin tones and joined emoji whole", async () => {
    const { fallbackGraphemes } = await import("../src/text.js");
    expect([...fallbackGraphemes("e\u0301x🇯🇵🇫🇷👍🏽👨\u200d👩\u200d👧z")]).toEqual([
      "e\u0301",
      "x",
      "🇯🇵",
      "🇫🇷",
      "👍🏽",
      "👨\u200d👩\u200d👧",
      "z",
    ]);
  });
});

describe("the status detail counts like the server cuts (pin: zod 4 `.max` counts code points)", () => {
  it("120 emoji (240 UTF-16 units) is a valid detail", async () => {
    const { AiStatusPayloadSchema, AI_STATUS_DETAIL_MAX } = await import("../src/index.js");
    const detail = "🎉".repeat(AI_STATUS_DETAIL_MAX);
    const ok = AiStatusPayloadSchema.shape.detail.safeParse(detail);
    expect(ok.success).toBe(true);
    expect(AiStatusPayloadSchema.shape.detail.safeParse(detail + "x").success).toBe(false);
  });
});

describe("a bound smaller than one emoji never gives half of it", () => {
  it("a flag, a family or a skin tone that does not fit is left out whole", () => {
    expect(cutCodepoints("\u{1f1ef}\u{1f1f5}", 1)).toBe("");
    expect(cutCodepoints("\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}", 3)).toBe("");
    expect(cutCodepoints("\u{1f44d}\u{1f3fd}", 1)).toBe("");
    expect(cutUtf8Bytes("\u{1f1ef}\u{1f1f5}", 4)).toBe("");
  });
  it("a letter under a pile of marks keeps the letter and the marks that fit", () => {
    expect(cutCodepoints("a" + "\u0301".repeat(50), 10)).toBe("a" + "\u0301".repeat(9));
  });
});
