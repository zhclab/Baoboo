// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const id = (n: number): string =>
  `0193a5c2-7b1e-7000-8000-${n.toString(16).padStart(12, "0")}`;

const human = {
  id: id(0xb001),
  type: "human" as const,
  handle: "bob",
  display_name: "Bob",
  avatar_file_id: null,
  owner_actor_id: null,
};

export const fixtures = {
  human,
  textMessage() {
    return {
      v: 1 as const,
      id: id(0xf00001),
      conversation_id: id(0xc0002),
      seq: 42,
      client_msg_id: id(0xa10001),
      sender: human,
      type: "text",
      content: "@alice_claude \u5e2e\u6211\u770b\u770b\u8fd9\u4e2a\u8865\u4e01",
      metadata: {},
      attachments: [],
      mentions: [id(0xa002)],
      mention_all: false,
      reply_to: null,
      trace_id: id(0x70001),
      hop_count: 0,
      origin: null,
      reactions: [],
      injection_score: null,
      created_at: "2026-11-10T14:03:22.123Z",
      edited_at: null,
      revoked_at: null,
    };
  },
};
