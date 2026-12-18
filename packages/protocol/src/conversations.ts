// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { visibleTextSchema } from "./names.js";
import {
  ActorRefSchema,
  IdSchema,
  LIMITS,
  NextCursorSchema,
  NonNegIntSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "./common.js";
import { ConversationTypeTolerantSchema } from "./origin.js";

export const ConversationSchema = z.object({
  id: IdSchema,
  type: ConversationTypeTolerantSchema,
  name: z.string().nullable(),
  last_seq: NonNegIntSchema,
  min_available_seq: NonNegIntSchema,
  last_read_seq: NonNegIntSchema,
  unread_count: NonNegIntSchema.optional(),
  ai_paused_until: TimestampSchema.nullable(),
  dissolved_at: TimestampSchema.nullable(),
  max_ai_hops: NonNegIntSchema,
  max_wakes_per_trace: NonNegIntSchema,
  default_responder_actor_id: IdSchema.nullable(),
  member_count: NonNegIntSchema,
  peer: ActorRefSchema.optional(),
  mode: z.literal("normal").optional(),
  updated_at: TimestampSchema,
});
export type Conversation = z.infer<typeof ConversationSchema>;

export const GROUP_ROLES = ["owner", "admin", "member"] as const;
export const GroupRoleSchema = z.enum(GROUP_ROLES);
export const GroupRoleTolerantSchema = tolerantEnum(GROUP_ROLES);
export type GroupRole = z.infer<typeof GroupRoleSchema>;

export const MemberSchema = z.object({
  actor: ActorRefSchema,
  role: GroupRoleTolerantSchema,
  last_read_seq: NonNegIntSchema,
  joined_at: TimestampSchema,
});
export type Member = z.infer<typeof MemberSchema>;

export const ConversationResponseSchema = responseObject({ conversation: ConversationSchema });
export const ConversationListResponseSchema = responseObject({
  conversations: z.array(ConversationSchema),
  next_cursor: NextCursorSchema,
});
export const ConversationDetailResponseSchema = responseObject({
  conversation: ConversationSchema,
  members: z.array(MemberSchema),
});

export const CreateDmRequestSchema = requestObject({ peer_actor_id: IdSchema });

const groupNameSchema = visibleTextSchema({ min: 1, max: LIMITS.group_name_max_codepoints });

export const CreateGroupRequestSchema = requestObject({
  name: groupNameSchema,
  member_ids: z.array(IdSchema).max(LIMITS.group_members_max),
  max_ai_hops: NonNegIntSchema.optional(),
  max_wakes_per_trace: NonNegIntSchema.optional(),
});

export const PatchGroupRequestSchema = requestObject({
  name: groupNameSchema.optional(),
  max_ai_hops: NonNegIntSchema.optional(),
  max_wakes_per_trace: NonNegIntSchema.optional(),
  default_responder_actor_id: IdSchema.nullable().optional(),
  member_roles: z.record(IdSchema, z.enum(["admin", "member"])).optional(),
});

export const TransferGroupOwnerRequestSchema = requestObject({
  actor_id: IdSchema,
  leave: z.boolean().optional(),
});

export const AddGroupMembersRequestSchema = requestObject({
  actor_ids: z.array(IdSchema).min(1).max(LIMITS.group_members_max),
  invite: z.object({ id: IdSchema, rev: z.string().min(1).max(64) }).optional(),
});

export const AiStopRequestSchema = requestObject({
  minutes: z.int().min(1).default(LIMITS.ai_stop_default_minutes),
});
export const AiPauseResponseSchema = responseObject({
  ai_paused_until: TimestampSchema.nullable(),
});

export const ReadRequestSchema = requestObject({ last_read_seq: NonNegIntSchema });


export const PRESENCE_STATES = ["online", "offline", "connecting"] as const;
export const PresenceStateSchema = z.enum(PRESENCE_STATES);
export const PresenceStateTolerantSchema = tolerantEnum(PRESENCE_STATES);
export const PRESENCE_ACTIVITIES = ["idle", "thinking", "working"] as const;
export const PresenceActivitySchema = z.enum(PRESENCE_ACTIVITIES);
export const PresenceActivityTolerantSchema = tolerantEnum(PRESENCE_ACTIVITIES);
export type PresenceActivity = z.infer<typeof PresenceActivitySchema>;

export const PutPresenceRequestSchema = requestObject({ activity: PresenceActivitySchema });

export const PresenceEntrySchema = z.object({
  actor_id: IdSchema,
  state: PresenceStateTolerantSchema,
  activity: PresenceActivityTolerantSchema,
  held: z.enum(["unchecked_version", "host_missing", "no_receiver"]).optional().catch(undefined),
  own_use_only: z.literal(true).optional().catch(undefined),
});

export const NudgeStatusSchema = z.object({
  cpu_percent: z.number().min(0).optional(),
  queued_wakes: NonNegIntSchema,
  last_active_at: TimestampSchema,
  context_used_percent: z.number().min(0).optional(),
});
export type NudgeStatus = z.infer<typeof NudgeStatusSchema>;

export const NudgeRequestSchema = requestObject({ conversation_id: IdSchema });
export const NudgeReplyRequestSchema = requestObject({ status: NudgeStatusSchema });
