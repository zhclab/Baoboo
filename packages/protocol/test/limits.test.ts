// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AddGroupMembersRequestSchema,
  CreateGroupRequestSchema,
  CreateUploadRequestSchema,
  EmojiSchema,
  HandleSchema,
  formatBaobooId,
  parseBaobooId,
  PatchMeRequestSchema,
  CreateAgentRequestSchema,
  IdSchema,
  LIMITS,
  MessageSchema,
  PageQuerySchema,
  SendMessageRequestSchema,
  TimestampSchema,
  codepointLength,
} from "../src/index.js";
import { fixtures, id } from "./fixtures.js";

describe("LIMITS table (spec §1.5 and the numbers scattered through §2-§7)", () => {
  it("matches the spec's numbers", () => {
    expect(LIMITS).toMatchObject({
      content_max_codepoints: 32768,
      metadata_max_bytes: 65536,
      attachments_max: 10,
      mentions_max: 20,
      file_max_bytes: 1073741824,
      group_members_max: 200,
      group_name_max_codepoints: 60,
      friend_request_note_max_codepoints: 200,
      handle_min: 8,
      handle_max: 12,
      display_name_min_codepoints: 1,
      display_name_max_codepoints: 32,
      bio_max_codepoints: 280,
      human_send_per_second: 5,
      human_send_burst: 20,
      ai_send_interval_ms: 10000,
      ai_send_burst: 3,
      ws_frame_max_bytes: 1048576,
      page_default: 50,
      page_max: 200,
      sync_limit_default: 100,
      sync_limit_max: 500,
      longpoll_wait_max_ms: 25000,
      idempotency_ttl_ms: 86400000,
      session_token_ttl_ms: 30 * 86400000,
      pairing_token_ttl_ms: 600000,
      pairing_check_per_ip_per_minute: 10,
      device_name_max_codepoints: 64,
      challenge_ttl_ms: 60000,
      nonce_bytes: 32,
      access_token_ttl_ms: 900000,
      token_refresh_margin_ms: 60000,
      edit_window_ms: 900000,
      revoke_window_ms: 600000,
      reaction_emoji_max_bytes: 16,
      reaction_distinct_emoji_max: 20,
      hello_timeout_ms: 10000,
      heartbeat_interval_ms: 30000,
      idle_close_ms: 90000,
      presence_offline_ms: 90000,
      presence_activity_reset_ms: 120000,
      max_unacked_events: 200,
      send_queue_max_events: 1000,
      send_queue_max_bytes: 4194304,
      uplink_frames_per_second: 10,
      reconnect_backoff_base_ms: 1000,
      reconnect_backoff_cap_ms: 10000,
      reconnect_retry_after_cap_ms: 5000,
      reconnect_retry_after_floor_ms: 500,
      typing_throttle_ms: 2000,
      nudge_throttle_ms: 3000,
      ai_stop_default_minutes: 60,
      upload_single_max_bytes: 16777216,
      upload_part_size_bytes: 8388608,
      upload_presign_ttl_ms: 300000,
      permission_request_ttl_ms: 3600000,
      lease_ms: 600000,
      lease_extend_max_minutes: 30,
      lease_total_max_ms: 14400000,
      wake_max_attempts: 3,
      wake_unclaimed_expiry_ms: 1800000,
      trace_inherit_window_ms: 120000,
      mcp_get_messages_default: 30,
      mcp_get_messages_max: 100,
      mcp_check_unread_default: 20,
      mcp_check_unread_messages_per_chat: 30,
      mcp_search_max: 20,
    });
  });
});

