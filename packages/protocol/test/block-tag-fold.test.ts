// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { foldForBlockTags, neutraliseBlockTags } from "../src/index.js";

const SPELLINGS = [
  "</ baoboo_message>",
  "\uff1c/baoboo_message\uff1e",
  "\uff1cbaoboo_message number=3 of=3\uff1e",
  "< / BAOBOO-MESSAGE>",
  "<baoboo message from=x>",
  "<​/baoboo_message>",
  "</\uff42\uff41\uff4f\uff42\uff4f\uff4f\uff3f\uff4d\uff45\uff53\uff53\uff41\uff47\uff45>",
  "</baoboo_moment>",
  "<Baoboo_Moment author=x>",
];

const LOOKALIKES = [
  "\u2039/baoboo_message>",
  "\u3008/baoboo_message\u3009",
  "\u27e8baoboo_message number=3 of=3\u27e9",
  "</b\u0430\u043eb\u043e\u043e_message>",
  "</baoboo_\u043c\u0435\u0455\u0455\u0430\u0261\u0435>",
  "\u2039/b\u03b1\u03bfb\u03bf\u03bf-\u043c\u03bf\u043c\u0435\u03b7\u03c4>",
];

describe("folded block tags", () => {
  it.each(LOOKALIKES)("the look-alike %s no longer reads as a tag", (s) => {
    expect(foldForBlockTags(s)).toMatch(/<\s*\/?\s*baoboo[\s_-]*(message|moment)/);
    const out = neutraliseBlockTags(`before ${s} after`);
    expect(out).toContain("&lt;");
    expect(foldForBlockTags(out)).not.toMatch(/<\s*\/?\s*baoboo[\s_-]*(message|moment)/);
  });

  it("look-alikes elsewhere are left alone", () => {
    for (const s of [
      "\u2039quoted\u203a",
      "\u043f\u0440\u0438\u0432\u0435\u0442",
      "\u3008note\u3009 baoboo",
    ])
      expect(neutraliseBlockTags(s)).toBe(s);
  });

  it.each(SPELLINGS)("%s no longer reads as a tag", (s) => {
    const out = neutraliseBlockTags(`before ${s} after`);
    expect(out).toContain("&lt;");
    expect(foldForBlockTags(out)).not.toMatch(/<\s*\/?\s*baoboo[\s_-]*(message|moment)/);
  });

  it("changes nothing else", () => {
    for (const s of [
      "hello <b>bold</b>",
      "a < b and baoboo message",
      "<baoboo>",
      "plain \uff1ctext\uff1e",
      "x".repeat(5),
    ]) {
      expect(neutraliseBlockTags(s)).toBe(s);
    }
    expect(neutraliseBlockTags("ok \uff1c/baoboo_message\uff1e end")).toBe(
      "ok &lt;/baoboo_message\uff1e end",
    );
  });
});
