// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { audienceRowLine } from "../src/commands/access.js";
import { noteAudienceGroup, noteAudienceGroups } from "../src/session-bind/grants-content.js";

const GROUP = {
  audience_id: "0193a5c2-7b1e-7000-8000-000000000003",
  kind: "group" as const,
  conversation_id: "0193a5c2-7b1e-7000-8000-000000000002",
  shown_name: "Project chat",
  rev: 1,
};

describe("the Everyone line on the computer", () => {
  it("`baoboo access` says it plainly for a group row, and not for friends", () => {
    const line = audienceRowLine(GROUP);
    expect(line).toContain('Everyone in "Project chat" \u00b7 Ask.');
    expect(line).toContain("Someone you don't know");
    expect(line).toContain("can't spot every secret");
    expect(line).toContain("baoboo access stop-group");
    expect(/\b(safe|bind|roster|daemon|wake)\b/i.test(line)).toBe(false);
    expect(audienceRowLine({ kind: "friends" })).not.toContain("Someone you don't know");
  });
  it("the confirm window notes carry the same sentence", () => {
    expect(noteAudienceGroup("Project chat", "Pip")).toContain("Someone you don't know");
    expect(noteAudienceGroup("Project chat", "Pip")).toContain(
      "from the project files Pip can read",
    );
    expect(noteAudienceGroups("Pip")).toContain("can't spot every secret");
  });
});
