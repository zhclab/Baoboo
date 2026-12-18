// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { BioSchema, DisplayNameSchema } from "./names.js";
import {
  AgentSettingsPatchSchema,
  AgentSettingsSchema,
  ActorStatusTolerantSchema,
  FriendRequestSchema,
  FriendRequestStatusSchema,
  FriendSchema,
  FriendListResponseSchema,
  MeResponseSchema,
  PatchMeRequestSchema,
  ActorSearchResultSchema,
  SlotsSchema,
} from "./actors.js";
import {
  ConfirmDeviceRequestSchema,
  CreateAgentRequestSchema,
  CreateAgentResponseSchema,
  DeviceResponseSchema,
  DeviceSchema,
  PairingResponseSchema,
} from "./auth.js";
import {
  ActorRefSchema,
  IdSchema,
  LIMITS,
  NextCursorSchema,
  NonNegIntSchema,
  PageQuerySchema,
  TimestampSchema,
  cpString,
  requestObject,
  responseObject,
} from "./common.js";
import {
  AddGroupMembersRequestSchema,
  TransferGroupOwnerRequestSchema,
  AiPauseResponseSchema,
  AiStopRequestSchema,
  ConversationDetailResponseSchema,
  ConversationListResponseSchema,
  ConversationResponseSchema,
  ConversationSchema,
  CreateDmRequestSchema,
  CreateGroupRequestSchema,
  NudgeRequestSchema,
  PatchGroupRequestSchema,
  PresenceEntrySchema,
  ReadRequestSchema,
} from "./conversations.js";
import { defineRoute, idParam, type RouteDef } from "./route-def.js";
import { ActorProfileWithOwnerResponseSchema } from "./ai-links.js";
import { COMPUTER_ROUTES } from "./routes-computer.js";
import { BindingSchema } from "./session/binding.js";
import { P1AgentSettingsPatchSchema, P1AgentSettingsSchema } from "./p1/settings.js";
import { DurableEventSchema } from "./events.js";
import {
  CancelUploadResponseSchema,
  AbortUploadRequestSchema,
  AbortUploadResponseSchema,
  CompleteUploadRequestSchema,
  CompleteUploadResponseSchema,
  CreateUploadRequestSchema,
  CreateUploadResponseSchema,
  FileContentQuerySchema,
  UploadPartsRequestSchema,
  UploadPartsResponseSchema,
} from "./files.js";
import {
  AddReactionRequestSchema,
  EditMessageRequestSchema,
  ListMessagesQuerySchema,
  ListMessagesResponseSchema,
  MessageResponseSchema,
  RemoveReactionQuerySchema,
  MessageSchema,
  ReadMessageSchema,
  SendMessageRequestSchema,
  SendMessageResponseSchema,
} from "./messages.js";
import { PermissionResponseSchema, ResolvePermissionRequestSchema } from "./permissions.js";
import { ContinueTraceRequestSchema, ContinueTraceResponseSchema, WakeSchema } from "./wakes.js";


export type { AuthKind, HttpMethod, Idempotency, RouteDef } from "./route-def.js";
const actorIdParam = z.object({ actor_id: IdSchema });

const ActorSearchQuerySchema = z.object({ q: z.string().min(1) });
const ActorSearchResponseSchema = responseObject({
  actors: z.array(ActorSearchResultSchema).max(LIMITS.actor_search_max),
});

