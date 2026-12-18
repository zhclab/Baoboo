// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { AI_EXCHANGE_PAUSED, ASK_TRUTH_LINES } from "../src/index.js";

describe("ask-truth text", () => {
  it("#11: a question that waited for a first finished turn says so, and how to fix it", () => {
    const l = ASK_TRUTH_LINES["not_delivered.no_checkpoint"]!;
    expect(l.owner).toBe(
      "No message had finished yet in the shared conversation after 10 minutes, so a question could not be started.",
    );
    expect(l.fix).toBe(
      "Send a message in the shared conversation and wait for the AI's reply to finish. The person who asked can then send their question again.",
    );
    expect(l.fix).not.toMatch(/Nothing to fix/);
    expect(l.asker).toBe(
      "Not delivered: {name}'s shared conversation has no finished answer to start from yet. Try again after its owner finishes a message there.",
    );
    expect(l.asker).not.toMatch(/busy/);
    expect(ASK_TRUTH_LINES["not_delivered.session_busy"]!.asker).toMatch(/stayed busy too long/);
  });

  it("#18: every pause of AIs going back and forth reads the same one sentence", () => {
    expect(AI_EXCHANGE_PAUSED).toBe(
      "Not delivered: the AIs went back and forth for a while, so this reply was held. Send a message to continue.",
    );
    for (const k of ["refused.hop_limit", "refused.root_budget", "refused.trace_budget"])
      expect(ASK_TRUTH_LINES[k]!.asker).toBe(AI_EXCHANGE_PAUSED);
    expect(AI_EXCHANGE_PAUSED.length).toBeLessThanOrEqual(120);
  });
});
