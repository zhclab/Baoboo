// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ASK_ANSWER_MAX_MINUTES,
  ASK_CONCURRENT_DEFAULT,
  clampRunMinutes,
  RUN_GUARD_MS,
} from "@baoboo/protocol";

export const ASK_CONCURRENT_MAX = 10;

export interface AppliedLimits {
  concurrent: number;
  runMs: number;
}

const int = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined;

export function ownerRunMsOf(raw: unknown): number | undefined {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (o.run_minutes === undefined || o.run_minutes === null) return undefined;
  const m = int(clampRunMinutes(o.run_minutes), 1, ASK_ANSWER_MAX_MINUTES);
  return Math.min(RUN_GUARD_MS, (m ?? 1) * 60_000);
}

export function applyClaimLimits(
  raw: unknown,
  ceiling: number = ASK_CONCURRENT_DEFAULT,
): AppliedLimits {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const top = int(ceiling, 1, ASK_CONCURRENT_MAX) ?? ASK_CONCURRENT_DEFAULT;
  const c = int(o.concurrent, 1, ASK_CONCURRENT_MAX);
  const concurrent =
    o.concurrent === undefined || o.concurrent === null ? top : Math.min(c ?? 1, top);
  const m = int(clampRunMinutes(o.run_minutes), 1, ASK_ANSWER_MAX_MINUTES);
  const runMs =
    o.run_minutes === undefined || o.run_minutes === null
      ? RUN_GUARD_MS
      : Math.min(RUN_GUARD_MS, (m ?? 1) * 60_000);
  return { concurrent, runMs };
}
