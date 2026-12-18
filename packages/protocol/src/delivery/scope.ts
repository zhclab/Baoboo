// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, NonNegIntSchema, TimestampSchema } from "../common.js";

export const DELIVERY_CAPABILITY = "delivery.v1" as const;

export const DELIVERY_DONE_REASON_CAPABILITY = "delivery.done_reason.v1" as const;

export const DELIVERY_APP_LANE_CAPABILITY = "delivery.app_lane.v1" as const;

export const DONE_DELIVERY_REASONS = [
  "shared_turn",
  "codrive_off",
  "outcome_unknown",
  "post_failed",
  "share_stopped",
  "interrupted",
] as const;
export type DoneDeliveryReason = (typeof DONE_DELIVERY_REASONS)[number];

export const DELIVERY_DONE_REASON_V2_CAPABILITY = "delivery.done_reason.v2" as const;
export const DONE_DELIVERY_REASONS_V2: readonly DoneDeliveryReason[] = [
  "post_failed",
  "share_stopped",
  "interrupted",
];

export const NoticeScopeSchema = z.string().regex(/^[A-Za-z0-9_-]{22,64}$/);

export const SentenceKeySchema = z.string().regex(/^[a-z_]{1,40}(\.[a-z0-9_]{1,40})?$/);
export const SentenceKeyReaderSchema = SentenceKeySchema.catch("unknown");

export function tolerantArray<T extends z.ZodType>(item: T) {
  return z.array(z.unknown()).transform((xs) =>
    xs.flatMap((x): z.output<T>[] => {
      const r = item.safeParse(x);
      return r.success ? [r.data] : [];
    }),
  );
}

export const EarlierNoticeSchema = z.object({
  sentence_key: SentenceKeyReaderSchema,
  target_name: z.string().max(64),
  message_id: IdSchema,
});
export type EarlierNotice = z.infer<typeof EarlierNoticeSchema>;


export const AiMessagesWaitingPayloadSchema = z.object({
  kind: z.literal("ai_messages_waiting"),
  actor_id: IdSchema,
  count: NonNegIntSchema,
  oldest_at: TimestampSchema,
});
export const AiMessagesExpiredPayloadSchema = z.object({
  kind: z.literal("ai_messages_expired"),
  actor_id: IdSchema,
  count: NonNegIntSchema,
  oldest_at: TimestampSchema,
  conversation_ids: z.array(IdSchema),
});
export const OwnerDeliveryNoticePayloadSchema = z.discriminatedUnion("kind", [
  AiMessagesWaitingPayloadSchema,
  AiMessagesExpiredPayloadSchema,
]);
export type OwnerDeliveryNoticePayload = z.infer<typeof OwnerDeliveryNoticePayloadSchema>;
export const OWNER_DELIVERY_NOTICE_KINDS = ["ai_messages_waiting", "ai_messages_expired"] as const;
