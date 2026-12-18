// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { undoText } from "../src/commands/connect.js";

describe("the undo step after a replaced entry", () => {
  it("with a backup that exists, names it", () => {
    expect(
      undoText({ file: "/h/.claude.json", replaced: true, backup: "/h/.claude.json.bak" }),
    ).toBe(
      "This run replaced the Baoboo entry in /h/.claude.json. To undo it, restore that entry from /h/.claude.json.bak.",
    );
  });
  it("with no verified backup, says so and gives a contact, not a guess", () => {
    const t = undoText({ file: "/h/.claude.json", replaced: true });
    expect(t).toContain(
      "Baoboo couldn't verify the backup for /h/.claude.json. Contact info@heybaoboo.com before editing the entry.",
    );
    expect(t).not.toContain("Check that entry");
    expect(t).not.toContain("no saved copy");
  });
  it("an added entry still says to remove only that entry", () => {
    expect(undoText({ file: "/h/x.toml", replaced: false })).toBe(
      "This run added a Baoboo entry to /h/x.toml. To undo it, remove only that entry.",
    );
  });
});
