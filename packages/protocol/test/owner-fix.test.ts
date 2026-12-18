// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_TRUTH_LINES } from "../src/index.js";

describe("owner delivery guidance works without chat access or the sender's identity", () => {
  it.each([
    ["failed.post_failed", "run baoboo doctor"],
    ["canceled.share_stopped", "share a conversation again with baoboo share"],
    ["not_delivered.did_not_start", "run baoboo doctor"],
    ["refused.queue_full", "run baoboo run"],
    ["refused.rule", "check the access settings on the AI's page"],
  ])("%s has a next step if the request cannot be found", (key, nextStep) => {
    const fix = ASK_TRUTH_LINES[key]?.fix;
    expect(fix).toMatch(/If (you can find the request|the request is visible)/);
    expect(fix).toContain(nextStep);
    expect(fix).not.toMatch(/ask the sender/i);
  });
});