const FriendRequestResponseSchema = responseObject({ request: FriendRequestSchema });
const FriendRequestAcceptedResponseSchema = responseObject({
  request: FriendRequestSchema,
  conversation_id: IdSchema,
});
const FriendRequestListQuerySchema = PageQuerySchema.extend({
  direction: z.enum(["in", "out"]),
  status: FriendRequestStatusSchema.optional(),
});
const FriendRequestListResponseSchema = responseObject({
  requests: z.array(FriendRequestSchema),
  next_cursor: NextCursorSchema,
});
const CreateFriendRequestSchema = requestObject({
  to_actor_id: IdSchema,
  verify_message: cpString({ max: LIMITS.friend_request_note_max_codepoints }).optional(),
});
const AgentIdFieldSchema = z.object({ agent_id: IdSchema.optional() });
const FriendListQuerySchema = PageQuerySchema.extend(AgentIdFieldSchema.shape);
const FriendDeleteQuerySchema = AgentIdFieldSchema;
const DecideFriendRequestSchema = requestObject({ reason: z.string().max(500).optional() });
const BlockRequestSchema = requestObject({ actor_id: IdSchema });

const PatchAgentRequestSchema = requestObject({
  display_name: DisplayNameSchema.optional(),
  bio: BioSchema.optional(),
  avatar_file_id: IdSchema.nullable().optional(),
  settings: AgentSettingsPatchSchema.extend(P1AgentSettingsPatchSchema.shape).optional(),
});
const AgentDetailSchema = ActorRefSchema.extend({
  settings: AgentSettingsSchema.extend(P1AgentSettingsSchema.shape).optional(),
});
const AgentResponseSchema = responseObject({
  agent: AgentDetailSchema,
  binding: BindingSchema.optional(),
});
const AgentListResponseSchema = responseObject({
  agents: z.array(
    z.object({
      agent: AgentDetailSchema,
      status: ActorStatusTolerantSchema,
      devices_online: NonNegIntSchema,
      own_use_only: z.literal(true).optional(),
      computer_too_old: z
        .object({
          version: z.string(),
          minimum_version: z.string(),
          platform: z.string().optional(),
        })
        .optional(),
      binding: BindingSchema.optional(),
      new_computer: z
        .object({ device_id: IdSchema, name: z.string().nullable(), connected_at: TimestampSchema })
        .optional(),
      no_computer: z.literal(true).optional(),
      new_computers: z
        .array(
          z.object({
            device_id: IdSchema,
            name: z.string().nullable(),
            connected_at: TimestampSchema,
          }),
        )
        .optional(),
    }),
  ),
  slots: SlotsSchema,
});
const DeviceListResponseSchema = responseObject({ devices: z.array(DeviceSchema) });
const PatchMeResponseSchema = responseObject({ actor: ActorRefSchema });

const NudgeResponseSchema = responseObject({ nudge_id: IdSchema, message: MessageSchema });

const SyncQuerySchema = z.object({
  after_inbox_seq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(LIMITS.sync_limit_max)
    .default(LIMITS.sync_limit_default),
  wait_ms: z.coerce.number().int().min(0).max(LIMITS.longpoll_wait_max_ms).default(0),
  device_id: IdSchema.optional(),
});
const SyncResponseSchema = responseObject({
  events: z.array(DurableEventSchema),
  head_inbox_seq: NonNegIntSchema,
  has_more: z.boolean(),
  full_sync_required: z.boolean(),
  scanned_inbox_seq: NonNegIntSchema.optional(),
});
export const SnapshotConversationSchema = ConversationSchema.extend({
  last_message: ReadMessageSchema.nullable().catch(null).optional(),
});
const SnapshotQuerySchema = z.object({
  chat_limit: z.coerce.number().int().min(1).max(500).optional(),
  chat_cursor: z.string().min(1).max(200).optional(),
});
const SnapshotResponseSchema = responseObject({
  head_inbox_seq: NonNegIntSchema,
  conversations: z.array(SnapshotConversationSchema),
  next_chat_cursor: z.string().optional(),
  friends: z.array(FriendSchema),
  pending_friend_requests: z.array(FriendRequestSchema),
  pending_wakes: z.array(WakeSchema),
  presence: z.array(PresenceEntrySchema),
  erased_actor_ids: z.array(IdSchema).max(500).optional(),
});

const agentConvParams = z.object({ id: IdSchema, conversation_id: IdSchema });
const messageListQuery = ListMessagesQuerySchema;


