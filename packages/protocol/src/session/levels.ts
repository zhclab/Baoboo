// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { tolerantEnum } from "../common.js";
import { SESSION_LIMITS } from "./constants.js";

export const GRANTS_CAPABILITY = "grants.v1" as const;


export const GRANT_LEVELS = ["ask", "sandbox", "codrive"] as const;
export const GrantLevelSchema = z.enum(GRANT_LEVELS);
export const GrantLevelTolerantSchema = tolerantEnum(GRANT_LEVELS);
export type GrantLevel = z.infer<typeof GrantLevelSchema>;

export const LEVEL_ORDER: Readonly<Record<GrantLevel, number>> = Object.freeze({
  ask: 0,
  sandbox: 1,
  codrive: 2,
});

export const DEFAULT_GRANT_LEVEL: GrantLevel = "ask";

export function levelRank(level: GrantLevel): number {
  if (!Object.hasOwn(LEVEL_ORDER, level)) throw new TypeError("unknown grant level");
  return LEVEL_ORDER[level];
}
export function compareLevels(a: GrantLevel, b: GrantLevel): number {
  return levelRank(a) - levelRank(b);
}
export function lowerLevel(a: GrantLevel, b: GrantLevel): GrantLevel {
  return compareLevels(a, b) <= 0 ? a : b;
}

export const SANDBOX_IN_RELEASE = false;
export const CODRIVE_IN_RELEASE = false;
export const LEVELS_IN_RELEASE: readonly GrantLevel[] = Object.freeze([
  "ask",
  ...(SANDBOX_IN_RELEASE ? (["sandbox"] as const) : []),
  ...(CODRIVE_IN_RELEASE ? (["codrive"] as const) : []),
]);
export function levelInRelease(
  level: GrantLevel,
  offered: readonly GrantLevel[] = LEVELS_IN_RELEASE,
): boolean {
  return offered.includes(level);
}

export function levelRunnableHere(
  levels: Readonly<Partial<Record<string, { state?: string } | undefined>>> | null | undefined,
  level: string,
  offered: readonly GrantLevel[] = LEVELS_IN_RELEASE,
): boolean | null {
  if (!(offered as readonly string[]).includes(level)) return false;
  if (!levels) return null;
  return levels[level]?.state === "supported";
}

export type FriendAskReadiness =
  { state: "ready" } | { state: "checking" | "cannot"; reason: string | null };
export function friendAskReadiness(
  levels:
    | Readonly<Partial<Record<string, { state?: string; reason?: string } | undefined>>>
    | null
    | undefined,
): FriendAskReadiness | null {
  const ask = levels?.ask;
  if (!ask || typeof ask.state !== "string") return null;
  if (ask.state === "supported") return { state: "ready" };
  const reason = typeof ask.reason === "string" ? ask.reason : null;
  return { state: ask.state === "unverified" ? "checking" : "cannot", reason };
}

export const ASK_SIGN_IN_REASONS = ["no_stored_login", "env_credential"] as const;
export function isAskSignInReason(
  r: string | null | undefined,
): r is (typeof ASK_SIGN_IN_REASONS)[number] {
  return (ASK_SIGN_IN_REASONS as readonly (string | null | undefined)[]).includes(r);
}


export const EXECUTION_MODES = ["fork", "live", "resume"] as const;
export const ExecutionModeSchema = z.enum(EXECUTION_MODES);
export const ExecutionModeTolerantSchema = tolerantEnum(EXECUTION_MODES);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const EXECUTION_MODES_BY_LEVEL = {
  ask: ["fork"],
  sandbox: ["fork"],
  codrive: ["live", "resume"],
} as const satisfies Record<GrantLevel, readonly ExecutionMode[]>;

export function executionAllowed(level: GrantLevel, mode: ExecutionMode): boolean {
  if (!Object.hasOwn(EXECUTION_MODES_BY_LEVEL, level)) return false;
  return (EXECUTION_MODES_BY_LEVEL[level] as readonly ExecutionMode[]).includes(mode);
}


export const BUDGET_PRESETS = ["light", "standard", "heavy"] as const;
export const BudgetPresetSchema = z.enum(BUDGET_PRESETS);
export const BudgetPresetTolerantSchema = tolerantEnum(BUDGET_PRESETS);
export type BudgetPreset = z.infer<typeof BudgetPresetSchema>;

