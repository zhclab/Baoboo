// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { DeviceSchema } from "./auth.js";
import {
  ConversationSchema,
  NudgeStatusSchema,
  PresenceActivityTolerantSchema,
  PresenceStateTolerantSchema,
} from "./conversations.js";
import { FriendRequestSchema } from "./actors.js";
import { HANDLE_RE, IdSchema, SeqSchema, TimestampSchema, tolerantEnum } from "./common.js";
import { ReadMessageSchema } from "./messages.js";
import {
  PermissionDecisionTolerantSchema,
  PermissionRequestSchema,
  PermissionScopeTolerantSchema,
} from "./permissions.js";
import { WakeCancelReasonTolerantSchema, WakeSchema } from "./wakes.js";
import {
  GroupAiChangedPayloadSchema,
  AiLinkGroupAskedPayloadSchema,
  AiLinkJoinedPayloadSchema,
  AiLinkRemovedAskedPayloadSchema,
} from "./ai-links.js";


export const MESSAGE_UPDATE_CHANGES = [
  "edited",
  "recalled",
  "reactions",
  "card_state",
  "attachments",
  "answer_note",
] as const;
export const MessageUpdateChangeSchema = tolerantEnum(MESSAGE_UPDATE_CHANGES);

export const CONVERSATION_CHANGES = [
  "created",
  "name",
  "members",
  "max_ai_hops",
  "max_wakes_per_trace",
  "default_responder",
  "ai_paused",
  "read",
  "dissolved",
  "owner",
] as const;
export const ConversationChangeSchema = tolerantEnum(CONVERSATION_CHANGES);

export const DEVICE_CHANGES = ["pending_confirm", "confirmed", "revoked"] as const;
export const DeviceChangeSchema = tolerantEnum(DEVICE_CHANGES);

const MessageNewPayload = z.object({ message: ReadMessageSchema });
const MessageUpdatedPayload = z.object({
  change: MessageUpdateChangeSchema,
  message: ReadMessageSchema,
});
const ConversationUpdatedPayload = z.object({
  change: z.array(ConversationChangeSchema),
  conversation: ConversationSchema,
  left_actor_ids: z.array(IdSchema).optional(),
});
const FriendRequestPayload = z.object({ request: FriendRequestSchema });
const FriendAcceptedPayload = z.object({
  request: FriendRequestSchema,
  conversation_id: IdSchema,
  via_invite_link: z.boolean().optional(),
});
export const FRIEND_REMOVED_REASONS = ["deleted", "unfriended"] as const;
const FriendRemovedPayload = z.object({
  friend_id: IdSchema,
  reason: tolerantEnum(FRIEND_REMOVED_REASONS),
  owner_removed: z.object({ baoboo_id: z.string().regex(HANDLE_RE) }).optional(),
  request_id: IdSchema.optional(),
});
const FriendRestoredPayload = z.object({
  friend_id: IdSchema,
  removed_seq: SeqSchema,
});
const WakeAssignedPayload = z.object({ wake: WakeSchema });
const WakeCancelledPayload = z.object({
  wake_id: IdSchema,
  reason: WakeCancelReasonTolerantSchema,
});
const PermissionRequestPayload = z.object({ request: PermissionRequestSchema });
const PermissionResolvedPayload = z.object({
  request_id: IdSchema,
  decision: PermissionDecisionTolerantSchema,
  scope: PermissionScopeTolerantSchema.nullable(),
  resolved_by: IdSchema.nullable(),
});
const DeviceUpdatedPayload = z.object({ device: DeviceSchema, change: DeviceChangeSchema });

