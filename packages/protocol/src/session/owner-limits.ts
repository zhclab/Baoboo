// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { requestObject, responseObject } from "../common.js";
import { ASK_CONCURRENT_DEFAULT } from "./levels.js";

export const ASK_ANSWER_MAX_MINUTES = 60;

const OLDER_RUN_MINUTES_MAX = 120;

export const clampRunMinutes = (v: unknown): unknown =>
  typeof v === "number" &&
  Number.isInteger(v) &&
  v > ASK_ANSWER_MAX_MINUTES &&
  v <= OLDER_RUN_MINUTES_MAX
    ? ASK_ANSWER_MAX_MINUTES
    : v;

export const OWNER_LIMITS_RANGE = {
  sender_per_hour: { min: 1, max: 10_000 },
  all_per_hour: { min: 1, max: 100_000 },
  all_per_day: { min: 1, max: 1_000_000 },
  asks_per_person_day: { min: 1, max: 10_000 },
  concurrent: { min: 1, max: ASK_CONCURRENT_DEFAULT },
  run_minutes: { min: 1, max: ASK_ANSWER_MAX_MINUTES },
} as const;

export const POST_RATES = ["1s", "10s", "60s"] as const;
export type PostRate = (typeof POST_RATES)[number];
export const POST_RATE_MS: Record<PostRate, number> = { "1s": 1_000, "10s": 10_000, "60s": 60_000 };

const n = (k: keyof typeof OWNER_LIMITS_RANGE) =>
  z.int().min(OWNER_LIMITS_RANGE[k].min).max(OWNER_LIMITS_RANGE[k].max).nullable();

export const OwnerLimitsSchema = z.object({
  sender_per_hour: n("sender_per_hour"),
  all_per_hour: n("all_per_hour"),
  all_per_day: n("all_per_day"),
  asks_per_person_day: n("asks_per_person_day"),
  post_rate: z.enum(POST_RATES).nullable(),
  concurrent: n("concurrent"),
  run_minutes: n("run_minutes"),
});
export type OwnerLimits = z.infer<typeof OwnerLimitsSchema>;

export const NO_OWNER_LIMITS: OwnerLimits = {
  sender_per_hour: null,
  all_per_hour: null,
  all_per_day: null,
  asks_per_person_day: null,
  post_rate: null,
  concurrent: null,
  run_minutes: null,
};

export const PutOwnerLimitsRequestSchema = requestObject({ limits: OwnerLimitsSchema });
export const OwnerLimitsReadSchema = OwnerLimitsSchema.extend({
  run_minutes: z.preprocess(clampRunMinutes, n("run_minutes")),
});
export const OwnerLimitsResponseSchema = responseObject({ limits: OwnerLimitsReadSchema });

export const ClaimLimitsPolicySchema = z.object({
  concurrent: z.int().min(1).max(ASK_CONCURRENT_DEFAULT).nullable().optional(),
  run_minutes: z
    .preprocess(clampRunMinutes, z.int().min(1).max(ASK_ANSWER_MAX_MINUTES).nullable())
    .optional(),
});
export type ClaimLimitsPolicy = z.infer<typeof ClaimLimitsPolicySchema>;

export const OWNER_LIMIT_WAIT_SENTENCE = (name: string, ahead?: number): string =>
  ahead === undefined
    ? `Your message is waiting at ${name}'s limit. Check its status before resending.`
    : ahead === 0
      ? `Queued for ${name}. No messages were ahead at first. Check before resending.`
      : `Queued for ${name}. ${ahead} ${ahead === 1 ? "message was" : "messages were"} ahead at first. Check before resending.`;
export const WAITING_GUARD_SENTENCE = (name: string): string =>
  `${name} has a lot of messages waiting. Yours is saved in the chat.`;