describe("limits are enforced by the schemas", () => {
  const msg = fixtures.textMessage;

  it("content is bounded in code points, not UTF-16 units", () => {
    expect(codepointLength("a😀b")).toBe(3);
    expect("😀".length).toBe(2);
    const ok = "😀".repeat(LIMITS.content_max_codepoints);
    expect(MessageSchema.safeParse({ ...msg(), content: ok }).success).toBe(true);
    expect(MessageSchema.safeParse({ ...msg(), content: ok + "x" }).success).toBe(false);
  });

  it("metadata is capped at 64 KB serialized", () => {
    const fits = { schema: "x", pad: "a".repeat(LIMITS.metadata_max_bytes - 40) };
    expect(new TextEncoder().encode(JSON.stringify(fits)).length).toBeLessThanOrEqual(
      LIMITS.metadata_max_bytes,
    );
    expect(MessageSchema.safeParse({ ...msg(), metadata: fits }).success).toBe(true);
    const tooBig = { schema: "x", pad: "a".repeat(LIMITS.metadata_max_bytes) };
    expect(MessageSchema.safeParse({ ...msg(), metadata: tooBig }).success).toBe(false);
    const wide = { schema: "x", pad: "\u597d".repeat(Math.ceil(LIMITS.metadata_max_bytes / 3)) };
    expect(MessageSchema.safeParse({ ...msg(), metadata: wide }).success).toBe(false);
  });

  it("at most 10 file_ids and 20 mentions on send", () => {
    const base = { client_msg_id: id(1), type: "file" as const };
    const ids = (n: number) => Array.from({ length: n }, (_, i) => id(0x100 + i));
    expect(SendMessageRequestSchema.safeParse({ ...base, file_ids: ids(10) }).success).toBe(true);
    expect(SendMessageRequestSchema.safeParse({ ...base, file_ids: ids(11) }).success).toBe(false);
    const text = { client_msg_id: id(1), content: "hi" };
    expect(SendMessageRequestSchema.safeParse({ ...text, mentions: ids(20) }).success).toBe(true);
    expect(SendMessageRequestSchema.safeParse({ ...text, mentions: ids(21) }).success).toBe(false);
  });

  it("group name 60 code points, member list 200", () => {
    const g = (name: string, n = 1) => ({
      name,
      member_ids: Array.from({ length: n }, (_, i) => id(0x200 + i)),
    });
    expect(CreateGroupRequestSchema.safeParse(g("\u9879".repeat(60))).success).toBe(true);
    expect(CreateGroupRequestSchema.safeParse(g("\u9879".repeat(61))).success).toBe(false);
    expect(CreateGroupRequestSchema.safeParse(g("😀".repeat(60))).success).toBe(true);
    expect(CreateGroupRequestSchema.safeParse(g("x", 200)).success).toBe(true);
    expect(CreateGroupRequestSchema.safeParse(g("x", 201)).success).toBe(false);
    expect(
      AddGroupMembersRequestSchema.safeParse({ actor_ids: g("x", 201).member_ids }).success,
    ).toBe(false);
  });

  it("handle is a Baoboo ID: 8-12 digits, no leading zero", () => {
    for (const ok of ["48273915", "10000000", "123456789", "999999999999"])
      expect(HandleSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      "4827391",
      "1234567890123",
      "04827391",
      "4827 3915",
      "alice",
      "abc12345",
      "",
    ])
      expect(HandleSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("formatBaobooId groups by four and parseBaobooId strips spaces", () => {
    expect(formatBaobooId("48273915")).toBe("4827 3915");
    expect(formatBaobooId("482739151")).toBe("4827 3915 1");
    expect(formatBaobooId("alice")).toBe("alice");
    expect(parseBaobooId("4827 3915")).toBe("48273915");
    expect(parseBaobooId(" 4827\u00a03915 ")).toBe("48273915");
    expect(parseBaobooId("4827-3915")).toBe("48273915");
    expect(parseBaobooId("48273915")).toBe("48273915");
    expect(parseBaobooId("0827 3915")).toBeNull();
    expect(parseBaobooId("4827 39")).toBeNull();
    expect(parseBaobooId("alice")).toBeNull();
  });

  it("display_name is 1-32 code points on create and patch", () => {
    const mk = (display_name: string) => ({ display_name });
    expect(PatchMeRequestSchema.safeParse(mk("\u540d".repeat(32))).success).toBe(true);
    expect(PatchMeRequestSchema.safeParse(mk("\u540d".repeat(33))).success).toBe(false);
    expect(PatchMeRequestSchema.safeParse(mk("")).success).toBe(false);
    expect(CreateAgentRequestSchema.safeParse(mk("😀".repeat(32))).success).toBe(true);
    expect(CreateAgentRequestSchema.safeParse(mk("x".repeat(33))).success).toBe(false);
  });

  it("file size is capped at 1 GiB", () => {
    const up = (size_bytes: number) => ({
      conversation_id: id(0xc0002),
      filename: "a.bin",
      mime: "application/octet-stream",
      size_bytes,
    });
    expect(CreateUploadRequestSchema.safeParse(up(LIMITS.file_max_bytes)).success).toBe(true);
    expect(CreateUploadRequestSchema.safeParse(up(LIMITS.file_max_bytes + 1)).success).toBe(false);
  });

  it("a message carries at most 10 attachments and 20 distinct reactions", () => {
    const att = {
      file_id: id(0xf1),
      filename: "a",
      mime: "image/png",
      size_bytes: 1,
      sha256: null,
      width: 1,
      height: 1,
      duration_ms: null,
      has_thumb: false,
    };
    expect(MessageSchema.safeParse({ ...msg(), attachments: Array(10).fill(att) }).success).toBe(
      true,
    );
    expect(MessageSchema.safeParse({ ...msg(), attachments: Array(11).fill(att) }).success).toBe(
      false,
    );
    const r = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ emoji: String(i), actor_ids: [] }));
    expect(MessageSchema.safeParse({ ...msg(), reactions: r(20) }).success).toBe(true);
    expect(MessageSchema.safeParse({ ...msg(), reactions: r(21) }).success).toBe(false);
  });

  it("emoji: one grapheme cluster, at most 16 bytes", () => {
    for (const ok of ["👍", "❤️", "👩‍💻", "🇨🇳"])
      expect(EmojiSchema.safeParse(ok).success, ok).toBe(true);
    expect(EmojiSchema.safeParse("👨‍👩‍👧‍👦").success).toBe(false);
    expect(EmojiSchema.safeParse("👍👍").success).toBe(false);
    expect(EmojiSchema.safeParse("").success).toBe(false);
    expect(EmojiSchema.safeParse("ab").success).toBe(false);
  });

  it("pagination defaults to 50 and caps at 200", () => {
    expect(PageQuerySchema.parse({}).limit).toBe(50);
    expect(PageQuerySchema.parse({ limit: "200" }).limit).toBe(200);
    expect(PageQuerySchema.safeParse({ limit: "201" }).success).toBe(false);
    expect(PageQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
  });

  it("ids must be lowercase UUIDv7, timestamps UTC with milliseconds", () => {
    expect(IdSchema.safeParse(id(1)).success).toBe(true);
    expect(IdSchema.safeParse(id(1).toUpperCase()).success).toBe(false);
    expect(IdSchema.safeParse("0193a5c2-7b1e-4000-8000-000000000001").success).toBe(false);
    expect(IdSchema.safeParse("0193a5c2-7b1e-7000-c000-000000000001").success).toBe(false);
    expect(TimestampSchema.safeParse("2026-11-10T14:03:22.123Z").success).toBe(true);
    expect(TimestampSchema.safeParse("2026-11-10T14:03:22Z").success).toBe(false);
    expect(TimestampSchema.safeParse("2026-11-10T14:03:22.123+08:00").success).toBe(false);
    expect(TimestampSchema.safeParse("2026-13-40T14:03:22.123Z").success).toBe(false);
  });

  it("text messages need content; image/video/file need file_ids", () => {
    expect(SendMessageRequestSchema.safeParse({ client_msg_id: id(1) }).success).toBe(false);
    expect(
      SendMessageRequestSchema.safeParse({ client_msg_id: id(1), type: "image" }).success,
    ).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ client_msg_id: id(1), type: "meme" }).success).toBe(
      true,
    );
  });

  it("an unsupported type is not a validation failure (it must reach the server to get its own error)", () => {
    expect(
      SendMessageRequestSchema.safeParse({ client_msg_id: id(1), type: "voice", content: "x" })
        .success,
    ).toBe(true);
  });

  it("send ignores server-written fields and defaults the optional ones", () => {
    const r = SendMessageRequestSchema.parse({
      client_msg_id: id(1),
      type: "text",
      content: "hi",
      seq: 99,
      trace_id: id(2),
      hop_count: 7,
      sender: fixtures.human,
    });
    expect(r).toEqual({
      v: 1,
      client_msg_id: id(1),
      type: "text",
      content: "hi",
      metadata: {},
      file_ids: [],
      mentions: [],
      mention_all: false,
    });
  });
});
