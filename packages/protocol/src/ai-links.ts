// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  IdSchema,
  Sha256HexSchema,
  TimestampSchema,
  requestObject,
  responseObject,
} from "./common.js";
import { ActorProfileResponseSchema } from "./actors.js";
import { defineRoute } from "./route-def.js";

export const AI_LINK_CAPABILITY = "ai_link.v1" as const;
export const ASKLINK_DEVICE_CAPABILITY = "asklink.v1" as const;
export const LINKASK_DEVICE_CAPABILITY = "linkask.v1" as const;
export const LINKHELD_DEVICE_CAPABILITY = "linkheld.v1" as const;

export const AI_LINK_LIMITS = {
  unknown_codes_per_minute: 30,
  known_previews_per_minute: 300,
  joins_per_hour: 30,
  burst_notice: 20,
  push_interval_ms: 60_000,
  signed_out_max: 500,
} as const;

export const AI_LINK_CODE_LENGTH = 20;
export const AiLinkCodeSchema = z.string().regex(/^[a-z2-7]{20}$/);
export type AiLinkCode = z.infer<typeof AiLinkCodeSchema>;

export function parseAiLinkCode(input: string): AiLinkCode | null {
  const s = input.trim();
  if (s.length === 0 || s.length > 2048) return null;
  const bare = s.toLowerCase();
  if (AiLinkCodeSchema.safeParse(bare).success) return bare;
  let path: string;
  try {
    path = new URL(s, "https://x.invalid").pathname;
  } catch {
    return null;
  }
  const m = /^\/a\/([A-Za-z2-7]{20})\/?$/.exec(path);
  return m ? m[1]!.toLowerCase() : null;
}

export function aiLinkUrl(webOrigin: string, code: AiLinkCode): string {
  return `${webOrigin.replace(/\/+$/, "")}/a/${code}`;
}

export const AI_LINK_ANSWER_STATES = [
  "ready",
  "computer_off",
  "not_shared",
  "codex",
  "friends_off",
  "confirm_each",
  "update_needed",
  "no_computer",
  "not_ready",
] as const;
export const AiLinkAnswerStateSchema = z.enum(AI_LINK_ANSWER_STATES);
export type AiLinkAnswerState = z.infer<typeof AiLinkAnswerStateSchema>;

export const AI_LINK_SIGNED_OUT = ["yes", "no", "unknown"] as const;
export const AiLinkSignedOutSchema = z.enum(AI_LINK_SIGNED_OUT);
export type AiLinkSignedOut = z.infer<typeof AiLinkSignedOutSchema>;

export const AiLinkComputerSchema = z.object({ id: IdSchema, name: z.string() });

export const AiLinkSchema = z.object({
  on: z.boolean(),
  url: z.string(),
  created_at: TimestampSchema,
  renew_target: Sha256HexSchema.optional(),
  joined: z.int().min(0),
  ask_right_away: z.boolean().optional(),
  earlier_confirm_each: z.int().min(0).optional(),
});
export type AiLink = z.infer<typeof AiLinkSchema>;

export const GetAiLinkResponseSchema = responseObject({
  link: AiLinkSchema.nullable(),
  answer_state: AiLinkAnswerStateSchema,
  computer: AiLinkComputerSchema.nullable(),
  ask_right_away_fixed: z.literal(true).optional(),
  computer_confirms_each: z.literal(true).optional(),
  ask_unavailable: z.literal(true).optional(),
  ask_reason: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .optional()
    .catch(undefined),
});
export type GetAiLinkResponse = z.infer<typeof GetAiLinkResponseSchema>;
export const PutAiLinkRequestSchema = requestObject({
  on: z.boolean().optional(),
  ask_right_away: z.boolean().optional(),
}).refine((b) => b.on !== undefined || b.ask_right_away !== undefined, {
  message: "on or ask_right_away is required",
});

export const RenewCurrentAiLinkRequestSchema = requestObject({ renew_target: Sha256HexSchema });

export const EnsureAiLinkRequestSchema = requestObject({
  ask_right_away: z.boolean().optional(),
});

