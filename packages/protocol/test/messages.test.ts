// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  MESSAGE_UPDATE_CHANGES,
  MessageMetadataSchema,
  MessageSchema,
  MessageUpdateChangeSchema,
} from "../src/index.js";

const ID = "0193a5c2-7b1e-7000-8000-0000000000a1";
const base = {
  v: 1,
  id: ID,
  conversation_id: ID,
  seq: 1,
  client_msg_id: ID,
  sender: { id: ID, type: "agent", display_name: "A", handle: "a", avatar_file_id: null },
  type: "text",
  content: "hi",
  metadata: {},
  attachments: [],
  mentions: [],
  mention_all: false,
  reply_to: ID,
  trace_id: null,
  hop_count: 0,
  created_at: "2026-12-10T10:00:00.000Z",
  edited_at: null,
  revoked_at: null,
  reactions: [],
  injection_score: null,
};

describe("protocol", () => {
  it("MessageSchema accepts and omits reply_to_edited_after", () => {
    const a = MessageSchema.safeParse({ ...base, reply_to_edited_after: true });
    const b = MessageSchema.safeParse(base);
    expect(a.success, JSON.stringify(a.error?.issues)).toBe(true);
    expect(b.success, JSON.stringify(b.error?.issues)).toBe(true);
    if (a.success) expect(a.data.reply_to_edited_after).toBe(true);
  });
  it("the answer note's metadata passes, and answer_note is a known update change", () => {
    expect(
      MessageMetadataSchema.safeParse({
        schema: "baoboo/answer-note@1",
        answers_removed_question: true,
      }).success,
    ).toBe(true);
    expect(MESSAGE_UPDATE_CHANGES).toContain("answer_note");
    expect(MessageUpdateChangeSchema.parse("answer_note")).toBe("answer_note");
  });
});
