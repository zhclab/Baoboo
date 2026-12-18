// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, RequestVersion, TimestampSchema, responseObject } from "../common.js";
import { BindingHostSchema } from "./host.js";
import {
  BudgetPresetSchema,
  GrantLevelSchema,
  HostLevelsSchema,
  GRANTS_CAPABILITY,
} from "./levels.js";

import { OWNERWAIT_CAPABILITY } from "./ownerwait.js";
import { MigrationReviewSchema } from "./migration.js";
export { OWNERWAIT_CAPABILITY };
export const GRANT_EVENT_TYPES = [
  "grant.request",
  "changes.resolve",
  "agent.grants.updated",
  "grant.request.canceled",
  "audience.waiting",
  "audience.stop",
] as const;
export function grantRequiredCapability(type: string): typeof GRANTS_CAPABILITY | null {
  return (GRANT_EVENT_TYPES as readonly string[]).includes(type) ? GRANTS_CAPABILITY : null;
}

export const GrantIndexRowSchema = z.strictObject({
  grant_id: IdSchema,
  grantee_id: IdSchema,
  conversation_id: IdSchema.nullable(),
  level: GrantLevelSchema,
  tool_network: z.boolean(),
  budget: BudgetPresetSchema,
  issued_at: TimestampSchema,
  expires_at: TimestampSchema.nullable(),
  epoch: z.int().min(1),
});
export const AudienceIndexRowSchema = z.strictObject({
  audience_id: IdSchema,
  kind: z.enum(["group", "friends"]),
  conversation_id: IdSchema.nullable(),
  shown_name: z.string().min(1).max(64).nullable(),
  rev: z.int().min(1),
});
export type AudienceIndexRow = z.infer<typeof AudienceIndexRowSchema>;
export const AudienceWaitingEventSchema = z.strictObject({ conversation_id: IdSchema });
export const AudienceStopEventSchema = z.strictObject({ audience_id: IdSchema });
export const AudienceWaitingResponseSchema = z.strictObject({
  groups: z
    .array(
      z.strictObject({
        conversation_id: IdSchema,
        name: z.string().max(20_000),
        added_at: TimestampSchema,
      }),
    )
    .max(200),
});
export type AudienceWaitingResponse = z.infer<typeof AudienceWaitingResponseSchema>;
export const PendingChangesSchema = z.strictObject({
  task_id: IdSchema,
  conversation_id: IdSchema,
  grantee_id: IdSchema,
  files_changed: z.int().min(0),
  created_at: TimestampSchema,
});
const BaobooDigits = z.string().regex(/^[0-9]{1,32}$/);
export const IdentityReportSchema = z.strictObject({
  pins: z.enum(["ok", "unreadable"]),
  pinned: z.array(z.strictObject({ actor_id: IdSchema, baoboo_id: BaobooDigits })).max(5000),
  signed: z.array(z.strictObject({ grant_id: IdSchema, baoboo_id: BaobooDigits })).max(500),
});
export type IdentityReport = z.infer<typeof IdentityReportSchema>;
export const GrantIndexReportSchema = z
  .strictObject({
    v: RequestVersion,
    epoch: z.int().min(1),
    share_epoch: z.int().min(1),
    sharing: z.boolean(),
    host: BindingHostSchema,
    host_version: z.string().min(1).max(100),
    levels: HostLevelsSchema,
    grants: z.array(GrantIndexRowSchema).max(500),
    pending_changes: z.array(PendingChangesSchema).max(500),
    migration: MigrationReviewSchema.optional(),
    audiences: z.array(AudienceIndexRowSchema).max(200).optional(),
    only_confirmed: z.boolean().optional(),
    friends_signed_out: z.array(IdSchema).max(500).optional(),
    handled_seq: z.int().min(0).optional(),
    stops: z
      .strictObject({
        people: z.array(IdSchema).max(500),
        groups: z.array(IdSchema).max(200),
      })
      .optional(),
    rule_version: z.int().min(1).optional(),
    identity: IdentityReportSchema.optional(),
  })
  .refine((r) => r.share_epoch <= r.epoch, "share_epoch above epoch");
