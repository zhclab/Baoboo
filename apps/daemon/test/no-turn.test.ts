// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => fs.readFileSync(path.join(__dirname, "..", "src", p), "utf8");

describe("owner-visible lines do not say 'turn'", () => {
  const banned: Array<[string, RegExp]> = [
    [
      "session-bind/dispatcher.ts",
      /friend's turn (is|used)|A turn for |a turn ran with|discuss-only friend's turn|two different last turns/,
    ],
    ["adapters/self-test.ts", /first test turn|second turn|first turn's code word/],
  ];
  for (const [file, re] of banned) {
    it(`${file} has none of the old wording`, () => {
      expect(src(file)).not.toMatch(re);
    });
  }
  it("the replacements are present", () => {
    expect(src("session-bind/dispatcher.ts")).toContain("An answer for ");
    expect(src("adapters/self-test.ts")).toContain("first test message");
  });
});