export const AiLinkJoinRowSchema = z.object({
  actor: ActorRefSchema,
  joined_at: TimestampSchema,
  state: z.enum(["joined", "left"]),
  signed_out: AiLinkSignedOutSchema,
  made_owner_friend: z.boolean(),
  ask_only: z.boolean().optional(),
});
export const AiLinkRemovedRowSchema = z.object({
  actor: ActorRefSchema,
  removed_at: TimestampSchema,
  restored_at: TimestampSchema.nullable(),
  signed_out: AiLinkSignedOutSchema,
});
export const AiLinkJoinsResponseSchema = responseObject({
  joined: z.array(AiLinkJoinRowSchema),
  removed: z.array(AiLinkRemovedRowSchema),
  computer: AiLinkComputerSchema.nullable(),
});
export type AiLinkJoinsResponse = z.infer<typeof AiLinkJoinsResponseSchema>;

export const AiLinkRemoveRequestSchema = z.union([
  requestObject({ actor_id: IdSchema }),
  requestObject({ joined_after: TimestampSchema }),
]);
export const AiLinkRemoveResponseSchema = responseObject({
  removed: z.array(z.object({ actor_id: IdSchema, ended_owner_friendship: z.boolean() })),
});
export const AiLinkRestoreRequestSchema = requestObject({ actor_id: IdSchema });
export const AiLinkRestoreResponseSchema = responseObject({
  signed_out: AiLinkSignedOutSchema,
  owner_friendship_restored: z.boolean(),
  answer_state: AiLinkAnswerStateSchema,
  computer: AiLinkComputerSchema.nullable(),
  computer_too_old: z.boolean(),
  offer_sent: z.literal(true).optional(),
});

export const AiOfferRequestSchema = requestObject({ actor_id: IdSchema });
export const AiOfferResponseSchema = responseObject({
  offer_sent: z.literal(true),
  request_id: IdSchema,
});

export const AiLinkCodeRequestSchema = requestObject({ code: AiLinkCodeSchema });
const LinkPartySchema = z.object({
  id: IdSchema,
  display_name: z.string(),
  handle: z.string(),
  avatar_file_id: IdSchema.nullable(),
});
export const AI_LINK_OWNER_FRIEND_ON_JOIN = ["already", "yes", "no"] as const;
export type AiLinkOwnerFriendOnJoin = (typeof AI_LINK_OWNER_FRIEND_ON_JOIN)[number];
export const AiLinkPreviewResponseSchema = responseObject({
  ai: LinkPartySchema,
  owner: LinkPartySchema.partial({ id: true, handle: true }),
  owner_friend_on_join: z.enum(AI_LINK_OWNER_FRIEND_ON_JOIN).optional(),
});
export const AiLinkJoinResponseSchema = responseObject({
  ai: LinkPartySchema,
  owner: LinkPartySchema,
  conversation_id: IdSchema,
  already_friends: z.boolean(),
  answer_state: AiLinkAnswerStateSchema,
  owner_friend: z.boolean().optional(),
});
export const AI_LINK_DEAD_REASONS = ["off", "replaced", "unavailable"] as const;
export const AI_LINK_JOIN_CONFLICTS = ["own_link", "removed"] as const;

export const ActorProfileWithOwnerResponseSchema = ActorProfileResponseSchema.extend({
  owner: z.object({ id: IdSchema, display_name: z.string(), handle: z.string() }).optional(),
  ais: z
    .array(z.object({ actor: ActorRefSchema, is_friend: z.boolean(), requested: z.boolean() }))
    .optional(),
});

export const AI_LINK_JOINED_EVENT = "ai_link.joined" as const;
export const AiLinkJoinedPayloadSchema = z.object({
  ai_id: IdSchema,
  actor: ActorRefSchema,
  last_hour: z.int().min(1),
});

export const AI_LINK_REMOVED_ASKED_EVENT = "ai_link.removed_asked" as const;
export const AiLinkRemovedAskedPayloadSchema = z.object({
  ai_id: IdSchema,
  actor: ActorRefSchema,
  conversation_id: IdSchema,
  conversation_name: z.string().max(200).nullable(),
});

export const AI_LINK_GROUP_ASKED_EVENT = "ai_link.group_asked" as const;
export const AiLinkGroupAskedPayloadSchema = AiLinkRemovedAskedPayloadSchema.extend({
  cause: z.enum(["stranger_reads"]).optional(),
});

export const GROUP_AI_CHANGED_EVENT = "group.ai_changed" as const;
export const GroupAiChangedPayloadSchema = z.object({
  ai_id: IdSchema,
  actor: ActorRefSchema,
  conversation_id: IdSchema,
  conversation_name: z.string().max(200).nullable(),
  change: z.enum(["added", "removed"]),
});

