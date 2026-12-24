// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { toAsciiDigits } from "./text.js";
import {
  RECONNECT_BACKOFF_BASE_MS,
  RECONNECT_BACKOFF_CAP_MS,
  RECONNECT_RETRY_AFTER_CAP_MS,
  RECONNECT_RETRY_AFTER_FLOOR_MS,
} from "./reconnect.js";

export const PROTOCOL_VERSION = 1 as const;

export const LIMITS = {
  content_max_codepoints: 32_768,
  metadata_max_bytes: 64 * 1024,
  attachments_max: 10,
  mentions_max: 20,
  file_max_bytes: 1024 ** 3,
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
  ai_send_interval_ms: 10_000,
  ai_send_burst: 3,
  ws_frame_max_bytes: 1024 * 1024,
  page_default: 50,
  page_max: 200,
  idempotency_ttl_ms: 24 * 3600 * 1000,
  session_token_ttl_ms: 30 * 24 * 3600 * 1000,
  pairing_token_ttl_ms: 10 * 60 * 1000,
  pairing_token_bits: 128,
  pairing_token_chars: 26,
  pairing_check_per_ip_per_minute: 10,
  device_name_max_codepoints: 64,
  public_key_bytes: 32,
  signature_bytes: 64,
  nonce_bytes: 32,
  challenge_ttl_ms: 60_000,
  access_token_ttl_ms: 15 * 60 * 1000,
  token_refresh_margin_ms: 60_000,
  device_confirm_poll_interval_ms: 3000,
  device_confirm_poll_max_ms: 10 * 60 * 1000,
  fingerprint_bytes: 16,
  edit_window_ms: 15 * 60 * 1000,
  revoke_window_ms: 10 * 60 * 1000,
  reaction_emoji_max_bytes: 16,
  reaction_distinct_emoji_max: 20,
  hello_timeout_ms: 10_000,
  heartbeat_interval_ms: 30_000,
  idle_close_ms: 90_000,
  presence_offline_ms: 90_000,
  presence_activity_reset_ms: 120_000,
  max_unacked_events: 200,
  send_queue_max_events: 1000,
  send_queue_max_bytes: 4 * 1024 * 1024,
  uplink_frames_per_second: 10,
  ack_max_interval_ms: 1000,
  ack_max_events: 50,
  reconnect_backoff_base_ms: RECONNECT_BACKOFF_BASE_MS,
  reconnect_backoff_cap_ms: RECONNECT_BACKOFF_CAP_MS,
  reconnect_retry_after_cap_ms: RECONNECT_RETRY_AFTER_CAP_MS,
  reconnect_retry_after_floor_ms: RECONNECT_RETRY_AFTER_FLOOR_MS,
  typing_throttle_ms: 2000,
  typing_display_ms: 5000,
  nudge_throttle_ms: 3000,
  longpoll_wait_max_ms: 25_000,
  inbox_cursor_retention_ms: 30 * 24 * 3600 * 1000,
  sync_limit_default: 100,
  sync_limit_max: 500,
  actor_search_max: 20,
  actor_search_prefix_min: 3,
  friend_request_cooldown_ms: 7 * 24 * 3600 * 1000,
  friend_request_expiry_ms: 7 * 24 * 3600 * 1000,
  ai_stop_default_minutes: 60,
  upload_single_max_bytes: 16 * 1024 * 1024,
  upload_part_size_bytes: 8 * 1024 * 1024,
  upload_presign_ttl_ms: 5 * 60 * 1000,
  upload_unreferenced_cleanup_ms: 24 * 3600 * 1000,
  permission_request_ttl_ms: 60 * 60 * 1000,
  mcp_search_max: 20,
  mcp_check_unread_default: 20,
  mcp_check_unread_messages_per_chat: 30,
  mcp_get_messages_default: 30,
  mcp_get_messages_max: 100,
  lease_ms: 10 * 60 * 1000,
  lease_extend_default_minutes: 10,
  lease_extend_max_minutes: 30,
  lease_total_max_ms: 4 * 3600 * 1000,
  wake_max_attempts: 3,
  wake_unclaimed_expiry_ms: 30 * 60 * 1000,
  trace_inherit_window_ms: 120_000,
  context_hint_default_messages: 30,
} as const;


