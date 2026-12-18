// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ASK_ANSWER_MAX_MINUTES,
  BUDGET_LIMITS,
  RUN_GUARD_MS,
  type BudgetPreset,
} from "@baoboo/protocol";

export const ASK_ANSWER_MAX_MS = ASK_ANSWER_MAX_MINUTES * 60_000;
export const ASK_ANSWER_MAX_TURNS = 300;

export function askAnswerBoundMs(budget: BudgetPreset, ownerRunMs: number | undefined): number {
  return Math.min(
    BUDGET_LIMITS[budget].ask_runtime_ms,
    ownerRunMs ?? RUN_GUARD_MS,
    ASK_ANSWER_MAX_MS,
  );
}
