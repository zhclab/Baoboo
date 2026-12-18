// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { LiveStats } from "../core/live-stats.js";
import type { ParsedRun } from "./cli-types.js";

export const KILL_FORCE_MS = 5000;

export function usageStatus(r: {
  killed: boolean;
  cancelled: boolean;
  outcome: "replied" | "no_reply" | "error" | string | undefined;
}): "killed" | "partial" | "error" | "ok" {
  if (r.killed) return "killed";
  if (r.cancelled) return "partial";
  return r.outcome === "error" ? "error" : "ok";
}

export function reportRunStats(liveStats: LiveStats | undefined, parsed: ParsedRun): void {
  const u = parsed.usage;
  const single = parsed.num_turns === 1 && u !== undefined;
  liveStats?.report({
    context_window_tokens: parsed.context_window_tokens,
    context_used_tokens: single
      ? (u.input_tokens ?? 0) + (u.cached_input_tokens ?? 0) + (u.cache_write_tokens ?? 0)
      : undefined,
    latency_ms: single ? parsed.api_ms : undefined,
  });
}
