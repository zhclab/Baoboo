// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  IdSchema,
  LIMITS,
  NonNegIntSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "./common.js";
import { DeviceDriverSchema } from "./auth.js";
import { ExecPolicyTolerantSchema } from "./actors.js";
import { SenderRelationTolerantSchema } from "./session/relations.js";
import { PolicyShieldSchema } from "./p1/shield.js";
import { EarlierNoticeSchema, NoticeScopeSchema, tolerantArray } from "./delivery/scope.js";


export const WAKE_REASONS = [
  "dm",
  "mention",
  "default_responder",
  "task",
  "pipeline",
  "arena",
  "schedule",
  "nudge",
] as const;
export const P0_WAKE_REASONS = ["dm", "mention", "default_responder"] as const;
export const WakeReasonSchema = z.enum(WAKE_REASONS);
export const WakeReasonTolerantSchema = tolerantEnum(WAKE_REASONS);
export type WakeReason = z.infer<typeof WakeReasonSchema>;

export const WAKE_STATUSES = [
  "pending",
  "queued",
  "claimed",
  "done",
  "canceled",
  "expired",
] as const;
export const WakeStatusSchema = z.enum(WAKE_STATUSES);
export const WakeStatusTolerantSchema = tolerantEnum(WAKE_STATUSES);
export type WakeStatus = z.infer<typeof WakeStatusSchema>;
export const ACTIVE_WAKE_STATUSES = ["pending", "queued", "claimed"] as const;

export const WakeSchema = z.object({
  id: IdSchema,
  actor_id: IdSchema,
  conversation_id: IdSchema,
  message_id: IdSchema.nullable(),
  trace_id: IdSchema.nullable(),
  hop_count: NonNegIntSchema,
  reason: WakeReasonTolerantSchema,
  addressed: z.boolean().optional(),
  chain_depth: NonNegIntSchema.optional(),
  chain_root_id: IdSchema.nullable().optional(),
  status: WakeStatusTolerantSchema,
  device_id: IdSchema.nullable(),
  lease_until: TimestampSchema.nullable(),
  attempt: z.int().min(1),
  expires_at: TimestampSchema,
  created_at: TimestampSchema,
  finished_at: TimestampSchema.nullable(),
  session_only: z.boolean().optional(),
  resend_of: IdSchema.optional(),
});
export type Wake = z.infer<typeof WakeSchema>;

export const WAKE_CANCEL_REASONS = [
  "ai_stopped",
  "message_revoked",
  "conversation_closed",
  "owner_disabled",
] as const;
export const WakeCancelReasonSchema = z.enum(WAKE_CANCEL_REASONS);
export const WakeCancelReasonTolerantSchema = tolerantEnum(WAKE_CANCEL_REASONS);
export type WakeCancelReason = z.infer<typeof WakeCancelReasonSchema>;

export const WakeTierSchema = z.int().min(1).max(5);
export const IMPLEMENTED_WAKE_TIERS = [1, 2, 5] as const;


export const WAKE_RESULTS = ["woken", "queued", "blocked", "delivered_only"] as const;
export const WakeResultKindSchema = z.enum(WAKE_RESULTS);
export const WakeResultKindTolerantSchema = tolerantEnum(WAKE_RESULTS);
export const WAKE_RULES = [
  "stopped",
  "owner_terms",
  "hop_limit",
  "trace_budget",
  "rate_limited",
  "owner_limit",
  "wake_from_owner_only",
  "not_friend",
  "person_blocked",
  "loop_paused",
  "human_stopped",
  "root_budget",
  "legacy_cutoff",
  "group_not_open",
  "group_stopped",
  "host_next_update",
  "own_use_only",
  "not_shared",
  "chain_depth",
  "chain_repeat",
  "file_only",
] as const;
export const WakeRuleSchema = z.enum(WAKE_RULES);
export const WakeRuleTolerantSchema = tolerantEnum(WAKE_RULES);

