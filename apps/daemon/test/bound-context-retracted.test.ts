// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { buildEnvelope } from "../src/session-bind/envelope.js";

describe("retracted line in the envelope", () => {
  it("says the message was taken back and carries no words of it", () => {
    const t = buildEnvelope({
      nonce: "n1",
      chatId: "c1",
      chatName: "G",
      fromName: "Bob",
      fromBaobooId: "10306254",
      role: "friend",
      mode: "collaborate",
      flagged: false,
      text: "hi",
      context: [
        {
          message_id: "m1",
          seq: 1,
          sender: { actor_id: "a1", type: "human", display_name: "", baoboo_id: "" },
          role: "friend",
          msg_type: "text",
          text: "A message you were shown earlier was removed by its sender. Do not rely on it.",
          created_at: "x",
          reread: true,
          retracted: true,
        },
      ],
    } as never);
    expect(t).toContain(
      "[earlier, taken back by its sender] A message you were shown earlier was removed",
    );
    expect(t).not.toContain("edited since you read it");
  });
});
