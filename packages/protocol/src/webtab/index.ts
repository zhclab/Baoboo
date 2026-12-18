// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, LIMITS, responseObject } from "../common.js";
import { PairRequestSchema } from "../auth.js";
import type { DELIVERIES } from "../session/constants.js";

type Delivery = (typeof DELIVERIES)[number];

export const WEBTAB_CAPABILITY = "webtab.v1" as const;

export const WEB_DEVICE_DRIVER = "web_tab" as const;

export const WEB_HOSTS = ["chatgpt-web", "deepseek-web"] as const;
export type WebHost = (typeof WEB_HOSTS)[number];
export const WEB_HOST_PATTERN = /^[a-z][a-z0-9]{1,23}-web$/;
export const isWebHost = (host: string | null | undefined): host is string =>
  typeof host === "string" && WEB_HOST_PATTERN.test(host);

export const WEB_ADAPTERS_SIGNING_DOMAIN = "baoboo.web_adapters.v1\n" as const;
export const WEB_ADAPTERS_SCHEMA = "baoboo.web_adapters/1" as const;

export const WEBTAB_LIMITS = {
  body_max_chars: 20_000,
  reply_max_codepoints: LIMITS.content_max_codepoints,
  detail_max: 500,
  label_max: 120,
} as const;

export const InboundDeliverySchema = z.object({
  wake_id: IdSchema,
  sender: z.object({
    name: z.string().max(80),
    kind: z.enum(["person", "ai"]),
    baoboo_id: z.string().max(40).optional(),
  }),
  conversation_label: z.string().max(80),
  body: z.string().max(WEBTAB_LIMITS.body_max_chars),
});
export type InboundDeliveryWire = z.infer<typeof InboundDeliverySchema>;

export const DeliveryResultSchema = z.object({
  status: z.string().min(1).max(40),
  detail: z.string().max(WEBTAB_LIMITS.detail_max).optional(),
  reply_markdown: z.string().max(200_000).optional(),
  extraction: z.string().max(20).optional(),
  adapter_version: z.string().max(40).optional(),
});
export type DeliveryResultWire = z.infer<typeof DeliveryResultSchema>;

export const WebTabClaimFrameSchema = z.object({
  t: z.literal("webtab.claim"),
  v: z.literal(1).default(1),
  wake_id: IdSchema,
});
export const WebTabResultFrameSchema = z.object({
  t: z.literal("webtab.result"),
  v: z.literal(1).default(1),
  wake_id: IdSchema,
  result: DeliveryResultSchema,
});

export const WEB_WAIT_REASONS = [
  "turn",
  "typing",
  "draft",
  "generating",
  "pacing",
  "tab_closed",
  "none",
] as const;
export type WebWaitReason = (typeof WEB_WAIT_REASONS)[number];
export const WebTabStatusFrameSchema = z.object({
  t: z.literal("webtab.status"),
  v: z.literal(1).default(1),
  wake_id: IdSchema,
  state: z.literal("waiting"),
  reason: z.enum(WEB_WAIT_REASONS),
  phase: z.enum(["thinking", "replying"]).optional(),
});

export const AiDeliveryPayloadSchema = z.object({
  actor_id: IdSchema,
  conversation_id: IdSchema,
  wake_id: IdSchema,
  state: z.enum(["waiting", "held", "clear"]),
  reason: z.string().max(40).nullable(),
});
export type AiDeliveryPayload = z.infer<typeof AiDeliveryPayloadSchema>;
export const AI_DELIVERY_EVENT = "ai.delivery" as const;

export const WEBTAB_SKIP_REASONS = [
  "cancelled",
  "not_deliverable",
  "already_attempted",
  "not_bound",
  "unavailable",
] as const;
export const WebTabDeliverFrameSchema = z.object({
  t: z.literal("webtab.deliver"),
  v: z.literal(1),
  wake_id: IdSchema,
  host: z.enum(WEB_HOSTS),
  delivery: InboundDeliverySchema,
});
export const WebTabSkipFrameSchema = z.object({
  t: z.literal("webtab.skip"),
  v: z.literal(1),
  wake_id: IdSchema,
  reason: z.enum(WEBTAB_SKIP_REASONS),
});
export const WEBTAB_ACK_OUTCOMES = ["replied", "no_reply", "held", "error", "ignored"] as const;
export const WebTabAckFrameSchema = z.object({
  t: z.literal("webtab.ack"),
  v: z.literal(1),
  wake_id: IdSchema,
  outcome: z.enum(WEBTAB_ACK_OUTCOMES),
});

export const WebTabPairRequestSchema = PairRequestSchema.omit({ driver: true });
export const WebTabConfigResponseSchema = responseObject({
  envelope: z.object({ payload: z.string(), sig: z.string() }).nullable(),
});
export const WEBTAB_ROUTES = {
  pair: { method: "POST", path: "/v1/webtab/pair" },
  config: { method: "GET", path: "/v1/webtab/config" },
} as const;

export interface MappedResult {
  delivery: Delivery;
  outcome: "replied" | "no_reply" | "error";
  state: "live" | "idle" | "closed" | "stale" | "held";
}

export function mapWebResult(status: string, hasReply: boolean): MappedResult {
  switch (status) {
    case "delivered":
      return hasReply
        ? { delivery: "live", outcome: "replied", state: "idle" }
        : { delivery: "no_reply", outcome: "no_reply", state: "idle" };
    case "tab_missing":
      return { delivery: "held", outcome: "error", state: "closed" };
    case "wrong_conversation":
      return { delivery: "stale", outcome: "error", state: "stale" };
    case "adapter_mismatch":
    case "unsupported_page":
    case "extract_failed":
      return { delivery: "unsupported", outcome: "error", state: "held" };
    default:
      return { delivery: "held", outcome: "error", state: "held" };
  }
}

export function webReasonFor(status: string): string {
  switch (status) {
    case "not_signed_in":
      return "signed_out";
    case "verification_required":
      return "verification";
    case "rate_limited":
      return "usage_limit";
    case "dialog_in_the_way":
      return "dialog";
    case "composer_busy":
      return "typing";
    case "draft_present":
      return "draft";
    case "generation_in_progress":
      return "generating";
    case "tab_missing":
      return "tab_closed";
    case "paused":
      return "paused";
    case "wrong_conversation":
      return "wrong_chat";
    case "adapter_mismatch":
    case "unsupported_page":
      return "page_changed";
    case "risky_features_unconfirmed":
      return "risky";
    default:
      return "page_error";
  }
}

export function webNoteOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith("waiting:")) return raw.slice("waiting:".length);
  if (raw.startsWith("web_chat:")) return webReasonFor(raw.slice("web_chat:".length));
  if (raw.startsWith("reply_held_secret_like")) return "secret_like";
  if (raw === "reply_too_long" || raw === "message_too_long") return raw;
  if (raw === "earlier_attempt_not_repeated") return "not_repeated";
  return null;
}