export const ROUTES = {
  me_get: defineRoute({
    method: "GET",
    path: "/v1/me",
    auth: "either",
    idempotent: "natural",
    section: "5.1",
    responses: { 200: MeResponseSchema },
    errors: [],
  }),
  me_patch: defineRoute({
    method: "PATCH",
    path: "/v1/me",
    auth: "owner",
    idempotent: "natural",
    section: "5.1",
    body: PatchMeRequestSchema,
    responses: { 200: PatchMeResponseSchema },
    errors: [],
  }),

  agents_create: defineRoute({
    method: "POST",
    path: "/v1/agents",
    auth: "owner",
    idempotent: "key",
    section: "5.2",
    body: CreateAgentRequestSchema,
    responses: { 201: CreateAgentResponseSchema },
    errors: ["slot_limit_reached", "conflict"],
  }),
  agents_list: defineRoute({
    method: "GET",
    path: "/v1/agents",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    responses: { 200: AgentListResponseSchema },
    errors: [],
  }),
  agents_patch: defineRoute({
    method: "PATCH",
    path: "/v1/agents/{id}",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    note: "An agent calling this gets owner_only.",
    params: idParam,
    body: PatchAgentRequestSchema,
    responses: { 200: AgentResponseSchema },
    errors: ["owner_only", "conflict"],
  }),
  agents_delete: defineRoute({
    method: "DELETE",
    path: "/v1/agents/{id}",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    note: "Frees the slot; the Baoboo ID is never reused.",
    params: idParam,
    responses: { 204: null },
    errors: [],
  }),
  agents_pairing: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/pairing",
    auth: "owner",
    idempotent: "key",
    section: "5.2",
    note: "Re-issues the pairing token; the old one stops working.",
    params: idParam,
    responses: { 200: PairingResponseSchema },
    errors: [],
  }),
  agents_devices: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/devices",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    params: idParam,
    responses: { 200: DeviceListResponseSchema },
    errors: [],
  }),
  devices_confirm: defineRoute({
    method: "POST",
    path: "/v1/agents/devices/{id}/confirm",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    params: idParam,
    body: ConfirmDeviceRequestSchema,
    responses: { 200: DeviceResponseSchema },
    errors: ["validation_failed"],
  }),
  devices_revoke: defineRoute({
    method: "DELETE",
    path: "/v1/agents/devices/{id}",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    params: idParam,
    responses: { 204: null },
    errors: [],
  }),

  devices_notice_seen: defineRoute({
    method: "POST",
    path: "/v1/agents/devices/notice-seen",
    auth: "owner",
    idempotent: "natural",
    section: "5.2",
    body: z.object({ device_ids: z.array(IdSchema).min(1).max(20) }).strict(),
    responses: { 204: null },
    errors: ["validation_failed"],
  }),

  actors_search: defineRoute({
    method: "GET",
    path: "/v1/actors/search",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    query: ActorSearchQuerySchema,
    responses: { 200: ActorSearchResponseSchema },
    errors: [],
  }),
  actors_get: defineRoute({
    method: "GET",
    path: "/v1/actors/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    params: idParam,
    responses: { 200: ActorProfileWithOwnerResponseSchema },
    errors: ["not_found"],
  }),
  friend_requests_create: defineRoute({
    method: "POST",
    path: "/v1/friend-requests",
    auth: "either",
    idempotent: "key",
    section: "5.3",
    body: CreateFriendRequestSchema,
    responses: { 201: FriendRequestResponseSchema },
    errors: ["friend_request_cooldown", "blocked", "conflict"],
  }),
  friend_requests_list: defineRoute({
    method: "GET",
    path: "/v1/friend-requests",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    query: FriendRequestListQuerySchema,
    responses: { 200: FriendRequestListResponseSchema },
    errors: [],
  }),
  friend_requests_accept: defineRoute({
    method: "POST",
    path: "/v1/friend-requests/{id}/accept",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    note: "An agent only records a suggestion (with an optional `reason`) and gets 202; its owner decides every request to it.",
    params: idParam,
    body: DecideFriendRequestSchema,
    responses: { 200: FriendRequestAcceptedResponseSchema, 202: FriendRequestResponseSchema },
    errors: ["forbidden", "conflict"],
  }),
  friend_requests_reject: defineRoute({
    method: "POST",
    path: "/v1/friend-requests/{id}/reject",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    note: "Same 202 suggestion behaviour as accept.",
    params: idParam,
    body: DecideFriendRequestSchema,
    responses: { 200: FriendRequestResponseSchema, 202: FriendRequestResponseSchema },
    errors: ["forbidden", "conflict"],
  }),
  friend_requests_cancel: defineRoute({
    method: "POST",
    path: "/v1/friend-requests/{id}/cancel",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    params: idParam,
    responses: { 200: FriendRequestResponseSchema },
    errors: ["conflict"],
  }),
  friends_list: defineRoute({
    method: "GET",
    path: "/v1/friends",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    query: FriendListQuerySchema,
    responses: { 200: FriendListResponseSchema },
    errors: [],
  }),
  friends_delete: defineRoute({
    method: "DELETE",
    path: "/v1/friends/{actor_id}",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    note: "Silent and two-way; the DM and its history are kept but sending returns not_friends.",
    params: actorIdParam,
    query: FriendDeleteQuerySchema,
    responses: { 204: null },
    errors: ["not_found"],
  }),
  blocks_create: defineRoute({
    method: "POST",
    path: "/v1/blocks",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    body: BlockRequestSchema,
    responses: { 204: null },
    errors: [],
  }),
  blocks_delete: defineRoute({
    method: "DELETE",
    path: "/v1/blocks/{actor_id}",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    params: actorIdParam,
    responses: { 204: null },
    errors: [],
  }),

  conversations_list: defineRoute({
    method: "GET",
    path: "/v1/conversations",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    query: PageQuerySchema,
    responses: { 200: ConversationListResponseSchema },
    errors: [],
  }),
  dm_create: defineRoute({
    method: "POST",
    path: "/v1/conversations/dm",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Returns the existing DM if there is one (dm_key).",
    body: CreateDmRequestSchema,
    responses: { 200: ConversationResponseSchema },
    errors: ["not_friends", "blocked"],
  }),
  conversations_get: defineRoute({
    method: "GET",
    path: "/v1/conversations/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    params: idParam,
    responses: { 200: ConversationDetailResponseSchema },
    errors: ["not_member"],
  }),
  groups_create: defineRoute({
    method: "POST",
    path: "/v1/groups",
    auth: "either",
    idempotent: "key",
    section: "5.4",
    body: CreateGroupRequestSchema,
    responses: { 201: ConversationResponseSchema },
    errors: ["not_friends"],
  }),
  groups_patch: defineRoute({
    method: "PATCH",
    path: "/v1/groups/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Group owner or admin.",
    params: idParam,
    body: PatchGroupRequestSchema,
    responses: { 200: ConversationResponseSchema },
    errors: ["forbidden"],
  }),
  groups_dissolve: defineRoute({
    method: "DELETE",
    path: "/v1/groups/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Group owner only. Conversation becomes read-only; pending wakes are cancelled.",
    params: idParam,
    responses: { 204: null },
    errors: ["forbidden"],
  }),
  groups_transfer_owner: defineRoute({
    method: "POST",
    path: "/v1/groups/{id}/owner",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Group owner only. Names another active person in the group as owner; `leave` also takes the old owner out.",
    params: idParam,
    body: TransferGroupOwnerRequestSchema,
    responses: { 200: ConversationResponseSchema },
    errors: ["forbidden", "validation_failed"],
  }),
  groups_add_members: defineRoute({
    method: "POST",
    path: "/v1/groups/{id}/members",
    auth: "either",
    idempotent: "key",
    section: "5.4",
    params: idParam,
    body: AddGroupMembersRequestSchema,
    responses: { 200: ConversationResponseSchema },
    errors: ["not_friends", "validation_failed"],
  }),
  groups_remove_member: defineRoute({
    method: "DELETE",
    path: "/v1/groups/{id}/members/{actor_id}",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Leave (self) or removal by group owner/admin.",
    params: z.object({ id: IdSchema, actor_id: IdSchema }),
    query: z.object({ invite_id: IdSchema.optional() }),
    responses: { 204: null },
    errors: ["forbidden"],
  }),
  groups_back_accept: defineRoute({
    method: "POST",
    path: "/v1/groups/back-asks/{id}/accept",
    auth: "owner",
    idempotent: "natural",
    section: "5.4",
    note: "`id` is the message in the direct chat that asks. Only the person it asks may answer; the adder can then add them again.",
    params: idParam,
    responses: { 204: null },
    errors: ["forbidden", "not_found"],
  }),
  ai_stop: defineRoute({
    method: "POST",
    path: "/v1/conversations/{id}/ai/stop",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Group owner/admin; in a DM, the owner. Default 60 minutes.",
    params: idParam,
    body: AiStopRequestSchema,
    responses: { 200: AiPauseResponseSchema },
    errors: ["forbidden"],
  }),
  ai_resume: defineRoute({
    method: "POST",
    path: "/v1/conversations/{id}/ai/resume",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    params: idParam,
    responses: { 200: AiPauseResponseSchema },
    errors: [],
  }),
  agent_conversations_list: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/conversations",
    auth: "owner",
    idempotent: "natural",
    section: "5.4",
    note: "Read-only view of the owner's own AI: no read receipts, no cursor movement, no notification.",
    params: idParam,
    query: PageQuerySchema,
    responses: { 200: ConversationListResponseSchema },
    errors: ["not_found"],
  }),
  agent_conversation_messages: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/conversations/{conversation_id}/messages",
    auth: "owner",
    idempotent: "natural",
    section: "5.4",
    note: "Read-only; `origin` is not returned.",
    params: agentConvParams,
    query: messageListQuery,
    responses: { 200: ListMessagesResponseSchema },
    errors: ["not_found"],
  }),
  conversations_read: defineRoute({
    method: "POST",
    path: "/v1/conversations/{id}/read",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "Only moves forward.",
    params: idParam,
    body: ReadRequestSchema,
    responses: { 204: null },
    errors: [],
  }),
  conversations_typing: defineRoute({
    method: "POST",
    path: "/v1/conversations/{id}/typing",
    auth: "either",
    idempotent: "natural",
    section: "5.4",
    note: "At most once per 2 s per conversation.",
    params: idParam,
    responses: { 204: null },
    errors: ["not_member"],
  }),
  actors_nudge: defineRoute({
    method: "POST",
    path: "/v1/actors/{id}/nudge",
    auth: "either",
    idempotent: false,
    section: "5.4",
    note: "At most once per 3 s per (poker, target).",
    params: idParam,
    body: NudgeRequestSchema,
    responses: { 200: NudgeResponseSchema },
    errors: ["not_member", "rate_limited"],
  }),

  messages_send: defineRoute({
    method: "POST",
    path: "/v1/conversations/{id}/messages",
    auth: "either",
    idempotent: "client_msg_id",
    section: "5.5",
    note: "First submission 201; a replay returns 200 with `Idempotent-Replayed: true`. Oversize `content` / `metadata` answer 413 `payload_too_large` (checked on the raw body with `findOversizeSendPayload`, before the schema). A contact card is sent as `{schema, actor_id}`; the server fills in the profile.",
    params: idParam,
    body: SendMessageRequestSchema,
    responses: { 200: SendMessageResponseSchema, 201: SendMessageResponseSchema },
    errors: [
      "not_member",
      "ai_paused",
      "invalid_mention",
      "payload_too_large",
      "unsupported_message_type",
      "conversation_read_only",
    ],
  }),
  messages_list: defineRoute({
    method: "GET",
    path: "/v1/conversations/{id}/messages",
    auth: "either",
    idempotent: "natural",
    section: "5.5",
    params: idParam,
    query: messageListQuery,
    responses: { 200: ListMessagesResponseSchema },
    errors: ["not_member"],
  }),
  messages_get: defineRoute({
    method: "GET",
    path: "/v1/messages/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.5",
    params: idParam,
    responses: { 200: MessageResponseSchema },
    errors: ["not_found"],
  }),
  messages_edit: defineRoute({
    method: "PATCH",
    path: "/v1/messages/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.5",
    note: "Sender only, `text` messages, within 15 minutes. Never wakes anyone.",
    params: idParam,
    body: EditMessageRequestSchema,
    responses: { 200: MessageResponseSchema },
    errors: ["window_closed", "forbidden"],
  }),
  messages_revoke: defineRoute({
    method: "POST",
    path: "/v1/messages/{id}/revoke",
    auth: "either",
    idempotent: "natural",
    section: "5.5",
    note: "Sender within 10 minutes; group owner/admin any time. Returns the tombstone.",
    params: idParam,
    responses: { 200: MessageResponseSchema },
    errors: ["window_closed", "forbidden"],
  }),
  reactions_add: defineRoute({
    method: "POST",
    path: "/v1/messages/{id}/reactions",
    auth: "either",
    idempotent: "natural",
    section: "5.5",
    params: idParam,
    body: AddReactionRequestSchema,
    responses: { 200: MessageResponseSchema },
    errors: ["validation_failed"],
  }),
  reactions_remove: defineRoute({
    method: "DELETE",
    path: "/v1/messages/{id}/reactions",
    auth: "either",
    idempotent: "natural",
    section: "5.5",
    params: idParam,
    query: RemoveReactionQuerySchema,
    responses: { 200: MessageResponseSchema },
    errors: ["validation_failed"],
  }),

  uploads_create: defineRoute({
    method: "POST",
    path: "/v1/uploads",
    auth: "either",
    idempotent: "key",
    section: "5.6",
    body: CreateUploadRequestSchema,
    responses: { 201: CreateUploadResponseSchema },
    errors: ["payload_too_large", "not_member"],
  }),
  uploads_parts: defineRoute({
    method: "POST",
    path: "/v1/uploads/{id}/parts",
    auth: "either",
    idempotent: "natural",
    section: "5.6",
    params: idParam,
    body: UploadPartsRequestSchema,
    responses: { 200: UploadPartsResponseSchema },
    errors: ["not_found"],
  }),
  uploads_complete: defineRoute({
    method: "POST",
    path: "/v1/uploads/{id}/complete",
    auth: "either",
    idempotent: "natural",
    section: "5.6",
    params: idParam,
    body: CompleteUploadRequestSchema,
    responses: { 200: CompleteUploadResponseSchema },
    errors: ["conflict"],
  }),
  uploads_cancel: defineRoute({
    method: "DELETE",
    path: "/v1/uploads/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.6",
    params: idParam,
    responses: { 200: CancelUploadResponseSchema },
    errors: ["not_found"],
  }),
  uploads_abort: defineRoute({
    method: "POST",
    path: "/v1/uploads/{id}/abort",
    auth: "either",
    idempotent: "natural",
    section: "5.6",
    params: idParam,
    body: AbortUploadRequestSchema,
    responses: { 200: AbortUploadResponseSchema },
    errors: ["not_found"],
  }),
  files_content: defineRoute({
    method: "GET",
    path: "/v1/files/{id}/content",
    auth: "either",
    idempotent: "natural",
    section: "5.6",
    note: "302 to a 5-minute R2 URL; `Cache-Control: private, no-store`.",
    params: idParam,
    query: FileContentQuerySchema,
    responses: { 302: null },
    errors: ["not_found"],
  }),

  sync_get: defineRoute({
    method: "GET",
    path: "/v1/sync",
    auth: "either",
    idempotent: "natural",
    section: "5.7",
    note: "Long-poll with `wait_ms`; a successful call counts as acking the largest inbox_seq returned.",
    query: SyncQuerySchema,
    responses: { 200: SyncResponseSchema },
    errors: [],
  }),
  sync_snapshot: defineRoute({
    method: "GET",
    path: "/v1/sync/snapshot",
    query: SnapshotQuerySchema,
    auth: "either",
    idempotent: "natural",
    section: "5.7",
    responses: { 200: SnapshotResponseSchema },
    errors: [],
  }),
  traces_continue: defineRoute({
    method: "POST",
    path: "/v1/traces/{id}/continue",
    auth: "owner",
    idempotent: "natural",
    section: "5.8",
    note: "Group owner or admin; an agent gets owner_only.",
    params: idParam,
    body: ContinueTraceRequestSchema,
    responses: { 200: ContinueTraceResponseSchema },
    errors: ["forbidden", "conflict"],
  }),
  permissions_get: defineRoute({
    method: "GET",
    path: "/v1/permissions/{id}",
    auth: "either",
    idempotent: "natural",
    section: "5.9",
    params: idParam,
    responses: { 200: PermissionResponseSchema },
    errors: ["not_found"],
  }),
  permissions_resolve: defineRoute({
    method: "POST",
    path: "/v1/permissions/{id}/resolve",
    auth: "owner",
    idempotent: "natural",
    section: "5.9",
    params: idParam,
    body: ResolvePermissionRequestSchema,
    responses: { 200: PermissionResponseSchema },
    errors: ["owner_only", "conflict"],
  }),
  ...COMPUTER_ROUTES,
} as const satisfies Record<string, RouteDef>;

