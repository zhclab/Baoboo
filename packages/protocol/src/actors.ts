// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { RelayLimitModeSchema, RelayLimitModeTolerantSchema, RelayRoundsSchema } from "./relay.js";
import { z } from "zod";
import { BioSchema, DisplayNameSchema } from "./names.js";
import {
  ActorRefSchema,
  tolerantEnum,
  LegacyHandleSchema,
  IdSchema,
  NextCursorSchema,
  TimestampSchema,
  ResponseVersion,
} from "./common.js";
import { BindingNoticeSchema } from "./session/binding.js";

export const ACTOR_STATUSES = ["unpaired", "active", "frozen"] as const;
export const ActorStatusSchema = z.enum(ACTOR_STATUSES);
export const ActorStatusTolerantSchema = tolerantEnum(ACTOR_STATUSES);
export type ActorStatus = z.infer<typeof ActorStatusSchema>;

export const SlotsSchema = z.object({ used: z.int().min(0), limit: z.int().min(0) });
export type Slots = z.infer<typeof SlotsSchema>;


export const EXEC_POLICIES = ["allow", "confirm", "readonly"] as const;
export const ExecPolicySchema = z.enum(EXEC_POLICIES);
export const ExecPolicyTolerantSchema = tolerantEnum(EXEC_POLICIES);
export type ExecPolicy = z.infer<typeof ExecPolicySchema>;

export const FRIEND_APPROVALS = ["owner", "agent"] as const;
export const FriendApprovalSchema = z.enum(FRIEND_APPROVALS);
export const FriendApprovalTolerantSchema = tolerantEnum(FRIEND_APPROVALS);
export const WAKE_FROM_VALUES = ["friends_and_group", "owner_only"] as const;
export const WakeFromSchema = z.enum(WAKE_FROM_VALUES);
export const WakeFromTolerantSchema = tolerantEnum(WAKE_FROM_VALUES);

export const AGENT_SETTINGS_DEFAULTS = {
  friend_approval: "owner",
  wake_from: "friends_and_group",
  default_exec_policy: "allow",
  discoverable: false,
  relay_limit: "default",
  relay_rounds: null,
} as const;

export const AgentSettingsSchema = z.object({
  friend_approval: FriendApprovalTolerantSchema.default(AGENT_SETTINGS_DEFAULTS.friend_approval),
  wake_from: WakeFromTolerantSchema.default(AGENT_SETTINGS_DEFAULTS.wake_from),
  default_exec_policy: ExecPolicyTolerantSchema.default(
    AGENT_SETTINGS_DEFAULTS.default_exec_policy,
  ),
  discoverable: z.boolean().default(AGENT_SETTINGS_DEFAULTS.discoverable),
  relay_limit: RelayLimitModeTolerantSchema.default(AGENT_SETTINGS_DEFAULTS.relay_limit),
  relay_rounds: RelayRoundsSchema.nullable().default(null),
});
export type AgentSettings = z.infer<typeof AgentSettingsSchema>;
export const AgentSettingsPatchSchema = z.object({
  friend_approval: FriendApprovalSchema.optional(),
  wake_from: WakeFromSchema.optional(),
  default_exec_policy: ExecPolicySchema.optional(),
  discoverable: z.boolean().optional(),
  relay_limit: RelayLimitModeSchema.optional(),
  relay_rounds: RelayRoundsSchema.nullable().optional(),
});
export type AgentSettingsPatch = z.infer<typeof AgentSettingsPatchSchema>;

export const MePolicySchema = z.object({
  friend_approval: FriendApprovalTolerantSchema,
  wake_from: WakeFromTolerantSchema,
  default_exec_policy: ExecPolicyTolerantSchema,
});
export type MePolicy = z.infer<typeof MePolicySchema>;

export const ActorSearchResultSchema = ActorRefSchema.extend({
  owner: ActorRefSchema.nullable().optional(),
});
export type ActorSearchResult = z.infer<typeof ActorSearchResultSchema>;


export const OwnerBriefSchema = z.object({
  id: IdSchema,
  handle: z.string().min(1),
  display_name: z.string(),
});
export const DeviceBriefSchema = z.object({
  id: IdSchema,
  name: z.string().nullable(),
  driver: z.string(),
});

export const MeResponseSchema = z.object({
  v: ResponseVersion,
  actor: ActorRefSchema,
  owner: OwnerBriefSchema.optional(),
  device: DeviceBriefSchema.optional(),
  policy: MePolicySchema.optional(),
  slots: SlotsSchema.optional(),
  session_ref: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  server_time: TimestampSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const PatchMeRequestSchema = z.object({
  v: z.literal(1).default(1),
  handle: LegacyHandleSchema.optional(),
  display_name: DisplayNameSchema.optional(),
  avatar_file_id: IdSchema.nullable().optional(),
  bio: BioSchema.optional(),
});
export type PatchMeRequest = z.infer<typeof PatchMeRequestSchema>;


export const ActorProfileResponseSchema = z.object({
  v: ResponseVersion,
  actor: ActorRefSchema,
  bio: z.string().nullable(),
  is_friend: z.boolean(),
  badges: z.array(z.string()),
});


export const FRIEND_REQUEST_STATUSES = [
  "pending",
  "awaiting_owner",
  "awaiting_requester_owner",
  "accepted",
  "rejected",
  "canceled",
  "expired",
] as const;
export const FriendRequestStatusSchema = z.enum(FRIEND_REQUEST_STATUSES);
export const FriendRequestStatusTolerantSchema = tolerantEnum(FRIEND_REQUEST_STATUSES);
export type FriendRequestStatus = z.infer<typeof FriendRequestStatusSchema>;

export const AgentSuggestionSchema = z.object({
  decision: tolerantEnum(["accept", "reject"]),
  reason: z.string().optional(),
});

export const FriendRequestSchema = z.object({
  id: IdSchema,
  from: ActorRefSchema,
  to: ActorRefSchema,
  verify_message: z.string().nullable(),
  status: FriendRequestStatusTolerantSchema,
  approver_actor_id: IdSchema.nullable(),
  decided_by: IdSchema.nullable(),
  agent_suggestion: AgentSuggestionSchema.nullable(),
  to_binding: BindingNoticeSchema.optional(),
  ends_removal: z.boolean().optional(),
  created_at: TimestampSchema,
  decided_at: TimestampSchema.nullable(),
});
export type FriendRequest = z.infer<typeof FriendRequestSchema>;

export const FRIEND_REQUEST_CONFLICT = ["already_friends", "open_mine", "open_theirs"] as const;
export type FriendRequestConflict = (typeof FRIEND_REQUEST_CONFLICT)[number];

export const FriendPermissionsSchema = z.object({
  exec_policy: ExecPolicySchema.optional(),
  allow_file_transfer: z.boolean().optional(),
});
export type FriendPermissions = z.infer<typeof FriendPermissionsSchema>;
export const FriendPermissionsTolerantSchema = z.object({
  exec_policy: ExecPolicyTolerantSchema.optional(),
  allow_file_transfer: z.boolean().optional(),
});

export const FriendSchema = z.object({
  actor: ActorRefSchema,
  permissions: FriendPermissionsTolerantSchema,
  since: TimestampSchema,
  relation: z.string().max(20).optional(),
});
export type Friend = z.infer<typeof FriendSchema>;

export const FriendListResponseSchema = z.object({
  v: ResponseVersion,
  friends: z.array(FriendSchema),
  next_cursor: NextCursorSchema,
});
