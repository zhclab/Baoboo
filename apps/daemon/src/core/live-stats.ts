// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { P1_LIMITS } from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import { putLiveStats } from "../api/ops.js";
import { nullLogger, type Logger } from "./logger.js";
import { errorMessage } from "./util.js";

export interface LiveSample {
  context_used_tokens?: number | undefined;
  context_window_tokens?: number | undefined;
  latency_ms?: number | undefined;
  active_wake_id?: string | undefined;
}

export interface LiveStatsOptions {
  api: ApiClient;
  log?: Logger;
  enabled?: () => boolean;
  minIntervalMs?: number;
  now?: () => number;
}

export class LiveStats {
  private readonly log: Logger;
  private pending: LiveSample | undefined;
  private lastSentAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private inflight: Promise<void> | undefined;

  constructor(private readonly o: LiveStatsOptions) {
    this.log = o.log ?? nullLogger;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  report(sample: LiveSample): void {
    const s: LiveSample = {};
    for (const [k, v] of Object.entries(sample))
      if (v !== undefined && (typeof v !== "number" || (Number.isFinite(v) && v >= 0)))
        (s as Record<string, unknown>)[k] = typeof v === "number" ? Math.round(v) : v;
    if (Object.keys(s).length === 0) return;
    this.pending = { ...this.pending, ...s };
    this.schedule();
  }

  private schedule(): void {
    if (this.timer || this.inflight || !this.pending) return;
    const gap = this.o.minIntervalMs ?? P1_LIMITS.stats_live_min_interval_ms;
    const wait = Math.max(0, this.lastSentAt + gap - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.inflight = this.send().finally(() => {
        this.inflight = undefined;
        if (this.pending) this.schedule();
      });
    }, wait);
    this.timer.unref?.();
  }

  private async send(): Promise<void> {
    const body = this.pending;
    this.pending = undefined;
    if (!body || (this.o.enabled && !this.o.enabled())) return;
    this.lastSentAt = this.now();
    try {
      await putLiveStats(this.o.api, body);
    } catch (e) {
      this.log.debug("live stats not sent", { error: errorMessage(e) });
    }
  }

  async drain(): Promise<void> {
    while (this.timer || this.inflight || this.pending) await new Promise((r) => setTimeout(r, 5));
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }
}