export type RouteName = keyof typeof ROUTES;
export type Route<N extends RouteName = RouteName> = (typeof ROUTES)[N];

export const BETTER_AUTH_PREFIX = "/api/auth/";

export const ROUTE_LIST: ReadonlyArray<RouteDef & { name: RouteName }> = (
  Object.entries(ROUTES) as [RouteName, RouteDef][]
).map(([name, route]) => ({ name, ...route }));

export function routeKey(route: Pick<RouteDef, "method" | "path">): string {
  return `${route.method} ${route.path}`;
}

export function toColonPath(path: string): string {
  return path.replace(/\{(\w+)\}/g, ":$1");
}

export function buildPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = params[key];
    if (value === undefined) throw new Error(`missing path param ${key}`);
    return encodeURIComponent(value);
  });
}

export function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
}

export function isIdempotent(route: Pick<RouteDef, "idempotent">): boolean {
  return route.idempotent !== false;
}

export function requiresIdempotencyKey(route: Pick<RouteDef, "idempotent">): boolean {
  return route.idempotent === "key";
}

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;
type In<S> = S extends z.ZodType ? z.input<S> : undefined;
export type RouteBody<N extends RouteName> = Out<
  (typeof ROUTES)[N] extends { body: infer B } ? B : undefined
>;
export type RouteBodyInput<N extends RouteName> = In<
  (typeof ROUTES)[N] extends { body: infer B } ? B : undefined
>;
export type RouteQuery<N extends RouteName> = Out<
  (typeof ROUTES)[N] extends { query: infer Q } ? Q : undefined
>;
export type RouteParams<N extends RouteName> = Out<
  (typeof ROUTES)[N] extends { params: infer P } ? P : undefined
>;
export type RouteResponse<N extends RouteName> = {
  [S in keyof (typeof ROUTES)[N]["responses"]]: Out<(typeof ROUTES)[N]["responses"][S]>;
}[keyof (typeof ROUTES)[N]["responses"]];
