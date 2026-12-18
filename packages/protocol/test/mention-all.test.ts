// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { textMentionsAll } from "../src/index.js";

describe("textMentionsAll", () => {
  it("is true for @all as its own word", () => {
    expect(textMentionsAll("@all")).toBe(true);
    expect(textMentionsAll("@all what do you think?")).toBe(true);
    expect(textMentionsAll("hello @All, lunch?")).toBe(true);
    expect(textMentionsAll("line one\n@all")).toBe(true);
    expect(textMentionsAll("@all, ready")).toBe(true);
  });
  it("is false for other words, addresses and empty text", () => {
    expect(textMentionsAll("@allison hi")).toBe(false);
    expect(textMentionsAll("not a mention: x@all")).toBe(false);
    expect(textMentionsAll("all of you")).toBe(false);
    expect(textMentionsAll("")).toBe(false);
    expect(textMentionsAll(null)).toBe(false);
    expect(textMentionsAll(undefined)).toBe(false);
  });
});
