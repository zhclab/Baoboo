// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  IdSchema,
  TimestampSchema,
  requestObject,
  responseObject,
} from "./common.js";
import type { RouteDef } from "./http.js";

export const INVITE_LIMITS = {
  ttl_days: 14,
  max_uses_default: 20,
  max_uses_max: 50,
  open_links_max: 10,
} as const;

export const InviteTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const InviteSchema = z.object({
  id: IdSchema,
  created_at: TimestampSchema,
  expires_at: TimestampSchema,
  max_uses: z.int().min(1),
  uses: z.int().min(0),
  revoked_at: TimestampSchema.nullable(),
});
export type Invite = z.infer<typeof InviteSchema>;

export const CreateInviteRequestSchema = requestObject({
  max_uses: z.int().min(1).max(INVITE_LIMITS.max_uses_max).optional(),
});
export const CreateInviteResponseSchema = responseObject({
  invite: InviteSchema,
  token: InviteTokenSchema,
});
export const ListInvitesResponseSchema = responseObject({ invites: z.array(InviteSchema) });

export const InviteTokenRequestSchema = requestObject({ token: InviteTokenSchema });

export const INVITE_DEAD_REASONS = ["expired", "revoked", "used_up", "unavailable"] as const;

export const InvitePreviewResponseSchema = responseObject({
  inviter: z.object({ display_name: z.string(), avatar_file_id: IdSchema.nullable() }),
  expires_at: TimestampSchema,
  viewer: z.enum(["own", "friend", "none"]).optional(),
});

export const RedeemInviteResponseSchema = responseObject({
  friend: ActorRefSchema,
  conversation_id: IdSchema,
  already_friends: z.boolean(),
});

export const InviteRedemptionSchema = z.object({
  actor: ActorRefSchema,
  redeemed_at: TimestampSchema,
});
export type InviteRedemption = z.infer<typeof InviteRedemptionSchema>;

export const ListInviteRedemptionsResponseSchema = responseObject({
  redemptions: z.array(InviteRedemptionSchema),
  last_hour: z.int().min(0),
});
export type ListInviteRedemptionsResponse = z.infer<typeof ListInviteRedemptionsResponseSchema>;

export const INVITE_LINK_TEXT = {
  chat_line: "{name} joined with {inviter}'s invite link from {date}.",
} as const;

function defineRoute<const R extends RouteDef>(route: R): R {
  return route;
}
const idParam = z.object({ id: IdSchema });

export const INVITE_ROUTES = {
  invites_create: defineRoute({
    method: "POST",
    path: "/v1/invites",
    auth: "owner",
    idempotent: "key",
    section: "invites",
    note: "Rate limited (5 an hour, 20 a day per account); at most 10 open links. A keyed replay returns the original token. Older clients may omit the key.",
    body: CreateInviteRequestSchema,
    responses: { 201: CreateInviteResponseSchema },
    errors: ["rate_limited", "conflict"],
  }),
  invites_list: defineRoute({
    method: "GET",
    path: "/v1/invites",
    auth: "owner",
    idempotent: "natural",
    section: "invites",
    note: "The caller's own links without tokens: open links first, then the newest closed ones.",
    responses: { 200: ListInvitesResponseSchema },
    errors: [],
  }),
  invites_redemptions: defineRoute({
    method: "GET",
    path: "/v1/invites/{id}/redemptions",
    auth: "owner",
    idempotent: "natural",
    section: "invites",
    note: "Who joined through one of the caller's own links, newest first, with how many joined in the last hour.",
    params: idParam,
    responses: { 200: ListInviteRedemptionsResponseSchema },
    errors: ["not_found"],
  }),
  invites_revoke: defineRoute({
    method: "DELETE",
    path: "/v1/invites/{id}",
    auth: "owner",
    idempotent: "natural",
    section: "invites",
    params: idParam,
    responses: { 204: null },
    errors: ["not_found"],
  }),
  invites_preview: defineRoute({
    method: "POST",
    path: "/v1/invites/preview",
    auth: "none",
    idempotent: "natural",
    section: "invites",
    note: "Before sign-in: who invited you. The token travels in the body (never in a URL, so no log has it). 404 `not_found` with details.reason when the link is dead.",
    body: InviteTokenRequestSchema,
    responses: { 200: InvitePreviewResponseSchema },
    errors: ["not_found", "rate_limited"],
  }),
  invites_redeem: defineRoute({
    method: "POST",
    path: "/v1/invites/redeem",
    auth: "owner",
    idempotent: "natural",
    section: "invites",
    note: "Becomes friends with the inviter, both directions. Humans only; never touches an AI. Same 404 as the preview for a dead link.",
    body: InviteTokenRequestSchema,
    responses: { 200: RedeemInviteResponseSchema },
    errors: ["not_found", "blocked", "rate_limited"],
  }),
} as const;
