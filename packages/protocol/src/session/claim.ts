// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ActorTypeTolerantSchema, IdSchema, NonNegIntSchema, TimestampSchema } from "../common.js";
import { P1ClaimWakeResponseSchema, P1DoneWakeRequestSchema } from "../p1/persona.js";
import { WakePolicySchema } from "../wakes.js";
import { PolicyShieldSchema } from "../p1/shield.js";
import { BindingModeTolerantSchema } from "./binding.js";
import { DELIVERIES } from "./constants.js";
import { SignedRosterSchema } from "./roster.js";
import { OriginHumanRelationTolerantSchema, SenderRelationTolerantSchema } from "./relations.js";
import { BudgetPresetSchema, GrantLevelSchema } from "./levels.js";
import { TaskReportStateSchema } from "./grant-tasks.js";
import { DONE_DELIVERY_REASONS } from "../delivery/scope.js";

export const HISTORY_HIDDEN_LINE =
  "Messages from before you joined this chat are hidden from you. If someone asks about them, say so in plain words and ask them to repeat what matters.";

export const AskTicketSchema = z.strictObject({ nonce: z.string().regex(/^[A-Za-z0-9_-]{32}$/) });
export type AskTicket = z.infer<typeof AskTicketSchema>;

export const ContextMessageSchema = z.object({
  message_id: IdSchema,
  seq: NonNegIntSchema,
  sender: z.object({
    actor_id: IdSchema,
    type: ActorTypeTolerantSchema,
    display_name: z.string(),
    baoboo_id: z.string(),
  }),
  role: SenderRelationTolerantSchema,
  msg_type: z.string(),
  text: z.string().nullable(),
  created_at: TimestampSchema,
  edited_at: TimestampSchema.nullable().optional(),
  reply_to_seq: NonNegIntSchema.nullable().optional(),
});
export type ContextMessage = z.infer<typeof ContextMessageSchema>;

export const DeliveryRestrictionsSchema = z.strictObject({
  allowed: z.boolean().optional(),
  level: GrantLevelSchema.optional(),
  budget: BudgetPresetSchema.optional(),
  tool_network: z.boolean().optional(),
});
export const RestrictionStateSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("set"), restrictions: DeliveryRestrictionsSchema }),
  z.strictObject({ state: z.literal("none") }),
]);
export type RestrictionState = z.infer<typeof RestrictionStateSchema>;
export const DeliveryRestrictionStateSchema = z.strictObject({
  sender: RestrictionStateSchema,
  origin_human: RestrictionStateSchema.nullable(),
});
export type DeliveryRestrictionState = z.infer<typeof DeliveryRestrictionStateSchema>;

export const SessionClaimFieldsSchema = z.object({
  nonce: z.string().regex(/^[0-9a-f]{32}$/),
  attempt: z.int().min(1),
  origin_human_relation: OriginHumanRelationTolerantSchema,
  origin_human_id: IdSchema.nullable(),
  origin_human_handle: z.string().min(1).optional(),
  binding: z.object({ mode: BindingModeTolerantSchema, host: z.string() }),
  flagged: z.boolean(),
  context: z.array(ContextMessageSchema),
  omitted_non_friend_count: NonNegIntSchema,
  history_hidden_before_join: z.boolean().optional(),
  context_floor_seq: NonNegIntSchema.optional(),
  roster: SignedRosterSchema.nullable(),
  restriction_state: DeliveryRestrictionStateSchema.optional(),
  group_ask: z
    .strictObject({
      conversation_id: IdSchema,
      sender_id: IdSchema,
      member_now: z.boolean(),
      origin_human_id: IdSchema.optional(),
      origin_member_now: z.boolean().optional(),
    })
    .optional(),
  link_confirm_each: z.array(IdSchema).max(2).optional(),
  ask_queue: z.enum(["first", "after_friends"]).optional(),
  ask_ticket: AskTicketSchema.optional(),
});

export const SessionClaimWakeResponseSchema = P1ClaimWakeResponseSchema.extend({
  policy: WakePolicySchema.extend({
    sender_relation: SenderRelationTolerantSchema,
    shield: PolicyShieldSchema.optional(),
    limits: z.unknown().optional(),
  }),
}).extend(SessionClaimFieldsSchema.partial().shape);
export type SessionClaimWakeResponse = z.infer<typeof SessionClaimWakeResponseSchema>;

export const SessionDoneWakeRequestSchema = P1DoneWakeRequestSchema.extend({
  delivery: z.enum(DELIVERIES).optional(),
  level: GrantLevelSchema.optional(),
  task_id: IdSchema.optional(),
  task_state: TaskReportStateSchema.optional(),
  usage_known: z.boolean().optional(),
  delivery_reason: z.enum(DONE_DELIVERY_REASONS).optional(),
});
export type SessionDoneWakeRequest = z.infer<typeof SessionDoneWakeRequestSchema>;
