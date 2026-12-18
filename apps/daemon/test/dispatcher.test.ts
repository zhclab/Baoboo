// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODEX_ASK_FOR_FRIENDS } from "../src/tasks/admission.js";

const src = readFileSync(new URL("../src/session-bind/dispatcher.ts", import.meta.url), "utf8");

describe("the Co-drive notices only suggest Ask where Ask can answer", () => {
  it("Codex Ask is off in this release (the premise of the wording)", () => {
    expect(CODEX_ASK_FOR_FRIENDS).toBe(false);
  });
  it("the owner gets a Codex recovery step and the friend's notice keeps the release limit", () => {
    expect(src).toContain(
      "The message didn't reach Codex. Close the shared conversation in Codex, then send a new message.",
    );
    expect(src).toContain("Friends can't ask through Codex in this version either.");
    expect(src).toMatch(/askInsteadWorks\(\)[\s\S]{0,40}\?/);
    expect(src).toMatch(/CODEX_ASK_FOR_FRIENDS\s*\n?\s*\?/);
  });
});
