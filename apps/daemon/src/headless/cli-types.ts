// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { WakeDoneOutcome } from "../core/wakes.js";
import type { RunStatus } from "../status/lifecycle.js";

export interface TokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cached_input_tokens?: number;
  cache_write_tokens?: number;
  reasoning_tokens?: number;
  cost_usd?: number;
}

export interface ParsedRun {
  sessionId?: string;
  failed: boolean;
  error?: string;
  usage?: TokenUsage;
  model?: string;
  context_window_tokens?: number;
  num_turns?: number;
  api_ms?: number;
}

export interface WakeRunResult {
  wakeId: string;
  conversationId: string;
  cli: "claude" | "codex";
  outcome?: WakeDoneOutcome;
  error?: string;
  sandbox: string;
  effectiveExecPolicy: string;
  degraded?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  cancelled?: boolean;
  handOffRefused?: "failed" | "canceled" | "ended" | "gone" | "not_ours";
  usage?: TokenUsage;
  parsed?: ParsedRun;
  sessionId?: string;
  resumed?: boolean;
  durationMs?: number;
  status?: RunStatus;
}
