// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ApiError } from "../api/errors.js";
import { cutMasked } from "../api/outgoing.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import type { StatusReport, StatusSink } from "./types.js";

export const STATUS_POST_TIMEOUT_MS = 10_000;

export function apiStatusSink(
  rt: Pick<AgentRuntime, "api">,
  o: { timeoutMs?: number } = {},
): StatusSink {
  return {
    async post(wakeId, r: StatusReport) {
      try {
        await rt.api.request("POST", `/v1/wakes/${encodeURIComponent(wakeId)}/status`, {
          body: {
            v: 1,
            phase: r.phase,
            ...(r.reason ? { reason: r.reason } : {}),
            ...(r.detail ? { detail: cutMasked(r.detail, 120) } : {}),
            ...(r.resets_at && r.phase === "provider_limit" ? { resets_at: r.resets_at } : {}),
          },
          maxRetries: 0,
          signal: AbortSignal.timeout(o.timeoutMs ?? STATUS_POST_TIMEOUT_MS),
        });
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 409)) return "gone";
        return "failed";
      }
    },
  };
}

export const nullSink: StatusSink = { async post() {} };
