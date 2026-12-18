// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import type { ExecPolicy } from "../actors.js";
import {
  ActorRefSchema,
  IdSchema,
  NextCursorSchema,
  PageQuerySchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import { OriginSchema } from "../origin.js";
import { P1_LIMITS } from "./limits.js";

export const SHIELD_LEVELS = ["none", "low", "high"] as const;
export const ShieldLevelSchema = z.enum(SHIELD_LEVELS);
export const ShieldLevelTolerantSchema = tolerantEnum(SHIELD_LEVELS);
export type ShieldLevel = z.infer<typeof ShieldLevelSchema>;

export const SHIELD_LABELS = [
  "model_flag",
  "sliced",
  "truncated_scan",
  "scan_timeout",
  "scan_error",
  "heuristic_secret_request",
  "heuristic_sensitive_path",
  "heuristic_exfil_url",
] as const;
export type ShieldLabel = (typeof SHIELD_LABELS)[number];
export const SHIELD_HEURISTIC_LABELS = [
  "heuristic_secret_request",
  "heuristic_sensitive_path",
  "heuristic_exfil_url",
] as const;

export const ShieldSchema = z.object({
  scanned: z.boolean(),
  score: z.number().min(0).max(1).nullable(),
  level: ShieldLevelTolerantSchema,
  labels: z.array(z.string()),
  model: z.string().nullable(),
  scanned_at: TimestampSchema.nullable(),
  dismissed: z.boolean(),
});
export type Shield = z.infer<typeof ShieldSchema>;

export const OriginWithRiskSchema = OriginSchema.extend({ risk: ShieldSchema.optional() });
export type OriginWithRisk = z.infer<typeof OriginWithRiskSchema>;

export function roundShieldScore(score: number): number {
  return Math.round(score * 1000) / 1000;
}

export function shieldLevelFor(
  score: number | null,
  threshold: number = P1_LIMITS.shield_threshold_default,
  labels: readonly string[] = [],
): ShieldLevel {
  const heuristic = labels.some((l) => (SHIELD_HEURISTIC_LABELS as readonly string[]).includes(l));
  let level: ShieldLevel = "none";
  if (score !== null) {
    if (score >= threshold) level = "high";
    else if (score >= P1_LIMITS.shield_none_below) level = "low";
  }
  if (level === "none" && heuristic) level = "low";
  return level;
}

export const EXEC_POLICY_SEVERITY = { allow: 0, confirm: 1, readonly: 2 } as const;

export function stricterExecPolicy(current: ExecPolicy, shield: ExecPolicy): ExecPolicy {
  if (!Object.hasOwn(EXEC_POLICY_SEVERITY, current) || !Object.hasOwn(EXEC_POLICY_SEVERITY, shield))
    return "readonly";
  return EXEC_POLICY_SEVERITY[shield] > EXEC_POLICY_SEVERITY[current] ? shield : current;
}

export function applyShieldToExecPolicy(
  execPolicy: ExecPolicy,
  shield: { level: string; dismissed?: boolean } | null,
  action: "flag" | "readonly" | "confirm",
): { exec_policy: ExecPolicy; action_applied: "none" | "flag" | "readonly" | "confirm" } {
  if (!shield || shield.dismissed || shield.level !== "high")
    return { exec_policy: execPolicy, action_applied: "none" };
  if (action === "flag") return { exec_policy: execPolicy, action_applied: "flag" };
  const next = stricterExecPolicy(execPolicy, action);
  return { exec_policy: next, action_applied: action };
}

export const PolicyShieldSchema = z.object({
  level: ShieldLevelTolerantSchema,
  score: z.number().min(0).max(1).nullable(),
  action_applied: tolerantEnum(["none", "flag", "readonly", "confirm"] as const),
});
export type PolicyShield = z.infer<typeof PolicyShieldSchema>;


export const ShieldDismissRequestSchema = requestObject({});
export const ShieldEventsQuerySchema = PageQuerySchema.extend({
  level: ShieldLevelSchema.optional(),
});
export const ShieldEventSchema = z.object({
  message_id: IdSchema,
  conversation_id: IdSchema,
  sender: ActorRefSchema,
  shield: ShieldSchema,
  created_at: TimestampSchema,
});
export const ShieldEventsResponseSchema = responseObject({
  events: z.array(ShieldEventSchema),
  next_cursor: NextCursorSchema,
});