const DeviceRevokedPayload = z.object({
  device_id: IdSchema,
  reason: z.string().max(40).optional(),
});
const PresencePayload = z.object({
  actor_id: IdSchema,
  state: PresenceStateTolerantSchema,
  activity: PresenceActivityTolerantSchema,
  at: TimestampSchema,
  own_use_only: z.literal(true).optional().catch(undefined),
});
const TypingPayload = z.object({ actor_id: IdSchema });
const NudgeRequestPayload = z.object({
  nudge_id: IdSchema,
  from_actor_id: IdSchema,
  conversation_id: IdSchema,
});
const NudgeReplyPayload = z.object({
  nudge_id: IdSchema,
  target_actor_id: IdSchema,
  status: NudgeStatusSchema,
});
const AuthExpiringPayload = z.object({ expires_at: TimestampSchema });
const SyncRequiredPayload = z.object({ reason: z.string() });


function durable<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({
    t: z.literal("event"),
    v: z.literal(1),
    inbox_seq: SeqSchema,
    type: z.literal(type),
    created_at: TimestampSchema,
    conversation_id: IdSchema.optional(),
    payload,
  });
}

export const MessageNewEventSchema = durable("message.new", MessageNewPayload);
export const MessageUpdatedEventSchema = durable("message.updated", MessageUpdatedPayload);
export const ConversationUpdatedEventSchema = durable(
  "conversation.updated",
  ConversationUpdatedPayload,
);
export const FriendRequestEventSchema = durable("friend.request", FriendRequestPayload);
export const FriendAcceptedEventSchema = durable("friend.accepted", FriendAcceptedPayload);
const ActorErasedPayload = z.object({ actor_id: IdSchema });
export const FriendRemovedEventSchema = durable("friend.removed", FriendRemovedPayload);
export const ActorErasedEventSchema = durable("actor.erased", ActorErasedPayload);
export const FriendRestoredEventSchema = durable("friend.restored", FriendRestoredPayload);
export const WakeAssignedEventSchema = durable("wake.assigned", WakeAssignedPayload);
export const WakeCancelledEventSchema = durable("wake.cancelled", WakeCancelledPayload);
export const PermissionRequestEventSchema = durable("permission.request", PermissionRequestPayload);
export const PermissionResolvedEventSchema = durable(
  "permission.resolved",
  PermissionResolvedPayload,
);
export const DeviceUpdatedEventSchema = durable("device.updated", DeviceUpdatedPayload);
export const AiLinkJoinedEventSchema = durable("ai_link.joined", AiLinkJoinedPayloadSchema);
export const AiLinkRemovedAskedEventSchema = durable(
  "ai_link.removed_asked",
  AiLinkRemovedAskedPayloadSchema,
);

export const AiLinkGroupAskedEventSchema = durable(
  "ai_link.group_asked",
  AiLinkGroupAskedPayloadSchema,
);

export const GroupAiChangedEventSchema = durable("group.ai_changed", GroupAiChangedPayloadSchema);

export const DURABLE_EVENT_TYPES = [
  "message.new",
  "message.updated",
  "conversation.updated",
  "friend.request",
  "friend.accepted",
  "friend.removed",
  "friend.restored",
  "actor.erased",
  "wake.assigned",
  "wake.cancelled",
  "permission.request",
  "permission.resolved",
  "device.updated",
  "ai_link.joined",
  "ai_link.removed_asked",
  "ai_link.group_asked",
  "group.ai_changed",
] as const;
export type DurableEventType = (typeof DURABLE_EVENT_TYPES)[number];

export const KnownDurableEventSchema = z.discriminatedUnion("type", [
  MessageNewEventSchema,
  MessageUpdatedEventSchema,
  ConversationUpdatedEventSchema,
  FriendRequestEventSchema,
  FriendAcceptedEventSchema,
  FriendRemovedEventSchema,
  FriendRestoredEventSchema,
  ActorErasedEventSchema,
  WakeAssignedEventSchema,
  WakeCancelledEventSchema,
  PermissionRequestEventSchema,
  PermissionResolvedEventSchema,
  DeviceUpdatedEventSchema,
  AiLinkJoinedEventSchema,
  AiLinkRemovedAskedEventSchema,
  AiLinkGroupAskedEventSchema,
  GroupAiChangedEventSchema,
]);
export type KnownDurableEvent = z.infer<typeof KnownDurableEventSchema>;
export type DurableEventOf<T extends DurableEventType> = Extract<KnownDurableEvent, { type: T }>;

