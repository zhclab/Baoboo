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
import { P1_LIMITS } from "./limits.js";

export const SCHEDULE_STATUSES = ["active", "pending_approval", "paused", "disabled"] as const;
export const ScheduleStatusSchema = z.enum(SCHEDULE_STATUSES);
export const ScheduleStatusTolerantSchema = tolerantEnum(SCHEDULE_STATUSES);
export type ScheduleStatus = z.infer<typeof ScheduleStatusSchema>;
export const SCHEDULE_DISABLED_REASONS = ["owner", "too_many_failures"] as const;

export const RUN_STATUSES = [
  "pending",
  "running",
  "ok",
  "failed",
  "missed",
  "skipped",
  "canceled",
] as const;
export const RunStatusTolerantSchema = tolerantEnum(RUN_STATUSES);
export type RunStatus = (typeof RUN_STATUSES)[number];
export const RUN_STATUS_COUNTS_AS_FAILURE: RunStatus = "failed";
export const RUN_TRIGGERS = ["cron", "manual"] as const;
export const SKIP_REASONS = ["agent_killed", "overlap", "daemon_unsupported"] as const;

export const SCHEDULE_VALIDATION_REASONS = [
  "cron_syntax",
  "timezone_unknown",
  "interval_too_short",
  "too_many_schedules",
  "instruction_length",
] as const;
export const ScheduleValidationReasonSchema = z.enum(SCHEDULE_VALIDATION_REASONS);
export type ScheduleValidationReason = z.infer<typeof ScheduleValidationReasonSchema>;

const CronSchema = z.string().min(1).max(256);
const InstructionSchema = cpString({
  min: 1,
  max: P1_LIMITS.schedule_instruction_max_codepoints,
});

export const ScheduleSchema = z.object({
  id: IdSchema,
  actor_id: IdSchema,
  conversation_id: IdSchema.nullable(),
  cron: z.string(),
  timezone: z.string(),
  instruction: z.string(),
  status: ScheduleStatusTolerantSchema,
  enabled: z.boolean(),
  disabled_reason: tolerantEnum(SCHEDULE_DISABLED_REASONS).nullable(),
  fail_count: NonNegIntSchema,
  next_run_at: TimestampSchema.nullable(),
  last_run_at: TimestampSchema.nullable(),
  last_status: RunStatusTolerantSchema.nullable(),
  created_by: ActorRefSchema,
  created_at: TimestampSchema,
  updated_at: TimestampSchema,
});
export type Schedule = z.infer<typeof ScheduleSchema>;

export const RunSchema = z.object({
  id: IdSchema,
  schedule_id: IdSchema,
  scheduled_for: TimestampSchema,
  trigger: tolerantEnum(RUN_TRIGGERS),
  wake_id: IdSchema.nullable(),
  status: RunStatusTolerantSchema,
  skip_reason: tolerantEnum(SKIP_REASONS).nullable(),
  started_at: TimestampSchema.nullable(),
  finished_at: TimestampSchema.nullable(),
  outcome: z.string().nullable(),
  error: z.string().nullable(),
  tokens: NonNegIntSchema.nullable(),
});
export type Run = z.infer<typeof RunSchema>;

export const WakeScheduleSchema = z.object({
  schedule_id: IdSchema,
  run_id: IdSchema,
  scheduled_for: TimestampSchema,
  instruction: z.string(),
  trigger: tolerantEnum(RUN_TRIGGERS),
  owner_id: IdSchema.optional(),
});
export type WakeSchedule = z.infer<typeof WakeScheduleSchema>;

export const CreateScheduleRequestSchema = requestObject({
  cron: CronSchema,
  timezone: z.string().min(1).max(64).optional(),
  instruction: InstructionSchema,
  conversation_id: IdSchema.optional(),
});
export const PatchScheduleRequestSchema = requestObject({
  cron: CronSchema.optional(),
  timezone: z.string().min(1).max(64).optional(),
  instruction: InstructionSchema.optional(),
  conversation_id: IdSchema.nullable().optional(),
  enabled: z.boolean().optional(),
});
export const ScheduleResponseSchema = responseObject({ schedule: ScheduleSchema });
export const ScheduleListResponseSchema = responseObject({ schedules: z.array(ScheduleSchema) });
export const ApproveScheduleRequestSchema = requestObject({});
export const RunScheduleRequestSchema = requestObject({});
export const RunResponseSchema = responseObject({ run: RunSchema });
export const RunListQuerySchema = PageQuerySchema;
export const RunListResponseSchema = responseObject({
  runs: z.array(RunSchema),
  next_cursor: NextCursorSchema,
});

export const ValidateScheduleRequestSchema = requestObject({
  cron: CronSchema,
  timezone: z.string().min(1).max(64).optional(),
});
export const ValidateScheduleResponseSchema = responseObject({
  valid: z.boolean(),
  errors: z.array(z.object({ reason: z.string() })),
  next_runs: z.array(TimestampSchema).max(P1_LIMITS.schedule_preview_runs),
  min_interval_minutes: NonNegIntSchema.nullable(),
});

export const SCHEDULE_ALERT_CARD_SCHEMA = "baoboo/schedule-alert@1" as const;
export const ScheduleAlertCardMetadataSchema = z.object({
  schema: z.literal(SCHEDULE_ALERT_CARD_SCHEMA),
  schedule_id: IdSchema,
  fail_count: NonNegIntSchema,
  last_error: z.string().nullable(),
});
