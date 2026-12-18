// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  IdSchema,
  NextCursorSchema,
  NonNegIntSchema,
  PageQuerySchema,
  TimestampSchema,
  cpString,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import { MeResponseSchema } from "../actors.js";
import { HelloOkFrameSchema } from "../realtime.js";
import { P1_LIMITS } from "./limits.js";
import { isValidTimeZone } from "./time.js";


export const USAGE_DRIVERS = ["claude-code", "codex", "builtin", "remote_mcp", "other"] as const;
export const USAGE_SOURCES = ["cli_log", "protocol", "self_report"] as const;
export const USAGE_STATUSES = ["ok", "error", "killed", "partial"] as const;

const tokenField = NonNegIntSchema.nullable().optional();

export const UsageRecordSchema = z.object({
  id: IdSchema,
  wake_id: IdSchema.nullable().optional(),
  started_at: TimestampSchema,
  ended_at: TimestampSchema,
  active_ms: NonNegIntSchema,
  input_tokens: tokenField,
  output_tokens: tokenField,
  cache_read_tokens: tokenField,
  cache_write_tokens: tokenField,
  model: cpString({ max: P1_LIMITS.usage_model_max_codepoints }).nullable().optional(),
  driver: z.enum(USAGE_DRIVERS),
  source: z.enum(USAGE_SOURCES),
  status: z.enum(USAGE_STATUSES),
});
export type UsageRecord = z.infer<typeof UsageRecordSchema>;

export const USAGE_REJECT_REASONS = ["bad_range", "not_your_wake", "too_large", "invalid"] as const;
export const UsageRejectReasonTolerantSchema = tolerantEnum(USAGE_REJECT_REASONS);
export type UsageRejectReason = (typeof USAGE_REJECT_REASONS)[number];

export function classifyUsageRecord(
  raw: unknown,
  nowMs: number = Date.now(),
): { ok: true; record: UsageRecord } | { ok: false; id: string | null; reason: UsageRejectReason } {
  const idOf =
    typeof raw === "object" && raw !== null && typeof (raw as { id?: unknown }).id === "string"
      ? (raw as { id: string }).id
      : null;
  const parsed = UsageRecordSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, id: idOf, reason: "invalid" };
  const r = parsed.data;
  const start = Date.parse(r.started_at);
  const end = Date.parse(r.ended_at);
  const slice = end - start;
  if (
    slice < 0 ||
    slice > P1_LIMITS.usage_slice_max_ms ||
    r.active_ms > slice ||
    end > nowMs + P1_LIMITS.usage_future_skew_ms
  )
    return { ok: false, id: r.id, reason: "bad_range" };
  const tokens = [r.input_tokens, r.output_tokens, r.cache_read_tokens, r.cache_write_tokens];
  if (tokens.some((t) => t != null && t > P1_LIMITS.usage_tokens_max))
    return { ok: false, id: r.id, reason: "too_large" };
  return { ok: true, record: r };
}

export function billableTokens(
  r: Pick<UsageRecord, "input_tokens" | "output_tokens" | "cache_write_tokens">,
): number {
  return (r.input_tokens ?? 0) + (r.output_tokens ?? 0) + (r.cache_write_tokens ?? 0);
}

export const UsageReportRequestSchema = requestObject({
  records: z
    .array(z.looseObject({ id: IdSchema.optional() }))
    .min(1)
    .max(P1_LIMITS.usage_report_records_max),
});
export const UsageReportResponseSchema = responseObject({
  accepted: NonNegIntSchema,
  duplicates: NonNegIntSchema,
  rejected: z.array(
    z.object({ id: z.string().nullable(), reason: UsageRejectReasonTolerantSchema }),
  ),
});


export const USAGE_GRANULARITIES = ["hour", "day", "week"] as const;