export function isDurableEventType(type: string): type is DurableEventType {
  return (DURABLE_EVENT_TYPES as readonly string[]).includes(type);
}

export const UnknownDurableEventSchema = z.object({
  t: z.literal("event"),
  v: z.literal(1),
  inbox_seq: SeqSchema,
  type: z.string().refine((t) => !isDurableEventType(t), "known event type"),
  created_at: TimestampSchema,
  conversation_id: IdSchema.optional(),
  payload: z.unknown(),
});
export type UnknownEvent = z.infer<typeof UnknownDurableEventSchema>;

const UnreadableMessageEventSchema = UnknownDurableEventSchema.extend({
  type: z.enum(["message.new", "message.updated"]),
}).transform((event): UnknownEvent => ({ ...event, type: "message.unavailable", payload: {} }));

export const DurableEventSchema = z.union([
  KnownDurableEventSchema,
  UnknownDurableEventSchema,
  UnreadableMessageEventSchema,
]);
export type DurableEvent = z.infer<typeof DurableEventSchema>;

export function isKnownDurableEvent(e: DurableEvent): e is KnownDurableEvent {
  return isDurableEventType(e.type);
}


function ephemeral<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({
    t: z.literal("ephemeral"),
    v: z.literal(1),
    type: z.literal(type),
    created_at: TimestampSchema,
    conversation_id: IdSchema.optional(),
    payload,
  });
}

export const DeviceRevokedEventSchema = ephemeral("device.revoked", DeviceRevokedPayload);
export const PresenceEventSchema = ephemeral("presence", PresencePayload);
export const TypingEventSchema = ephemeral("typing", TypingPayload);
export const NudgeRequestEventSchema = ephemeral("nudge.request", NudgeRequestPayload);
export const NudgeReplyEventSchema = ephemeral("nudge.reply", NudgeReplyPayload);
export const AuthExpiringEventSchema = ephemeral("auth.expiring", AuthExpiringPayload);
export const SyncRequiredEventSchema = ephemeral("sync.required", SyncRequiredPayload);

export const EPHEMERAL_EVENT_TYPES = [
  "device.revoked",
  "presence",
  "typing",
  "nudge.request",
  "nudge.reply",
  "auth.expiring",
  "sync.required",
] as const;
export type EphemeralEventType = (typeof EPHEMERAL_EVENT_TYPES)[number];

export const KnownEphemeralEventSchema = z.discriminatedUnion("type", [
  DeviceRevokedEventSchema,
  PresenceEventSchema,
  TypingEventSchema,
  NudgeRequestEventSchema,
  NudgeReplyEventSchema,
  AuthExpiringEventSchema,
  SyncRequiredEventSchema,
]);
export type KnownEphemeralEvent = z.infer<typeof KnownEphemeralEventSchema>;
export type EphemeralEventOf<T extends EphemeralEventType> = Extract<
  KnownEphemeralEvent,
  { type: T }
>;

export function isEphemeralEventType(type: string): type is EphemeralEventType {
  return (EPHEMERAL_EVENT_TYPES as readonly string[]).includes(type);
}

export const UnknownEphemeralEventSchema = z.object({
  t: z.literal("ephemeral"),
  v: z.literal(1),
  type: z.string().refine((t) => !isEphemeralEventType(t), "known event type"),
  created_at: TimestampSchema,
  conversation_id: IdSchema.optional(),
  payload: z.unknown(),
});
export type UnknownEphemeralEvent = z.infer<typeof UnknownEphemeralEventSchema>;

export const EphemeralEventSchema = z.union([
  KnownEphemeralEventSchema,
  UnknownEphemeralEventSchema,
]);
export type EphemeralEvent = z.infer<typeof EphemeralEventSchema>;

export function isKnownEphemeralEvent(e: EphemeralEvent): e is KnownEphemeralEvent {
  return isEphemeralEventType(e.type);
}
