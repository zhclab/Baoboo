// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, RequestVersion, responseObject, TimestampSchema } from "../common.js";
import { BudgetPresetSchema, GrantLevelSchema } from "./levels.js";
import { MigrationReviewViewSchema } from "./migration.js";
import {
  ChangesResolveSchema,
  GRANT_DEVICE_ROUTES,
  AudienceIndexRowSchema,
  GrantIndexReportSchema,
  GrantRequestSchema,
} from "./grant-wire.js";

export const FriendsAskSchema = z.enum(["open", "closed", "unsaid"]);
export type FriendsAsk = z.infer<typeof FriendsAskSchema>;

export const GrantIndexResponseSchema = responseObject({
  index: GrantIndexReportSchema.nullable(),
  reported_at: TimestampSchema.nullable(),
  audiences: z.array(AudienceIndexRowSchema).max(200).optional(),
  friends_ask: FriendsAskSchema.optional(),
  friends_ask_not: z
    .array(z.strictObject({ actor_id: IdSchema, ask: FriendsAskSchema }))
    .max(500)
    .optional(),
  grants_capable: z.boolean().nullable().optional(),
  fixed_level: GrantLevelSchema.nullable().optional(),
  defaults: z
    .strictObject({
      level: GrantLevelSchema,
      budget: BudgetPresetSchema,
      tool_network: z.boolean(),
    })
    .optional(),
  migration: MigrationReviewViewSchema.nullable()
    .optional()
    .catch(null),
});

export const GRANT_REQUEST_STATES = [
  "pending",
  "waiting_owner",
  "approved",
  "declined",
  "expired",
] as const;
export const GrantRequestStateSchema = z.enum(GRANT_REQUEST_STATES);
export type GrantRequestState = z.infer<typeof GrantRequestStateSchema>;
export const GrantRequestViewSchema = z.strictObject({
  id: IdSchema,
  ai_id: IdSchema,
  grantee_id: IdSchema,
  conversation_id: IdSchema.nullable(),
  action: z.enum(["set", "revoke", "ask_level"]),
  level: GrantLevelSchema.optional(),
  budget: BudgetPresetSchema.optional(),
  tool_network: z.boolean().optional(),
  expires_at: TimestampSchema.nullable().optional(),
  requested_by: z.enum(["owner", "friend"]),
  state: GrantRequestStateSchema,
  outcome: z.string().nullable(),
  created_at: TimestampSchema,
  resolved_at: TimestampSchema.nullable(),
});
export type GrantRequestView = z.infer<typeof GrantRequestViewSchema>;
export const MY_LEVEL_STATES = ["known", "none", "unknown"] as const;
export const MyLevelStateSchema = z.enum(MY_LEVEL_STATES);
export type MyLevelState = z.infer<typeof MyLevelStateSchema>;
export const MyLevelSchema = z.strictObject({
  level: GrantLevelSchema,
  budget: BudgetPresetSchema,
  reported_at: TimestampSchema,
});
export const MyChatLevelSchema = MyLevelSchema.extend({ conversation_id: IdSchema });
export const MyGrantLevelSchema = z.strictObject({
  my_level: MyLevelSchema.nullable(),
  my_chat_levels: z.array(MyChatLevelSchema).max(500),
  my_level_state: MyLevelStateSchema,
});
export type MyGrantLevel = z.infer<typeof MyGrantLevelSchema>;

export const FriendLevelsOfferedSchema = z.strictObject({
  ask: z.boolean(),
  sandbox: z.boolean(),
  codrive: z.boolean(),
});
export type FriendLevelsOffered = z.infer<typeof FriendLevelsOfferedSchema>;

export const GrantRequestsResponseSchema = responseObject({
  requests: z.array(GrantRequestViewSchema).max(200),
  friend_levels_offered: FriendLevelsOfferedSchema.optional(),
  friends_ask: FriendsAskSchema.optional(),
  my_level: MyLevelSchema.nullable().optional(),
  my_chat_levels: z.array(MyChatLevelSchema).max(500).optional(),
  my_level_state: MyLevelStateSchema.optional(),
});

