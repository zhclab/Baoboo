// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { askTruthLine } from "@baoboo/protocol";
import { deliverySentence } from "../src/mcp/delivery-text.js";

describe("shared delivery sentences", () => {
  it("owner_terms: the sending AI is told whom to ask, not to try again later", () => {
    const t = deliverySentence({ state: "refused", reason: "owner_terms" }, '"Pip"');
    expect(t).toContain(
      `"Pip" couldn't answer because its owner needed to act in Baoboo. Ask its owner if it can answer now.`,
    );
    expect(t).not.toMatch(/try again later|send it again/i);
  });
  it("waiting_for_computer: offline, waiting, check the status; no promise it will start", () => {
    const want =
      "Baoboo on {name}'s computer can't be reached right now, so Baoboo is holding your message for it. No need to send it again yet; if it runs out of time, this chat says so.";
    expect(askTruthLine("waiting_for_computer", null)!.asker).toBe(want);
    expect(deliverySentence({ state: "waiting_for_computer", reason: null }, '"Pip"')).toBe(
      `At this update, Baoboo was waiting for "Pip"'s computer to connect, so the request had not started. Check the chat for a newer update before sending it again.`,
    );
  });
});