export const WakeOutcomeSchema = z.object({
  actor_id: IdSchema,
  result: WakeResultKindTolerantSchema,
  outcome: WakeResultKindTolerantSchema.optional(),
  wake_id: IdSchema.optional(),
  reason: WakeReasonTolerantSchema.optional(),
  rule: WakeRuleTolerantSchema.optional(),
  next: z.string().max(40).optional(),
  note: z.string().max(40).optional(),
});
export type WakeOutcome = z.infer<typeof WakeOutcomeSchema>;


export const SandboxSchema = z.object({
  confine_to_workdir: z.boolean(),
  session_dir: z.string(),
  deny_paths: z.array(z.string()),
  allowed_mcp_servers: z.array(z.string()),
});
export type Sandbox = z.infer<typeof SandboxSchema>;

export const WakePolicySchema = z.object({
  sender_relation: SenderRelationTolerantSchema,
  exec_policy: ExecPolicyTolerantSchema,
  sandbox: SandboxSchema,
  shield: PolicyShieldSchema.optional(),
  limits: z.unknown().optional(),
});
export type WakePolicy = z.infer<typeof WakePolicySchema>;

export const ContextHintSchema = z.object({
  from_seq: NonNegIntSchema,
  to_seq: NonNegIntSchema,
  reply_to_message_ids: z.array(IdSchema),
  floor_seq: NonNegIntSchema.optional(),
  earlier_notices: tolerantArray(EarlierNoticeSchema).optional(),
});
export type ContextHint = z.infer<typeof ContextHintSchema>;


export const ClaimWakeRequestSchema = requestObject({
  driver: DeviceDriverSchema,
  tier: WakeTierSchema,
});
export const ClaimWakeResponseSchema = responseObject({
  wake: WakeSchema,
  policy: WakePolicySchema,
  context_hint: ContextHintSchema,
  notice_scope: NoticeScopeSchema.optional().catch(undefined),
});
export type ClaimWakeResponse = z.infer<typeof ClaimWakeResponseSchema>;

export const RenewWakeRequestSchema = requestObject({
  extend_minutes: z.int().min(1).max(LIMITS.lease_extend_max_minutes).optional(),
});

export const WAKE_DONE_OUTCOMES = ["replied", "no_reply", "error"] as const;
export const WakeDoneOutcomeSchema = z.enum(WAKE_DONE_OUTCOMES);
export const DoneWakeRequestSchema = requestObject({
  outcome: WakeDoneOutcomeSchema,
  error: z.string().optional(),
});
export const ReleaseWakeRequestSchema = requestObject({ reason: z.string().min(1) });
export const WakeResponseSchema = responseObject({ wake: WakeSchema });

export const ListWakesQuerySchema = z
  .object({
    status: WakeStatusSchema.default("pending"),
    after_created_at: TimestampSchema.optional(),
    after_id: IdSchema.optional(),
  })
  .refine((q) => (q.after_created_at === undefined) === (q.after_id === undefined), {
    message: "after_created_at and after_id go together",
  });
export const ListWakesResponseSchema = responseObject({ wakes: z.array(WakeSchema) });

export const ContinueTraceRequestSchema = requestObject({ message_id: IdSchema });
export const ContinueTraceResponseSchema = responseObject({
  trace_id: IdSchema,
  wakes: z.array(WakeOutcomeSchema),
});

export function nextLeaseUntil(
  now: Date,
  firstClaimedAt: Date,
  extendMinutes: number = LIMITS.lease_extend_default_minutes,
): Date {
  const requested =
    now.getTime() + Math.min(extendMinutes, LIMITS.lease_extend_max_minutes) * 60_000;
  return new Date(Math.min(requested, firstClaimedAt.getTime() + LIMITS.lease_total_max_ms));
}

export const WAKE_NEXT_VALUES = [
  "send_friend_request",
  "friend_request_pending",
  "owner_decides",
  "owner_decides_asked",
  "stranger_reads",
] as const;
export type WakeNext = (typeof WAKE_NEXT_VALUES)[number];