export const UsageTotalsSchema = z.object({
  tokens: NonNegIntSchema,
  input_tokens: NonNegIntSchema,
  output_tokens: NonNegIntSchema,
  cache_read_tokens: NonNegIntSchema,
  cache_write_tokens: NonNegIntSchema,
  active_ms: NonNegIntSchema,
  wakes: NonNegIntSchema,
  errors: NonNegIntSchema,
  measured_wake_ms: NonNegIntSchema,
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const UsageSeriesPointSchema = z.object({
  bucket_start: TimestampSchema,
  tokens: NonNegIntSchema,
  cache_read_tokens: NonNegIntSchema,
  active_ms: NonNegIntSchema,
  wakes: NonNegIntSchema,
  errors: NonNegIntSchema,
});

export const BUDGET_LEVELS = ["ok", "warn", "exceeded"] as const;
export const BudgetStateSchema = z.object({
  budget_id: IdSchema,
  used: NonNegIntSchema,
  limit: z.int().min(1),
  level: tolerantEnum(BUDGET_LEVELS),
});

const TimeZoneSchema = z.string().refine(isValidTimeZone, "unknown IANA time zone");

export const UsageSummaryQuerySchema = z.object({
  from: TimestampSchema,
  to: TimestampSchema,
  granularity: z.enum(USAGE_GRANULARITIES).default("day"),
  actor_id: IdSchema.optional(),
});
export const UsageSummaryResponseSchema = responseObject({
  timezone: z.string(),
  from: TimestampSchema,
  to: TimestampSchema,
  totals: UsageTotalsSchema,
  agents: z.array(
    z.object({
      actor: ActorRefSchema,
      totals: UsageTotalsSchema,
      series: z.array(UsageSeriesPointSchema),
      budget_states: z.array(BudgetStateSchema),
      agent_state: z
        .object({
          killed: z.boolean(),
          killed_at: TimestampSchema.nullable(),
          killed_reason: z.string().nullable(),
        })
        .optional(),
    }),
  ),
});

export const UsageRecordsQuerySchema = PageQuerySchema;
export const StoredUsageRecordSchema = UsageRecordSchema.extend({
  actor_id: IdSchema,
  received_at: TimestampSchema,
});
export const UsageRecordsResponseSchema = responseObject({
  records: z.array(StoredUsageRecordSchema),
  next_cursor: NextCursorSchema,
});

export const UsageSettingsSchema = z.object({ timezone: z.string() });
export const PutUsageSettingsRequestSchema = requestObject({ timezone: TimeZoneSchema });
export const UsageSettingsResponseSchema = responseObject({ timezone: z.string() });


export const BUDGET_SCOPES = ["owner", "agent"] as const;
export const BUDGET_METRICS = ["tokens", "active_seconds", "wakes"] as const;
export const BUDGET_WINDOWS = ["minute", "day", "week"] as const;
export const BUDGET_ACTIONS = ["alert", "pause", "kill"] as const;

export const BudgetSchema = z.object({
  id: IdSchema,
  scope: tolerantEnum(BUDGET_SCOPES),
  agent_actor_id: IdSchema.nullable(),
  metric: tolerantEnum(BUDGET_METRICS),
  window: tolerantEnum(BUDGET_WINDOWS),
  limit: z.int().min(1),
  warn_pct: z.int().min(P1_LIMITS.budget_warn_pct_min).max(P1_LIMITS.budget_warn_pct_max),
  action: tolerantEnum(BUDGET_ACTIONS),
  enabled: z.boolean(),
  created_at: TimestampSchema,
});
export type Budget = z.infer<typeof BudgetSchema>;

const budgetWritable = {
  scope: z.enum(BUDGET_SCOPES),
  agent_actor_id: IdSchema.nullable().optional(),
  metric: z.enum(BUDGET_METRICS),
  window: z.enum(BUDGET_WINDOWS),
  limit: z.int().min(1),
  warn_pct: z
    .int()
    .min(P1_LIMITS.budget_warn_pct_min)
    .max(P1_LIMITS.budget_warn_pct_max)
    .default(P1_LIMITS.budget_warn_pct_default),
  action: z.enum(BUDGET_ACTIONS),
  enabled: z.boolean().default(true),
};

export function budgetShapeError(b: {
  scope: string;
  agent_actor_id?: string | null;
  metric: string;
  window: string;
}): string | null {
  if (b.scope === "agent" && !b.agent_actor_id) return "agent_actor_id is required for scope=agent";
  if (b.scope === "owner" && b.agent_actor_id)
    return "agent_actor_id must be empty for scope=owner";
  if (b.window === "minute" && b.metric !== "tokens")
    return "the minute window only supports the tokens metric";
  return null;
}

export const CreateBudgetRequestSchema = requestObject(budgetWritable).superRefine((b, ctx) => {
  const reason = budgetShapeError(b);
  if (reason) ctx.addIssue({ code: "custom", message: reason });
});
export const PatchBudgetRequestSchema = requestObject({
  limit: budgetWritable.limit.optional(),
  warn_pct: z
    .int()
    .min(P1_LIMITS.budget_warn_pct_min)
    .max(P1_LIMITS.budget_warn_pct_max)
    .optional(),
  action: budgetWritable.action.optional(),
  enabled: z.boolean().optional(),
});
export const BudgetResponseSchema = responseObject({ budget: BudgetSchema });
export const BudgetListResponseSchema = responseObject({ budgets: z.array(BudgetSchema) });

export const DEFAULT_AGENT_BUDGET = {
  scope: "agent",
  metric: "tokens",
  window: "minute",
  limit: P1_LIMITS.budget_default_minute_tokens,
  warn_pct: P1_LIMITS.budget_warn_pct_default,
  action: "alert",
} as const;


export const ALERT_LEVELS = ["warn", "exceeded"] as const;
export const ALERT_ACTION_RESULTS = ["none", "queued", "killed"] as const;
export const UsageAlertSchema = z.object({
  id: IdSchema,
  budget_id: IdSchema,
  scope: tolerantEnum(BUDGET_SCOPES),
  actor_id: IdSchema.nullable(),
  level: tolerantEnum(ALERT_LEVELS),
  metric: tolerantEnum(BUDGET_METRICS),
  window: tolerantEnum(BUDGET_WINDOWS),
  value: NonNegIntSchema,
  limit: z.int().min(1),
  action: tolerantEnum(BUDGET_ACTIONS),
  action_result: tolerantEnum(ALERT_ACTION_RESULTS),
  created_at: TimestampSchema,
  acked_at: TimestampSchema.nullable(),
});
export type UsageAlert = z.infer<typeof UsageAlertSchema>;
export const USAGE_ALERT_CARD_SCHEMA = "baoboo/usage-alert@1" as const;
export const UsageAlertCardMetadataSchema = UsageAlertSchema.extend({
  schema: z.literal(USAGE_ALERT_CARD_SCHEMA),
});
export const ListAlertsQuerySchema = PageQuerySchema.extend({
  acked: z.enum(["true", "false"]).optional(),
});
export const ListAlertsResponseSchema = responseObject({
  alerts: z.array(UsageAlertSchema),
  next_cursor: NextCursorSchema,
});
export const AckAlertRequestSchema = requestObject({});
export const AlertResponseSchema = responseObject({ alert: UsageAlertSchema });


export const KillRequestSchema = requestObject({
  reason: cpString({ max: P1_LIMITS.kill_reason_max_codepoints }).optional(),
});
export const KillResultSchema = z.object({
  actor_id: IdSchema,
  killed_at: TimestampSchema,
  wakes_canceled: z.array(IdSchema),
  schedules_paused: NonNegIntSchema,
  devices_notified: NonNegIntSchema,
  already_killed: z.boolean().optional(),
});
export const KillResponseSchema = responseObject({ killed: z.array(KillResultSchema) });
export const ResumeRequestSchema = requestObject({});
export const AgentStateSchema = z.object({
  killed: z.boolean(),
  killed_at: TimestampSchema.nullable(),
  killed_reason: z.string().nullable(),
});
export type AgentState = z.infer<typeof AgentStateSchema>;
export const ResumeResponseSchema = responseObject({ agent_state: AgentStateSchema });

export const HelloAgentStateSchema = z.object({
  killed: z.boolean(),
  killed_at: TimestampSchema.nullable(),
  persona_version: NonNegIntSchema,
});

export type HelloAgentState = z.infer<typeof HelloAgentStateSchema>;

export const P1HelloOkFrameSchema = HelloOkFrameSchema.extend({
  agent_state: HelloAgentStateSchema.optional(),
});

export const P1MeResponseSchema = MeResponseSchema.extend({
  agent_state: AgentStateSchema.optional(),
  terms_notice_until: TimestampSchema.optional(),
});
