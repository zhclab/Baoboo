// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { SETUP_BY_TOKEN } from "@baoboo/protocol";
import { claudeDoesNotRun } from "../src/commands/setup.js";

const STEP = "Once Claude Code starts, run this command to finish setup:\n  baoboo setup";
describe("Claude Code did not start", () => {
  it("setup names `baoboo setup`, with and without a command that was tried", () => {
    for (const t of [claudeDoesNotRun(), claudeDoesNotRun("claude --version")]) {
      expect(t).toContain(STEP);
      expect(t).not.toContain("original setup command");
    }
  });
  it("the pairing text does the same", () => {
    for (const t of [
      SETUP_BY_TOKEN.claudeWontStart(),
      SETUP_BY_TOKEN.claudeWontStart("claude -v"),
    ]) {
      expect(t).toContain(STEP);
      expect(t).not.toContain("original setup command");
    }
  });
});