export const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const HANDLE_RE = /^[1-9][0-9]{7,11}$/;
export const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

export function tolerantEnum<const T extends readonly [string, ...string[]]>(values: T) {
  return z.union([z.enum(values), z.string().transform((): "unknown" => "unknown")]);
}

export const IdSchema = z.string().regex(UUID_V7_RE, "expected a lowercase UUIDv7");
export type Id = z.infer<typeof IdSchema>;

export const ERASED_PERSON_ID: Id = "00000000-0000-7000-8000-000000000000";

export const ClientMsgIdSchema = IdSchema;

export const TimestampSchema = z
  .string()
  .regex(TIMESTAMP_RE, "expected ISO-8601 UTC with milliseconds, e.g. 2026-11-10T14:03:22.123Z")
  .refine((s) => !Number.isNaN(Date.parse(s)), "not a real date");
export type Timestamp = z.infer<typeof TimestampSchema>;

export const HandleSchema = z
  .string()
  .regex(HANDLE_RE, "expected a Baoboo ID (8-12 digits, no leading 0)");
export const LegacyHandleSchema = z.string().regex(/^[a-z0-9_]{3,32}$/);
export const BaobooIdSchema = HandleSchema;

export function formatBaobooId(id: string): string {
  if (!HANDLE_RE.test(id)) return id;
  return id.replace(/(\d{4})(?=\d)/g, "$1 ");
}

export function parseBaobooId(input: string): string | null {
  const s = toAsciiDigits(input.normalize("NFKC")).replace(/[\s\u00a0\u202f-]+/g, "");
  return HANDLE_RE.test(s) ? s : null;
}

export function codepointLength(s: string): number {
  let n = 0;
  for (const _ of s) n++; // eslint-disable-line @typescript-eslint/no-unused-vars
  return n;
}

export function utf8ByteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

export function cpString(opts: { min?: number; max?: number } = {}) {
  const { min, max } = opts;
  return z.string().refine(
    (s) => {
      const n = codepointLength(s);
      return (min === undefined || n >= min) && (max === undefined || n <= max);
    },
    {
      message:
        max === undefined
          ? `Use at least ${min ?? 0} characters.`
          : `Use ${min ?? 0} to ${max} characters.`,
    },
  );
}

export const NonNegIntSchema = z.int().min(0);
export const SeqSchema = z.int().min(1);

export const Base64UrlSchema = z.string().regex(BASE64URL_RE, "expected base64url without padding");

export const Sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "expected 64 lowercase hex chars");

export const RequestVersion = z.literal(PROTOCOL_VERSION).default(PROTOCOL_VERSION);
export const ResponseVersion = z.literal(PROTOCOL_VERSION);

export function requestObject<T extends z.ZodRawShape>(shape: T) {
  return z.object({ v: RequestVersion, ...shape });
}
export function responseObject<T extends z.ZodRawShape>(shape: T) {
  return z.object({ v: ResponseVersion, ...shape });
}


export const PageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(LIMITS.page_max).default(LIMITS.page_default),
  cursor: z.string().min(1).optional(),
});
export type PageQuery = z.infer<typeof PageQuerySchema>;

export const NextCursorSchema = z.string().nullable();

export const SeqPageQuerySchema = z.object({
  after_seq: z.coerce.number().int().min(0).optional(),
  before_seq: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.page_max).default(LIMITS.page_default),
});


export const ACTOR_TYPES = ["human", "agent", "iot", "system"] as const;
export const ActorTypeSchema = z.enum(ACTOR_TYPES);
export const ActorTypeTolerantSchema = tolerantEnum(ACTOR_TYPES);
export type ActorType = z.infer<typeof ActorTypeSchema>;

export const ActorRefSchema = z.object({
  id: IdSchema,
  type: ActorTypeTolerantSchema,
  handle: z.string().min(1),
  display_name: z.string(),
  avatar_file_id: IdSchema.nullable(),
  owner_actor_id: IdSchema.nullable().optional(),
  owner_can_read: z.boolean().optional(),
  web_chat_host: z.string().max(40).optional(),
  deleted: z.boolean().optional(),
  unavailable: z.boolean().optional(),
});
export type ActorRef = z.infer<typeof ActorRefSchema>;
