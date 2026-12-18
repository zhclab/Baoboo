// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ellipsize, noticeLine } from "../src/text.js";

describe("ellipsize", () => {
  it("returns a fitting text as is", () => {
    expect(ellipsize("abc", 3)).toBe("abc");
    expect(ellipsize("👍👍", 2)).toBe("👍👍");
  });
  it("cuts at whole graphemes with the ellipsis inside the limit", () => {
    expect(ellipsize("abcdef", 4)).toBe("abc…");
    const r = ellipsize("ab" + "👨‍👩‍👧‍👦".repeat(3), 5);
    expect(r).toBe("ab…");
    expect([...ellipsize("é".normalize("NFD").repeat(10), 4)].length).toBeLessThanOrEqual(4);
  });
  it("noticeLine: one line, trimmed, whitespace runs are one space", () => {
    expect(noticeLine("  hi  \n\n  there  x ", 50)).toBe("hi there x");
    expect(noticeLine("a  b", 50)).toBe("a b");
    expect(noticeLine("abc def" + " ".repeat(20) + "ghijk", 9)).toBe("abc def…");
  });
});