export const DEFAULT_BUDGET_PRESET: BudgetPreset = "standard";

export const BUDGET_ORDER: Readonly<Record<BudgetPreset, number>> = Object.freeze({
  light: 0,
  standard: 1,
  heavy: 2,
});

export function budgetRank(budget: BudgetPreset): number {
  if (!Object.hasOwn(BUDGET_ORDER, budget)) throw new TypeError("unknown budget preset");
  return BUDGET_ORDER[budget];
}
export function compareBudgets(a: BudgetPreset, b: BudgetPreset): number {
  return budgetRank(a) - budgetRank(b);
}
export function lowerBudget(a: BudgetPreset, b: BudgetPreset): BudgetPreset {
  return compareBudgets(a, b) <= 0 ? a : b;
}

export interface BudgetLimits {
  requests_per_person_per_day: number | null;
  ask_runtime_ms: number;
  sandbox_runtime_ms: number;
  concurrent_per_ai: number;
  relay_steps: number;
  fresh_tokens_per_person_per_day: number | null;
}

export const RUN_GUARD_MS = (24 + 4) * 60 * 60_000;
export const ASK_CONCURRENT_DEFAULT = 3;

export const BUDGET_LIMITS = {
  light: {
    requests_per_person_per_day: null,
    ask_runtime_ms: RUN_GUARD_MS,
    sandbox_runtime_ms: 10 * 60_000,
    concurrent_per_ai: ASK_CONCURRENT_DEFAULT,
    relay_steps: 2,
    fresh_tokens_per_person_per_day: null,
  },
  standard: {
    requests_per_person_per_day: null,
    ask_runtime_ms: RUN_GUARD_MS,
    sandbox_runtime_ms: 20 * 60_000,
    concurrent_per_ai: ASK_CONCURRENT_DEFAULT,
    relay_steps: 5,
    fresh_tokens_per_person_per_day: null,
  },
  heavy: {
    requests_per_person_per_day: null,
    ask_runtime_ms: RUN_GUARD_MS,
    sandbox_runtime_ms: 30 * 60_000,
    concurrent_per_ai: ASK_CONCURRENT_DEFAULT,
    relay_steps: 10,
    fresh_tokens_per_person_per_day: null,
  },
} as const satisfies Record<BudgetPreset, BudgetLimits>;

export const BUDGET_WINDOW_MS = SESSION_LIMITS.rate_day_window_ms;


export const LEVEL_SUPPORT_STATES = ["supported", "unverified", "unsupported"] as const;
export const LevelSupportStateSchema = z.enum(LEVEL_SUPPORT_STATES);
export type LevelSupportState = z.infer<typeof LevelSupportStateSchema>;

export const LEVEL_UNSUPPORTED_REASONS = [
  "host_version_unverified",
  "preflight_failed",
  "no_stored_login",
  "env_credential",
  "unsafe_project_dir",
  "not_a_git_repository",
  "platform",
  "host_path_off",
  "no_session",
  "protected_folder",
  "folder_not_listable",
  "volume_not_measured",
  "name_not_supported",
  "project_not_readable",
  "host_version_revoked",
  "project_gone",
  "closed_place_unchecked",
] as const;

const ReasonCodeSchema = z.string().regex(/^[a-z0-9_]{1,40}$/);

export const LevelSupportSchema = z.object({
  state: tolerantEnum(LEVEL_SUPPORT_STATES),
  reason: ReasonCodeSchema.optional(),
});
export type LevelSupport = z.infer<typeof LevelSupportSchema>;

export const HostLevelsSchema = z.object({
  ask: LevelSupportSchema,
  sandbox: LevelSupportSchema,
  codrive: LevelSupportSchema,
});
export type HostLevels = z.infer<typeof HostLevelsSchema>;

export function gateLevel(
  level: GrantLevel,
  levels: HostLevels,
): { ok: true } | { ok: false; reason: "level_unsupported"; detail?: string } {
  const s = Object.hasOwn(levels, level) ? levels[level] : undefined;
  if (!s) return { ok: false, reason: "level_unsupported" };
  if (s.state === "supported") return { ok: true };
  return { ok: false, reason: "level_unsupported", ...(s.reason ? { detail: s.reason } : {}) };
}
