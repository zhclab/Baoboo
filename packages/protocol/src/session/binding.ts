// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  IdSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import { ConversationTypeTolerantSchema } from "../origin.js";
import { DELIVERIES, SESSION_LIMITS } from "./constants.js";
import { ActivityStatusSchema } from "../status/index.js";
import { BindingHostSchema } from "./host.js";
import { visibleTextSchema } from "../names.js";

export const BINDING_MODES = ["collaborate", "discuss_only"] as const;
export const BindingModeSchema = z.enum(BINDING_MODES);
export const BindingModeTolerantSchema = tolerantEnum(BINDING_MODES);
export type BindingMode = z.infer<typeof BindingModeSchema>;

export const BINDING_STATES = [
  "live",
  "idle",
  "closed",
  "stale",
  "held",
  "waiting_roster",
  "pending_confirm",
] as const;
export const BindingStateSchema = z.enum(BINDING_STATES);
export const BindingStateTolerantSchema = tolerantEnum(BINDING_STATES);
export type BindingState = z.infer<typeof BindingStateSchema>;
export const REPORTABLE_BINDING_STATES = [
  "live",
  "idle",
  "closed",
  "stale",
  "held",
  "waiting_roster",
] as const;

export { BindingHostSchema } from "./host.js";

export const INBOUND_SETTINGS = ["accept", "unchanged"] as const;
export const InboundSettingSchema = z.enum(INBOUND_SETTINGS);
export const InboundSettingTolerantSchema = tolerantEnum(INBOUND_SETTINGS);

export const PendingBindingSchema = z.object({
  request_id: IdSchema,
  host: BindingHostSchema,
  session_label: z.string().nullable(),
  workdir: z.string().nullable(),
  permission_mode: z.string().nullable(),
  requested_mode: BindingModeTolerantSchema,
  unverified_host_version: z.boolean(),
  restart_needed: z.boolean().optional(),
  requested_at: TimestampSchema,
  expires_at: TimestampSchema,
});
export type PendingBinding = z.infer<typeof PendingBindingSchema>;

export const BindingSchema = z.object({
  bound: z.boolean(),
  host: z.string().optional(),
  session_label: z.string().nullable().optional(),
  mode: BindingModeTolerantSchema.optional(),
  state: BindingStateTolerantSchema.optional(),
  bound_at: TimestampSchema.optional(),
  host_settings: z.object({ cross_session_inbound: InboundSettingTolerantSchema }).optional(),
  unbind_requested: z.boolean().optional(),
  pending: PendingBindingSchema.optional(),
  request_expired_at: TimestampSchema.optional(),
  computer: z.object({ device_id: z.string(), name: z.string().nullable() }).optional(),
});
export type Binding = z.infer<typeof BindingSchema>;


export const PutBindingRequestSchema = requestObject({
  host: BindingHostSchema,
  session_label: visibleTextSchema()
    .refine((s) => s.length <= SESSION_LIMITS.session_label_max)
    .nullable()
    .optional(),
  mode: BindingModeSchema.optional(),
  state: BindingStateSchema,
  workdir: z.string().max(SESSION_LIMITS.workdir_max).nullable().optional(),
  permission_mode: z.string().max(SESSION_LIMITS.permission_mode_max).nullable().optional(),
  unverified_host_version: z.boolean().optional(),
  restart_needed: z.boolean().optional(),
  unbind_requested: z.boolean().optional(),
});
export type PutBindingRequest = z.infer<typeof PutBindingRequestSchema>;

export const ConfirmBindingRequestSchema = requestObject({
  request_id: IdSchema,
  mode: BindingModeSchema.optional(),
  cross_session_inbound: InboundSettingSchema.optional(),
});
export type ConfirmBindingRequest = z.infer<typeof ConfirmBindingRequestSchema>;

export const BindingResponseSchema = responseObject({ binding: BindingSchema });


export const ACTIVITY_OUTCOMES = [
  "replied",
  "no_reply",
  "error",
  "canceled",
  "expired",
  "pending",
  "queued",
  "claimed",
] as const;

export const ActivityEntrySchema = z.object({
  wake_id: IdSchema,
  at: TimestampSchema,
  sender: ActorRefSchema.nullable(),
  origin_human: ActorRefSchema.nullable(),
  conversation_id: IdSchema,
  conversation_type: ConversationTypeTolerantSchema,
  conversation_name: z.string().nullable(),
  delivery: z.union([z.enum(DELIVERIES), z.string()]).nullable(),
  outcome: z.string(),
  status: ActivityStatusSchema.nullable().optional(),
  note: z.string().nullable().optional(),
  message_id: IdSchema.nullable().optional(),
});
export type ActivityEntry = z.infer<typeof ActivityEntrySchema>;
export const ActivityQuerySchema = z.object({
  friend: IdSchema.optional(),
  before: z.string().min(1).max(100).optional(),
});
export const ActivityResponseSchema = responseObject({
  activity: z.array(ActivityEntrySchema),
  next_before: z.string().nullable().optional(),
  paused_chats: z.array(z.uuid()).optional(),
});

export const AgentFriendsResponseSchema = responseObject({
  friends: z.array(ActorRefSchema).max(500),
});

export const BindingNoticeSchema = z.object({
  bound: z.boolean(),
  host: z.string().optional(),
  session_label: z.string().nullable().optional(),
});
export type BindingNotice = z.infer<typeof BindingNoticeSchema>;