export const AI_LINK_TEXT = {
  owner_chat_line: "{name} joined with {ai}'s link. You are now friends.",
  notice: "{name} joined with {ai}'s link.",
  notice_burst: "{n} people joined with {ai}'s link in the last hour.",
} as const;

const aiParam = z.object({ id: IdSchema });

export const AI_LINK_ROUTES = {
  ai_link_get: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/link",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    note: "The owner's signed-in session only; never a device or connector token.",
    params: aiParam,
    responses: { 200: GetAiLinkResponseSchema },
    errors: ["owner_only", "not_found"],
  }),
  ai_link_put: defineRoute({
    method: "PUT",
    path: "/v1/agents/{id}/link",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    note: "The first `on: true` makes the link. Off and on again is the same link. `ask_right_away`: whether people who join with it can ask before the owner confirms them on the computer; on by default.",
    params: aiParam,
    body: PutAiLinkRequestSchema,
    responses: { 200: GetAiLinkResponseSchema },
    errors: ["owner_only", "not_found"],
  }),
  ai_link_ensure: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/link/ensure",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    note: "Creates the first link only. Returns an existing link unchanged, even if it is off.",
    params: aiParam,
    body: EnsureAiLinkRequestSchema,
    responses: { 200: GetAiLinkResponseSchema },
    errors: ["owner_only", "not_found", "conflict"],
  }),
  ai_link_new: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/link/new",
    auth: "owner",
    idempotent: "key",
    section: "adding friends",
    note: "Replaces the code for good; people who joined stay. The new link is on.",
    params: aiParam,
    responses: { 200: GetAiLinkResponseSchema },
    errors: ["owner_only", "not_found"],
  }),
  ai_link_renew_current: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/link/renew-current",
    auth: "owner",
    idempotent: "key",
    section: "adding friends",
    note: "Replace only the same, still-active link the owner confirmed. Never changes a missing, turned-off or replaced link.",
    params: aiParam,
    body: RenewCurrentAiLinkRequestSchema,
    responses: { 200: GetAiLinkResponseSchema },
    errors: ["owner_only", "not_found", "conflict"],
  }),
  ai_link_joins: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/link/joins",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    params: aiParam,
    responses: { 200: AiLinkJoinsResponseSchema },
    errors: ["owner_only", "not_found"],
  }),
  ai_link_joins_remove: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/link/joins/remove",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    params: aiParam,
    body: AiLinkRemoveRequestSchema,
    responses: { 200: AiLinkRemoveResponseSchema },
    errors: ["owner_only", "not_found"],
  }),
  ai_link_joins_restore: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/link/joins/restore",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    params: aiParam,
    body: AiLinkRestoreRequestSchema,
    responses: { 200: AiLinkRestoreResponseSchema },
    errors: ["owner_only", "not_found", "blocked"],
  }),
  ai_offers_create: defineRoute({
    method: "POST",
    path: "/v1/agents/{id}/offers",
    auth: "owner",
    idempotent: "natural",
    section: "permissions",
    note: "New rule only (404 while it is off). 403 forbidden when the person is not the owner's friend; 409 conflict reason open_mine, open_theirs, already_friends or removed (use Add back).",
    params: aiParam,
    body: AiOfferRequestSchema,
    responses: { 200: AiOfferResponseSchema },
    errors: ["owner_only", "not_found", "forbidden", "conflict", "blocked"],
  }),
  ai_links_preview: defineRoute({
    method: "POST",
    path: "/v1/ai-links/preview",
    auth: "none",
    idempotent: "natural",
    section: "adding friends",
    note: "404 `not_found` with details.reason off, replaced or unavailable. Unknown codes: 30 a minute per address.",
    body: AiLinkCodeRequestSchema,
    responses: { 200: AiLinkPreviewResponseSchema },
    errors: ["not_found", "rate_limited"],
  }),
  ai_links_join: defineRoute({
    method: "POST",
    path: "/v1/ai-links/join",
    auth: "owner",
    idempotent: "natural",
    section: "adding friends",
    note: "A signed-in person only (never a device or connector token); a foreign Origin is refused. 409 `conflict` reason own_link or removed; 30 joins an hour per account.",
    body: AiLinkCodeRequestSchema,
    responses: { 200: AiLinkJoinResponseSchema },
    errors: ["not_found", "conflict", "blocked", "rate_limited", "forbidden"],
  }),
} as const;
