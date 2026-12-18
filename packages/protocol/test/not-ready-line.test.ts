// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_TRUTH_LINES, askTruthExact, askTruthLine } from "../src/delivery/ask-truth.js";

describe("canceled/legacy_cutoff", () => {
  it("has a row of its own", () => {
    const row = askTruthExact("canceled", "legacy_cutoff");
    expect(row).toBeDefined();
    expect(askTruthLine("canceled", "legacy_cutoff")).toBe(row);
    expect(ASK_TRUTH_LINES["canceled.legacy_cutoff"]).toBe(row);
  });

  it("the asker reads the design's refused-unavailable sentence, never 'withdrawn' or how to fix the owner's setup", () => {
    const row = askTruthExact("canceled", "legacy_cutoff")!;
    expect(row.asker).toBe(
      "{name} is not answering questions right now. Write a new message when {name} is answering again.",
    );
    expect(row.asker).not.toMatch(/withdr|update|shar|computer/i);
  });

  it("the owner reads the update/share line and the one thing to do", () => {
    const row = askTruthExact("canceled", "legacy_cutoff")!;
    expect(row.owner).toMatch(
      /If Baoboo there is an older version, install it again there; if it's up to date, run baoboo access there to see why\./,
    );
    expect(row.owner).toMatch(/install it again there/);
    expect(row.owner).toMatch(/“Who can ask”/);
    expect(row.owner).not.toMatch(/withdr/i);
    expect(row.fix).toMatch(/Install Baoboo again on that computer/);
    expect(row.fix).toMatch(/run baoboo access there to see why \(baoboo share turns sharing on\)/);
    expect(`${row.owner} ${row.fix}`).not.toMatch(/\b(wake|woken|daemon|bind|binding|roster)\b/i);
  });
});
