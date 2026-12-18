// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { askTruthExact, fillName } from "@baoboo/protocol";
import { deliverySentence } from "../src/mcp/delivery-text.js";

describe("canceled/legacy_cutoff for a sending AI", () => {
  it("is the table's asker line", () => {
    const s = deliverySentence({ state: "canceled", reason: "legacy_cutoff" }, '"Rex"');
    expect(s).toBe(fillName(askTruthExact("canceled", "legacy_cutoff")!.asker, '"Rex"'));
    expect(s).toBe(
      '"Rex" is not answering questions right now. Write a new message when "Rex" is answering again.',
    );
    expect(s).not.toMatch(/withdr/i);
  });
});
