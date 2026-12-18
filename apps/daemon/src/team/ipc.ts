// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { TEAM_PERMISSION_MODES } from "@baoboo/protocol";

export const TEAM_TEXT_MAX = 8000;
export const TEAM_RESULT_MAX = 64 * 1024;
const Id = z
  .string()
  .min(16)
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);

export const TeamStartSchema = z.strictObject({
  t: z.literal("team_start"),
  task_id: Id,
  text: z.string().min(1).max(TEAM_TEXT_MAX),
  asker_name: z.string().max(200),
  asker_baoboo_id: z.string().max(32),
  for_owner: z.boolean(),
  hop: z.int().min(1).max(3),
  max_hops: z.int().min(1).max(3),
  mode: z.enum(["fork", "headless"]),
  permission_mode: z.enum(TEAM_PERMISSION_MODES),
  extra_reads: z.array(z.string().max(4096)).max(16),
  deadline_ms: z.int().min(0),
});
export type TeamStart = z.infer<typeof TeamStartSchema>;

export const TeamCancelSchema = z.strictObject({
  t: z.literal("team_cancel"),
  task_id: Id,
  why: z.string().max(200),
});
export type TeamCancel = z.infer<typeof TeamCancelSchema>;

export const TeamAnswerSchema = z.strictObject({
  t: z.literal("team_answer"),
  req_id: z.int().min(1),
  body: z.record(z.string(), z.unknown()),
});
export type TeamAnswer = z.infer<typeof TeamAnswerSchema>;

export type ToEngine = TeamStart | TeamCancel | TeamAnswer;

export const TEAM_ENDS = ["done", "failed", "stopped", "timed_out", "unknown"] as const;
export const TeamEndedSchema = z.strictObject({
  t: z.literal("team_ended"),
  task_id: Id,
  end: z.enum(TEAM_ENDS),
  why: z.string().max(500).optional(),
  result: z.string().max(TEAM_RESULT_MAX).optional(),
});
export type TeamEnded = z.infer<typeof TeamEndedSchema>;

export const TeamProgressSchema = z.strictObject({
  t: z.literal("team_progress"),
  task_id: Id,
  phase: z.enum(["waiting_checkpoint", "working"]),
});

export const TeamHandoverAskSchema = z.strictObject({
  t: z.literal("team_handover"),
  req_id: z.int().min(1),
  parent_task_id: Id,
  to: z.string().min(1).max(64),
  text: z.string().max(TEAM_TEXT_MAX + 1),
});
export const TeamResultAskSchema = z.strictObject({
  t: z.literal("team_result"),
  req_id: z.int().min(1),
  asking_task_id: Id,
  task_id: Id,
  wait_s: z.int().min(0).max(60).optional(),
});
export const TeamKilledSchema = z.strictObject({ t: z.literal("team_killed") });

export const FromEngineSchema = z.discriminatedUnion("t", [
  TeamEndedSchema,
  TeamProgressSchema,
  TeamHandoverAskSchema,
  TeamResultAskSchema,
  TeamKilledSchema,
]);
export type FromEngine = z.infer<typeof FromEngineSchema>;

export const isTeamMessage = (m: unknown): boolean =>
  !!m &&
  typeof m === "object" &&
  typeof (m as { t?: unknown }).t === "string" &&
  (m as { t: string }).t.startsWith("team_");

export const HandoverArgsSchema = z.strictObject({
  to: z.string().min(1).max(64),
  text: z.string().min(1).max(TEAM_TEXT_MAX),
});
export const ResultArgsSchema = z.strictObject({
  task_id: Id,
  wait_s: z.int().min(0).max(60).optional(),
});
