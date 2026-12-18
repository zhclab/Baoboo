// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  IdSchema,
  TimestampSchema,
  requestObject,
  responseObject,
} from "../common.js";
import { OWNER_LIMITS_RANGE } from "./owner-limits.js";

export const DELIVERY_OUTCOMES = [
  "replied",
  "no_reply",
  "held",
  "error",
  "canceled",
  "expired",
  "in_progress",
  "rate_limited",
] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

export const DELIVERY_PATHS = [
  "session_live",
  "session_resume",
  "session_fork",
  "session_other",
  "session_unknown",
  "browser_chat",
  "headless",
] as const;
export type DeliveryPath = (typeof DELIVERY_PATHS)[number];

export const LIMIT_RULES = [
  "sender_hourly",
  "ai_hourly",
  "ai_daily",
  "friend_day",
  "friend_muted",
] as const;
export type LimitRule = (typeof LIMIT_RULES)[number];

export const USAGE_ALERT_LEVELS = [80, 100] as const;

export const USAGE_TOP_SENDERS = 10;

const count = z.int().min(0);
export const OutcomeCountsSchema = z.object(
  Object.fromEntries(DELIVERY_OUTCOMES.map((k) => [k, count])) as Record<
    DeliveryOutcome,
    typeof count
  >,
);
export const PathCountsSchema = z.object(
  Object.fromEntries(DELIVERY_PATHS.map((k) => [k, count])) as Record<DeliveryPath, typeof count>,
);

export const UsageSenderSchema = z.object({
  actor: ActorRefSchema,
  count,
  rate_limited: count,
  active_ms: count.optional(),
  is_friend: z.boolean().optional(),
});

export const UsageBucketSchema = z.object({
  total: count,
  outcomes: OutcomeCountsSchema,
  held_reasons: z.record(z.string(), count),
  paths: PathCountsSchema,
  own: count.optional(),
  canceled: count.optional(),
  canceled_before_delivery: count.optional(),
  canceled_after_delivery: count.optional(),
  canceled_unknown: count.optional(),
  refused: count.optional(),
  flood_guard: count.optional(),
  senders: z.array(UsageSenderSchema).max(USAGE_TOP_SENDERS),
});

export const UsageDaySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  deliveries: count,
  rate_limited: count,
});

export const UsageMeterSchema = z.object({
  id: z.enum(["sender_hourly", "ai_hourly", "ai_daily"]),
  limit: z.int().min(1).nullable(),
  used: count,
});

export const FRIEND_LIMIT_MODES = ["default", "mute_today", "per_day"] as const;
export const FriendLimitSchema = z.object({
  actor: ActorRefSchema,
  mode: z.enum(["mute_today", "per_day"]),
  per_day: z.int().min(1).max(OWNER_LIMITS_RANGE.all_per_day.max).nullable(),
  muted_until: TimestampSchema.nullable(),
});

export const AgentUsageSchema = z.object({
  generated_at: TimestampSchema,
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periods: z.object({
    today: UsageBucketSchema,
    last7: UsageBucketSchema,
    last30: UsageBucketSchema,
  }),
  friend_today: count.optional(),
  daily: z.array(UsageDaySchema),
  limits: z.object({
    enforced: z.boolean(),
    daily_cap: z.int().min(1).nullable(),
    default_daily_cap: z.int().min(1).nullable(),
    meters: z.array(UsageMeterSchema),
    friends: z.array(FriendLimitSchema),
    paused_chats: z.array(z.uuid()).optional(),
  }),
});
export type AgentUsage = z.infer<typeof AgentUsageSchema>;
export type UsageBucket = z.infer<typeof UsageBucketSchema>;
export type FriendLimit = z.infer<typeof FriendLimitSchema>;

export const AgentUsageResponseSchema = responseObject({ usage: AgentUsageSchema });

export const PutDeliveryLimitsRequestSchema = requestObject({
  daily_cap: z.int().min(1).max(OWNER_LIMITS_RANGE.all_per_day.max).nullable(),
});

export const PutFriendLimitRequestSchema = requestObject({
  mode: z.enum(FRIEND_LIMIT_MODES),
  per_day: z.int().min(1).max(OWNER_LIMITS_RANGE.all_per_day.max).optional(),
  until: z.enum(["day", "week", "off"]).optional(),
});

export const PutGroupPauseRequestSchema = requestObject({ paused: z.boolean() });
export const GroupPauseParamsSchema = z.object({ id: IdSchema, conversation_id: IdSchema });
export const MUTE_NO_END = "9999-12-31T00:00:00.000Z";
export const DeliveryLimitsResponseSchema = responseObject({
  limits: AgentUsageSchema.shape.limits,
});

export const FriendLimitParamsSchema = z.object({ id: IdSchema, actor_id: IdSchema });
