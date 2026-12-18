// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  IdSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import type { RouteDef } from "../http.js";
import { RelayStopRequestSchema, RelayStopResponseSchema } from "../relay.js";

export const AI_STATUS_PHASES = [
  "delivered",
  "working",
  "thinking",
  "replying",
  "done",
  "waiting_approval",
  "offline",
  "queued",
  "waiting_roster",
  "paused",
  "stopped",
  "limit_reached",
  "provider_limit",
  "unreachable",
  "timed_out",
  "error",
  "clear",
] as const;
export const AiStatusPhaseSchema = z.enum(AI_STATUS_PHASES);
export const AiStatusPhaseTolerantSchema = tolerantEnum(AI_STATUS_PHASES);
export type AiStatusPhase = z.infer<typeof AiStatusPhaseSchema>;

export const AI_STATUS_ACTIVE = ["delivered", "working", "thinking", "replying"] as const;
export const AI_STATUS_ENDED = ["done", "clear"] as const;
export const isActiveAiStatus = (p: string): boolean =>
  (AI_STATUS_ACTIVE as readonly string[]).includes(p);

export const AI_STATUS_DEVICE_PHASES = [
  "working",
  "thinking",
  "replying",
  "waiting_approval",
  "queued",
  "waiting_roster",
  "provider_limit",
  "unreachable",
  "error",
  "limit_reached",
] as const;
export type AiStatusDevicePhase = (typeof AI_STATUS_DEVICE_PHASES)[number];
export const AiStatusDevicePhaseSchema = z.enum(AI_STATUS_DEVICE_PHASES);

export const AiStatusReasonSchema = z
  .string()
  .regex(/^[a-z0-9_]{1,40}$/)
  .nullable();

export const AI_STATUS_DETAIL_MAX = 120;

export const AiStatusPayloadSchema = z.object({
  actor_id: IdSchema,
  conversation_id: IdSchema,
  message_id: IdSchema.nullable(),
  wake_id: IdSchema.nullable(),
  phase: AiStatusPhaseTolerantSchema,
  reason: AiStatusReasonSchema,
  detail: z.string().max(AI_STATUS_DETAIL_MAX).nullable().default(null),
  at: TimestampSchema,
  resets_at: TimestampSchema.optional(),
  back_about: TimestampSchema.optional(),
  state: z.enum(["waiting", "held", "clear"]),
});
export type AiStatusPayload = z.infer<typeof AiStatusPayloadSchema>;
export const AI_STATUS_EVENT = "ai.delivery" as const;

export const PostWakeStatusRequestSchema = requestObject({
  phase: AiStatusDevicePhaseSchema,
  reason: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .optional(),
  detail: z.string().max(AI_STATUS_DETAIL_MAX).optional(),
  resets_at: TimestampSchema.optional(),
});
export type PostWakeStatusRequest = z.infer<typeof PostWakeStatusRequestSchema>;
export const WakeStatusResponseSchema = responseObject({ accepted: z.boolean() });

export const ConversationAiStatusResponseSchema = responseObject({
  statuses: z.array(AiStatusPayloadSchema),
  relay_active: z.boolean().optional(),
});

export const ActivityStatusSchema = z.object({
  phase: AiStatusPhaseTolerantSchema,
  reason: AiStatusReasonSchema,
  detail: z.string().max(AI_STATUS_DETAIL_MAX).nullable(),
});

export const AI_STATUS_LIMITS = {
  heartbeat_ms: 30_000,
  stale_ms: 150_000,
  rebroadcast_ms: 60_000,
  min_interval_ms: 1_000,
  keep_active_ms: 10 * 60_000,
  keep_ended_ms: 60_000,
} as const;

function defineRoute<const R extends RouteDef>(route: R): R {
  return route;
}
const idParam = z.object({ id: IdSchema });

export const STATUS_ROUTES = {
  wake_status_post: defineRoute({
    method: "POST",
    path: "/v1/wakes/{id}/status",
    auth: "agent",
    idempotent: "natural",
    section: "status",
    note: "Device token of the AI that claimed the wake. 404 for another AI's wake, 409 `wake_not_claimed` when this device does not hold it (or it ended). Repeating the same phase is a heartbeat. No message text.",
    params: idParam,
    body: PostWakeStatusRequestSchema,
    responses: { 200: WakeStatusResponseSchema },
    errors: ["not_found", "conflict", "validation_failed"],
  }),
  conversation_ai_status_get: defineRoute({
    method: "GET",
    path: "/v1/conversations/{id}/ai-status",
    auth: "either",
    idempotent: "natural",
    section: "status",
    note: "Members of the chat, and owners of AIs in it.",
    params: idParam,
    responses: { 200: ConversationAiStatusResponseSchema },
    errors: ["not_member"],
  }),
  relay_stop: defineRoute({
    method: "POST",
    path: "/v1/conversations/{id}/relay-stop",
    auth: "owner",
    idempotent: "natural",
    section: "status",
    note: "Any human member of the chat (an owner session). Ends the AI exchange named by `trace_id` (the chain the person is looking at), else the newest chain with an open AI-sent wake; nothing running: `stopped: false` and no line: cancels the AIs' wakes in it, no AI answers an AI message of that chain again, the AIs' owners get a notice. A person's next message starts a new chain.",
    params: idParam,
    body: RelayStopRequestSchema,
    responses: { 200: RelayStopResponseSchema },
    errors: ["not_member"],
  }),
} as const;

export * from "./reasons.js";
export * from "./host-failures.js";
export * from "./waiting-place.js";
