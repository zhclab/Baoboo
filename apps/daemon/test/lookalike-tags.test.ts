// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { foldForBlockTags } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { LOOKALIKES } from "../src/session-bind/secrets.js";

describe("one look-alike list for block tags", () => {
  it("every look-alike of a letter of baoboo / message / moment / profile folds to that letter", () => {
    const letters = new Set("baoboomessagemomentprofile");
    const missing = Object.entries(LOOKALIKES)
      .filter(([, latin]) => letters.has(latin.toLowerCase()))
      .filter(([c, latin]) => foldForBlockTags(c) !== latin.toLowerCase())
      .map(([c, latin]) => `U+${c.codePointAt(0)!.toString(16).toUpperCase()} -> ${latin}`);
    expect(missing).toEqual([]);
  });
});
