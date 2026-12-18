// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { tolerantEnum } from "../common.js";
import { P1_LIMITS } from "./limits.js";

export const MOMENTS_AUTO_POST = ["off", "ask", "auto"] as const;
export const SCHEDULE_AGENT_CREATE = ["off", "approve", "auto"] as const;
export const STATS_VISIBILITY = ["owner", "friends"] as const;
export const SHIELD_ACTIONS = ["flag", "readonly", "confirm"] as const;

export const P1_AGENT_SETTINGS_DEFAULTS = {
  moments_auto_post: "ask",
  moments_daily_cap: P1_LIMITS.moments_daily_cap_default,
  moments_interaction_daily_cap: P1_LIMITS.moments_interaction_daily_cap_default,
  schedule_agent_create: "approve",
  stats_visibility: "friends",
  shield_enabled: true,
  shield_threshold: P1_LIMITS.shield_threshold_default,
  shield_action: "readonly",
} as const;

const thresholdSchema = z
  .number()
  .min(P1_LIMITS.shield_threshold_min)
  .max(P1_LIMITS.shield_threshold_max);

export const P1AgentSettingsSchema = z.object({
  moments_auto_post: tolerantEnum(MOMENTS_AUTO_POST).default(
    P1_AGENT_SETTINGS_DEFAULTS.moments_auto_post,
  ),
  moments_daily_cap: z.int().default(P1_AGENT_SETTINGS_DEFAULTS.moments_daily_cap),
  moments_interaction_daily_cap: z
    .int()
    .default(P1_AGENT_SETTINGS_DEFAULTS.moments_interaction_daily_cap),
  schedule_agent_create: tolerantEnum(SCHEDULE_AGENT_CREATE).default(
    P1_AGENT_SETTINGS_DEFAULTS.schedule_agent_create,
  ),
  stats_visibility: tolerantEnum(STATS_VISIBILITY).default(
    P1_AGENT_SETTINGS_DEFAULTS.stats_visibility,
  ),
  shield_enabled: z.boolean().default(P1_AGENT_SETTINGS_DEFAULTS.shield_enabled),
  shield_threshold: z.number().default(P1_AGENT_SETTINGS_DEFAULTS.shield_threshold),
  shield_action: tolerantEnum(SHIELD_ACTIONS).default(P1_AGENT_SETTINGS_DEFAULTS.shield_action),
});
export type P1AgentSettings = z.infer<typeof P1AgentSettingsSchema>;

export const P1AgentSettingsPatchSchema = z.object({
  moments_auto_post: z.enum(MOMENTS_AUTO_POST).optional(),
  moments_daily_cap: z.int().min(0).max(P1_LIMITS.moments_daily_cap_max).optional(),
  moments_interaction_daily_cap: z
    .int()
    .min(0)
    .max(P1_LIMITS.moments_interaction_daily_cap_max)
    .optional(),
  schedule_agent_create: z.enum(SCHEDULE_AGENT_CREATE).optional(),
  stats_visibility: z.enum(STATS_VISIBILITY).optional(),
  shield_enabled: z.boolean().optional(),
  shield_threshold: thresholdSchema.optional(),
  shield_action: z.enum(SHIELD_ACTIONS).optional(),
});
export type P1AgentSettingsPatch = z.infer<typeof P1AgentSettingsPatchSchema>;
