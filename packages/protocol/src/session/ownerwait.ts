// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ActorRefSchema, IdSchema, TimestampSchema } from "../common.js";

export const OWNERWAIT_CAPABILITY = "ownerwait.v1" as const;

export const OWNERWAIT_REMINDER_EVENT = "ownerwait.reminder" as const;
export const OwnerWaitReminderPayloadSchema = z.object({ count: z.int().min(1) });

export const OWNERWAIT_ENDED_EVENT = "ownerwait.ended" as const;
export const OwnerWaitEndedPayloadSchema = z.object({
  count: z.int().min(1),
  names: z.array(z.string()).max(3),
});
export const OWNERWAIT_CLOSED_EVENT = "ownerwait.closed" as const;

const OWNERWAIT_EVENTS: readonly string[] = [
  OWNERWAIT_REMINDER_EVENT,
  OWNERWAIT_ENDED_EVENT,
  OWNERWAIT_CLOSED_EVENT,
];
export const ownerWaitRequiredCapability = (
  eventType: string,
): typeof OWNERWAIT_CAPABILITY | null =>
  OWNERWAIT_EVENTS.includes(eventType) ? OWNERWAIT_CAPABILITY : null;

export const OWNERWAIT_REMINDER_AFTER_MS = [0, 600_000] as const;
export const OWNERWAIT_NOTICES_MAX = 3;
export const OWNER_ALLOW_WAIT_MS = 25 * 60_000;
export const OWNERWAIT_DECLINED_MS = 86_400_000;

export const OWNERWAIT_KINDS = ["access", "level", "changes", "apply"] as const;
export const OwnerWaitKindSchema = z.enum(OWNERWAIT_KINDS);
export const OWNERWAIT_CAPS_QUERY = "caps" as const;

export const PendingConfirmationSchema = z.object({
  ai_id: IdSchema,
  owner: z.object({ id: IdSchema, display_name: z.string() }),
  since: TimestampSchema,
  state: z.enum(["waiting", "declined"]),
  kind: OwnerWaitKindSchema.optional(),
  own_use_only: z.literal(true).optional(),
  yours: z.literal(true).optional(),
});
export const PendingConfirmationResponseSchema = z.object({
  v: z.literal(1),
  pending: z.array(PendingConfirmationSchema),
});

export const OwnerPendingConfirmationSchema = z.object({
  ai: ActorRefSchema,
  friend: ActorRefSchema,
  since: TimestampSchema,
  conversation_ids: z.array(IdSchema),
  kind: OwnerWaitKindSchema.optional(),
  requested_level: z.enum(["ask", "sandbox", "codrive"]).optional(),
  request_id: IdSchema.optional(),
  task_id: IdSchema.optional(),
  files_changed: z.int().min(0).optional(),
  computer: z.object({ name: z.string().nullable(), platform: z.string().nullable() }).nullable(),
  by_rule: z.literal(true).optional(),
  state: z.enum(["waiting", "ran_out"]).optional(),
});
export const OwnerPendingConfirmationsResponseSchema = z.object({
  v: z.literal(1),
  pending: z.array(OwnerPendingConfirmationSchema),
});
