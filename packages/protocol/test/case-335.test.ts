// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  cleanName,
  cleanVisibleText,
  nameSearchLongEnough,
  parseBaobooId,
  parseUserCode,
  quoteName,
  stripInvisibleKeeping,
  stripUnsafeNameChars,
} from "../src/index.js";

describe("a Baoboo ID in any digits", () => {
  it.each([
    ["\uff11\uff12\uff13\uff14 \uff15\uff16\uff17\uff18", "12345678"],
    ["١٢٣٤ ٥٦٧٨", "12345678"],
    ["۱۲۳۴-۵۶۷۸", "12345678"],
    ["१२३४ ५६७८", "12345678"],
    ["\uff14\uff18\uff12\uff17\u3000\uff13\uff19\uff11\uff15", "48273915"],
  ])("%s", (typed, id) => expect(parseBaobooId(typed)).toBe(id));
  it("still refuses what is not an ID", () => {
    expect(parseBaobooId("\uff10\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18")).toBeNull();
    expect(parseBaobooId("\uff11\uff12\uff13")).toBeNull();
  });
});

describe("a pairing code in full-width letters", () => {
  it("reads like ASCII", () => {
    expect(parseUserCode("\uff22\uff2b\uff31\uff34\uff0d\uff17\uff2d\uff14\uff38")).toBe(
      "BKQT7M4X",
    );
    expect(parseUserCode("\uff22\uff2b\uff31\uff34\uff17\uff2d\uff14\uff38")).toBe("BKQT7M4X");
  });
});

describe("items 5, 6: joiners in names and in what the AI reads", () => {
  const persian = "می‌خواهم";
  const hindi = "क्‍ष";
  it("a name keeps the Persian half-space and the Indic joiner", () => {
    expect(cleanVisibleText(persian)).toBe(persian);
    expect(cleanVisibleText(hindi)).toBe(hindi);
  });
  it("a joiner next to a space, at an end, or between Latin letters is still removed", () => {
    expect(cleanVisibleText("‌می")).toBe("می");
    expect(cleanVisibleText("می‌")).toBe("می");
    expect(cleanVisibleText("a‌b")).toBe("ab");
    expect(cleanVisibleText("a ‌ b")).toBe("a b");
    expect(cleanVisibleText("می‌x")).toBe("میx");
  });
  it("the bidi marks, overrides and isolates still go", () => {
    expect(cleanVisibleText("a‎b‮c⁦d")).toBe("abcd");
  });
  it("one helper for every surface: delivery names, file names, the envelope's list", () => {
    expect(cleanName(persian)).toBe(persian);
    expect(stripUnsafeNameChars(`${persian}.txt`)).toBe(`${persian}.txt`);
    expect(stripUnsafeNameChars("a‌b.txt")).toBe("ab.txt");
    expect(stripInvisibleKeeping("❤️ 1️⃣ ‎x", (c) => /[️‎]/.test(c))).toBe("❤️ 1️⃣ x");
    expect(stripInvisibleKeeping("a️", (c) => c === "️")).toBe("a");
  });
  it("a family emoji keeps its joiners", () => {
    const fam = "👨‍👩‍👧";
    expect(cleanVisibleText(fam)).toBe(fam);
    expect(cleanName(fam)).toBe(fam);
  });
});

describe("name search minimum", () => {
  it("2 code points for Han, kana, Hangul; 3 otherwise", () => {
    expect(nameSearchLongEnough("\u738b\u82b3")).toBe(true);
    expect(nameSearchLongEnough("\u4f50\u85e4")).toBe(true);
    expect(nameSearchLongEnough("\uae40\ubbfc")).toBe(true);
    expect(nameSearchLongEnough("\u738b")).toBe(false);
    expect(nameSearchLongEnough("Zo")).toBe(false);
    expect(nameSearchLongEnough("Zoe")).toBe(true);
  });
});

describe("items 12, 20: names in delivery lines", () => {
  it("a long name is cut by whole characters, never inside an emoji or an accent", () => {
    const fam = "👨‍👩‍👧‍👦";
    const name = fam.repeat(7);
    const out = cleanName(name);
    expect(out).toBe(`${fam.repeat(5)}…`);
    const accents = "é".repeat(21);
    expect(cleanName(accents)).toBe(`${"é".repeat(20)}…`);
  });
  it("quoteName wraps the name in first-strong isolates; cleanName strips any a name carries", () => {
    expect(quoteName("مريم")).toBe('"⁨مريم⁩"');
    expect(cleanName("a⁨b⁩")).toBe("ab");
    expect(quoteName("a⁩⁨")).toBe('"⁨a⁩"');
  });
});
