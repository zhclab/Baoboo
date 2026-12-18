// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_TRUTH_LINES } from "../src/delivery/ask-truth.js";

const UNTRUE = [
  /within minutes/i,
  /within a day/i,
  /check passes/i,
  /checks it on that computer/i,
  /its check/i,
  /finished checking/i,
];
describe("held version texts promise only what exists", () => {
  it("the shared reason lines for host_unchecked", () => {
    const lines = ASK_TRUTH_LINES["refused.host_unchecked"];
    const all = JSON.stringify(lines);
    for (const re of UNTRUE) expect(all).not.toMatch(re);
    expect(lines?.fix).toBe(
      "Keep Baoboo running on the AI's computer and check its page again for the current status.",
    );
  });
});