export const GrantDeclineResponseSchema = responseObject({
  accepted: z.boolean(),
  state: GrantRequestStateSchema,
});
export const ChangesResolveResponseSchema = responseObject({
  accepted: z.boolean(),
  resolution: z.enum(["merged", "discard"]),
});
export const GrantRequestResponseSchema = responseObject({ request_id: IdSchema });
const idParam = z.object({ id: IdSchema });
export const DECLINE_BECAUSE = ["not_available"] as const;
const DeclineRequestSchema = z.strictObject({
  v: RequestVersion,
  because: z.enum(DECLINE_BECAUSE).optional(),
});

export const GRANT_OWNER_ROUTES = {
  audience_stop: {
    method: "POST",
    path: "/v1/agents/{id}/audiences/{audience_id}/stop",
    auth: "owner",
    idempotent: "natural",
    section: "A5.5",
    note: "That AI's owner only. The server stops waking the computer at once and tells it to end the row.",
    params: z.strictObject({ id: IdSchema, audience_id: IdSchema }),
    responses: { 200: responseObject({ stopped: z.boolean() }) },
    errors: ["forbidden", "not_found"],
  },
  grants_get: {
    method: "GET",
    path: "/v1/agents/{id}/grants",
    auth: "owner",
    idempotent: "natural",
    section: "A4.8",
    note: "That AI's owner only. Unsigned display index as reported by the computer.",
    params: idParam,
    responses: { 200: GrantIndexResponseSchema },
    errors: ["owner_only", "not_found"],
  },
  grant_requests_post: {
    method: "POST",
    path: "/v1/agents/{id}/grant-requests",
    auth: "owner",
    idempotent: "natural",
    section: "A4.8",
    note: "Owner may set/revoke. A human friend may only ask_level for themself. Conversation scope requires current membership. Widening only requests a local window; narrowing blocks immediately.",
    params: idParam,
    body: GrantRequestSchema,
    responses: { 200: GrantRequestResponseSchema },
    errors: ["forbidden", "not_friends", "not_member", "not_found"],
  },
  grant_requests_get: {
    method: "GET",
    path: "/v1/agents/{id}/grant-requests",
    auth: "owner",
    idempotent: "natural",
    section: "A4.8",
    note: "The AI's owner sees every request for that AI; a friend of the AI sees only their own. Anyone else: not_found. Also the caller's own current level (my_level, my_chat_levels, my_level_state), never another person's.",
    params: idParam,
    responses: { 200: GrantRequestsResponseSchema },
    errors: ["not_found"],
  },
  grant_request_decline: {
    method: "POST",
    path: "/v1/agents/{id}/grant-requests/{rid}/decline",
    auth: "owner",
    idempotent: "natural",
    section: "A4.8",
    note: "That AI's owner only; needs nothing but owning the AI (not friendship or chat membership). Idempotent: succeeds with the current state. Declining never needs the computer; the computer is still the only place that approves. Declining a narrowing request or an answered one changes nothing.",
    params: idParam.extend({ rid: IdSchema }),
    body: DeclineRequestSchema,
    responses: { 200: GrantDeclineResponseSchema },
    errors: ["owner_only", "not_found"],
  },
  changes_resolve: {
    method: "POST",
    path: "/v1/agents/{id}/changes/{task_id}",
    auth: "owner",
    idempotent: "natural",
    section: "A4.8",
    note: "That AI's owner only; task must belong to that AI. State only: never applies a patch.",
    params: idParam.extend({ task_id: IdSchema }),
    body: ChangesResolveSchema,
    responses: { 200: ChangesResolveResponseSchema },
    errors: ["owner_only", "not_found"],
  },
} as const;

export const GRANT_ROUTES = {
  grants_index_put: GRANT_DEVICE_ROUTES.grants_index_put,
  grants_get: GRANT_OWNER_ROUTES.grants_get,
  audience_stop: GRANT_OWNER_ROUTES.audience_stop,
  audiences_waiting_get: GRANT_DEVICE_ROUTES.audiences_waiting_get,
  grant_requests_post: GRANT_OWNER_ROUTES.grant_requests_post,
  grant_request_result: GRANT_DEVICE_ROUTES.grant_request_result,
  grant_requests_get: GRANT_OWNER_ROUTES.grant_requests_get,
  grant_request_decline: GRANT_OWNER_ROUTES.grant_request_decline,
  changes_resolve: GRANT_OWNER_ROUTES.changes_resolve,
} as const;
