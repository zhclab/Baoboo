// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ChallengeRequestSchema,
  ChallengeResponseSchema,
  PairRequestSchema,
  PairResponseSchema,
  TokenRequestSchema,
  TokenResponseSchema,
} from "./auth.js";
import { NudgeReplyRequestSchema, PutPresenceRequestSchema } from "./conversations.js";
import { CreatePermissionRequestSchema, PermissionResponseSchema } from "./permissions.js";
import {
  ClaimWakeRequestSchema,
  ClaimWakeResponseSchema,
  DoneWakeRequestSchema,
  ListWakesQuerySchema,
  ListWakesResponseSchema,
  ReleaseWakeRequestSchema,
  RenewWakeRequestSchema,
  WakeResponseSchema,
} from "./wakes.js";
import { PutBindingRequestSchema, BindingResponseSchema } from "./session/binding.js";
import { PairStartRequestSchema, PairStartResponseSchema } from "./p1/connect.js";
import { defineRoute, idParam, type RouteDef } from "./route-def.js";
import { z } from "zod";
import { FriendPermissionsSchema, FriendSchema } from "./actors.js";
import { IdSchema, requestObject, responseObject } from "./common.js";

const actorIdParam = z.object({ actor_id: IdSchema });
const PatchFriendRequestSchema = requestObject({
  agent_id: IdSchema,
  permissions: FriendPermissionsSchema,
});
const FriendResponseSchema = responseObject({ friend: FriendSchema });
import { defineRoute as defineP1Route, key, type P1RouteDef } from "./p1/route-parts.js";

export const COMPUTER_ROUTES = {
  friends_patch: defineRoute({
    method: "PATCH",
    path: "/v1/friends/{actor_id}",
    auth: "owner",
    idempotent: "natural",
    section: "5.3",
    params: actorIdParam,
    body: PatchFriendRequestSchema,
    responses: { 200: FriendResponseSchema },
    errors: ["owner_only"],
  }),
  agents_pair: defineRoute({
    method: "POST",
    path: "/v1/agents/pair",
    auth: "none",
    idempotent: "key",
    section: "5.2",
    note: "Authenticated by the pairing token. 10 attempts per IP per minute. With `expected_owner_id`, a token of another account is refused (forbidden, details.reason other_account) before any device is registered.",
    body: PairRequestSchema,
    responses: { 202: PairResponseSchema },
    errors: ["not_found", "forbidden"],
  }),
  token_challenge: defineRoute({
    method: "POST",
    path: "/v1/agents/token/challenge",
    auth: "none",
    idempotent: false,
    section: "5.2",
    body: ChallengeRequestSchema,
    responses: { 200: ChallengeResponseSchema },
    errors: ["device_not_confirmed", "device_revoked"],
  }),
  token_issue: defineRoute({
    method: "POST",
    path: "/v1/agents/token",
    auth: "none",
    idempotent: false,
    section: "5.2",
    body: TokenRequestSchema,
    responses: { 200: TokenResponseSchema },
    errors: ["unauthenticated"],
  }),
  nudges_reply: defineRoute({
    method: "POST",
    path: "/v1/nudges/{id}/reply",
    auth: "agent",
    idempotent: "natural",
    section: "5.4",
    params: idParam,
    body: NudgeReplyRequestSchema,
    responses: { 204: null },
    errors: ["not_found"],
  }),
  presence_put: defineRoute({
    method: "PUT",
    path: "/v1/presence",
    auth: "agent",
    idempotent: "natural",
    section: "5.4",
    note: "Reverts to idle after 120 s.",
    body: PutPresenceRequestSchema,
    responses: { 204: null },
    errors: [],
  }),

  wakes_list: defineRoute({
    method: "GET",
    path: "/v1/wakes",
    auth: "agent",
    idempotent: "natural",
    section: "5.8",
    query: ListWakesQuerySchema,
    responses: { 200: ListWakesResponseSchema },
    errors: [],
  }),
  wakes_claim: defineRoute({
    method: "POST",
    path: "/v1/wakes/{id}/claim",
    auth: "agent",
    idempotent: "natural",
    section: "5.8",
    note: "A repeat claim from the same device returns the same lease.",
    params: idParam,
    body: ClaimWakeRequestSchema,
    responses: { 200: ClaimWakeResponseSchema },
    errors: ["wake_already_claimed", "not_found", "lease_expired"],
  }),
  wakes_renew: defineRoute({
    method: "POST",
    path: "/v1/wakes/{id}/renew",
    auth: "agent",
    idempotent: "natural",
    section: "5.8",
    params: idParam,
    body: RenewWakeRequestSchema,
    responses: { 200: WakeResponseSchema },
    errors: ["lease_expired"],
  }),
  wakes_done: defineRoute({
    method: "POST",
    path: "/v1/wakes/{id}/done",
    auth: "agent",
    idempotent: "natural",
    section: "5.8",
    params: idParam,
    body: DoneWakeRequestSchema,
    responses: { 200: WakeResponseSchema },
    errors: ["lease_expired"],
  }),
  wakes_release: defineRoute({
    method: "POST",
    path: "/v1/wakes/{id}/release",
    auth: "agent",
    idempotent: "natural",
    section: "5.8",
    params: idParam,
    body: ReleaseWakeRequestSchema,
    responses: { 200: WakeResponseSchema },
    errors: [],
  }),

  permissions_create: defineRoute({
    method: "POST",
    path: "/v1/permissions",
    auth: "agent",
    idempotent: "key",
    section: "5.9",
    body: CreatePermissionRequestSchema,
    responses: { 201: PermissionResponseSchema },
    errors: ["not_found"],
  }),
  permissions_withdraw: defineRoute({
    method: "POST",
    path: "/v1/permissions/{id}/withdraw",
    auth: "agent",
    idempotent: "natural",
    section: "5.9",
    params: idParam,
    responses: { 200: PermissionResponseSchema },
    errors: ["not_found"],
  }),
} as const satisfies Record<string, RouteDef>;

export const COMPUTER_SESSION_ROUTES = {
  binding_put: defineRoute({
    method: "PUT",
    path: "/v1/agents/{id}/binding",
    auth: "agent",
    idempotent: "natural",
    section: "A3.7",
    note: "The AI's own device token only; `{id}` must be that AI. Creates a PENDING request or reports state; never makes a binding effective.",
    params: idParam,
    body: PutBindingRequestSchema,
    responses: { 200: BindingResponseSchema },
    errors: ["forbidden", "conflict", "not_found"],
  }),
} as const satisfies Record<string, RouteDef>;

export const COMPUTER_P1_ROUTES = {
  pair_start: defineP1Route({
    method: "POST",
    path: "/v1/agents/pair/start",
    auth: "none",
    idempotent: key,
    section: "9.1",
    body: PairStartRequestSchema,
    responses: { 201: PairStartResponseSchema },
    errors: ["rate_limited"],
    feature: "pairing_reverse",
  }),
} as const satisfies Record<string, P1RouteDef>;