export type GrantIndexReport = z.infer<typeof GrantIndexReportSchema>;
export const GrantRequestSchema = z.discriminatedUnion("action", [
  z
    .strictObject({
      v: RequestVersion,
      action: z.literal("set"),
      grantee_id: IdSchema,
      conversation_id: IdSchema.optional(),
      level: GrantLevelSchema.optional(),
      budget: BudgetPresetSchema.optional(),
      tool_network: z.boolean().optional(),
      expires_at: TimestampSchema.nullable().optional(),
    })
    .refine(
      (r) =>
        r.level !== undefined ||
        r.budget !== undefined ||
        r.tool_network !== undefined ||
        r.expires_at !== undefined,
      "empty request",
    ),
  z.strictObject({
    v: RequestVersion,
    action: z.literal("revoke"),
    grantee_id: IdSchema,
    conversation_id: IdSchema.optional(),
  }),
  z.strictObject({ v: RequestVersion, action: z.literal("ask_level"), level: GrantLevelSchema }),
]);
export type GrantRequest = z.infer<typeof GrantRequestSchema>;
export const GrantRequestEventPayloadSchema = z.strictObject({
  request_id: IdSchema,
  grantee_id: IdSchema,
  requested_by: z.enum(["owner", "friend"]),
  request: GrantRequestSchema,
});
export const GRANT_REQUEST_CANCEL_REASONS = ["declined_by_owner", "superseded", "expired"] as const;
export const GrantRequestCanceledPayloadSchema = z.strictObject({
  request_id: IdSchema,
  reason: z.enum(GRANT_REQUEST_CANCEL_REASONS),
});
export const ChangesResolveEventPayloadSchema = z.strictObject({
  task_id: IdSchema,
  action: z.enum(["merged", "discard"]),
});
export const AgentGrantsUpdatedPayloadSchema = z.strictObject({ ai_id: IdSchema });
export const GRANT_WINDOW_FAILURES = [
  "window_unavailable",
  "window_no_helper",
  "window_owner_unconfirmed",
  "window_session_taken",
  "window_id_mismatch",
] as const;
export type GrantWindowFailure = (typeof GRANT_WINDOW_FAILURES)[number];
export const GRANT_REQUEST_RESULTS = [
  "applied",
  "declined",
  "expired",
  "unsupported",
  "busy",
  ...GRANT_WINDOW_FAILURES,
] as const;
export type GrantRequestResult = (typeof GRANT_REQUEST_RESULTS)[number];
export const GrantRequestResultSchema = z.strictObject({
  v: RequestVersion,
  state: z.enum(GRANT_REQUEST_RESULTS),
});
export const ChangesResolveSchema = z.strictObject({
  v: RequestVersion,
  action: z.enum(["merged", "discard"]),
});
export const GrantAcceptedResponseSchema = responseObject({ accepted: z.boolean() });
const idParam = z.object({ id: IdSchema });

export const GRANT_DEVICE_ROUTES = {
  audiences_waiting_get: {
    method: "GET",
    path: "/v1/agents/{id}/audiences/waiting",
    auth: "agent",
    idempotent: "natural",
    section: "A5.5",
    note: "That AI's device only. The groups this AI is in that the computer has not opened.",
    params: idParam,
    responses: { 200: AudienceWaitingResponseSchema },
    errors: ["forbidden", "not_found"],
  },
  grants_index_put: {
    method: "PUT",
    path: "/v1/agents/{id}/grants-index",
    auth: "agent",
    idempotent: "natural",
    section: "A4.8",
    note: "That AI's device only. Display data, no paths, never imports or authorizes grants.",
    params: idParam,
    body: GrantIndexReportSchema,
    responses: { 200: GrantAcceptedResponseSchema },
    errors: ["forbidden", "not_found", "validation_failed"],
  },
  grant_request_result: {
    method: "POST",
    path: "/v1/agents/{id}/grant-requests/{rid}/result",
    auth: "agent",
    idempotent: "natural",
    section: "A4.8",
    note: "That AI's device only; request must belong to that AI. An applied result is display data, never authority.",
    params: idParam.extend({ rid: IdSchema }),
    body: GrantRequestResultSchema,
    responses: { 200: GrantAcceptedResponseSchema },
    errors: ["forbidden", "not_found", "conflict"],
  },
} as const;
