// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { P1_LIMITS, type UsageRecord } from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import { reportUsage } from "../api/ops.js";
import { ApiError } from "../api/errors.js";
import type { TokenUsage } from "../headless/cli-types.js";
import type { Store } from "./store.js";
import { nullLogger, type Logger } from "./logger.js";
import { errorMessage, newId } from "./util.js";

export type UsageDriver = "claude-code" | "codex" | "other";
export type UsageStatus = UsageRecord["status"];

export type LocalUsageStatus = UsageStatus | "running";
export type LocalUsageRecord = Omit<UsageRecord, "status"> & { status: LocalUsageStatus };

export function wireUsageRecord(r: LocalUsageRecord): UsageRecord {
  return r.status === "running" ? { ...r, status: "partial" } : (r as UsageRecord);
}

export function tokensFromCli(
  cli: string,
  u: TokenUsage | undefined,
): Pick<
  UsageRecord,
  "input_tokens" | "output_tokens" | "cache_read_tokens" | "cache_write_tokens"
> | null {
  if (!u) return null;
  const known = [u.input_tokens, u.output_tokens, u.cached_input_tokens, u.cache_write_tokens];
  if (known.every((v) => v === undefined)) return null;
  const cached = u.cached_input_tokens;
  const input =
    cli === "codex" && u.input_tokens !== undefined && cached !== undefined
      ? Math.max(0, u.input_tokens - cached)
      : u.input_tokens;
  return {
    input_tokens: input ?? null,
    output_tokens: u.output_tokens ?? null,
    cache_read_tokens: cached ?? null,
    cache_write_tokens: u.cache_write_tokens ?? null,
  };
}

export interface UsageReporterOptions {
  api: ApiClient;
  store: Store;
  log?: Logger;
  flushIntervalMs?: number;
  retryBaseMs?: number;
  retryCapMs?: number;
  enabled?: () => boolean;
  now?: () => number;
  sliceMs?: number;
}

const BATCH = P1_LIMITS.usage_report_records_max;
const OUTBOX_MAX_ROWS = 5000;
const OUTBOX_MAX_AGE_MS = 7 * 86_400_000;

export class UsageReporter {
  private readonly log: Logger;
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> | undefined;
  private failures = 0;
  private nextAttemptAt = 0;
  readonly sliceMs: number;

  constructor(private readonly o: UsageReporterOptions) {
    this.log = o.log ?? nullLogger;
    this.sliceMs = o.sliceMs ?? 60_000;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.o.flushIntervalMs ?? 5000);
    this.timer.unref?.();
  }
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  enqueue(rec: LocalUsageRecord, dedupeKey?: string): void {
    try {
      this.o.store.outboxAdd(rec.id, rec, dedupeKey);
    } catch (e) {
      this.log.warn("could not queue a usage record", { error: errorMessage(e) });
    }
  }

  meter(o: { wakeId: string | null; driver: UsageDriver; cli: string }): RunMeter {
    return new RunMeter(this, o, this.now());
  }

  flush(): Promise<void> {
    this.flushing ??= this.pass().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async pass(): Promise<void> {
    if (this.o.enabled && !this.o.enabled()) return;
    if (this.now() < this.nextAttemptAt) return;
    try {
      this.o.store.outboxTrim(OUTBOX_MAX_ROWS, OUTBOX_MAX_AGE_MS);
      for (;;) {
        const rows = this.o.store.outboxBatch(BATCH);
        if (rows.length === 0) break;
        const ok = await this.sendBatch(rows);
        if (!ok) return;
      }
      this.failures = 0;
    } catch (e) {
      this.log.warn("usage flush failed", { error: errorMessage(e) });
    }
  }

  private async sendBatch(rows: Array<{ id: string; json: unknown }>): Promise<boolean> {
    const ids = rows.map((r) => r.id);
    try {
      const d = await reportUsage(
        this.o.api,
        rows.map((r) => wireUsageRecord(r.json as LocalUsageRecord)),
      );
      for (const r of d.rejected ?? [])
        this.log.warn("usage record rejected by the server", { id: r.id, reason: r.reason });
      this.o.store.outboxDelete(ids);
      return true;
    } catch (e) {
      if (e instanceof ApiError && !e.retryable && e.status >= 400 && e.status < 500) {
        const authish = ["unauthenticated", "token_expired", "device_revoked", "rate_limited"];
        if (!authish.includes(e.code)) {
          this.log.warn("usage batch refused for good; dropping it", { code: e.code });
          this.o.store.outboxDelete(ids);
          return true;
        }
      }
      this.o.store.outboxBump(ids);
      this.failures++;
      const base = this.o.retryBaseMs ?? 2000;
      const cap = this.o.retryCapMs ?? 5 * 60_000;
      this.nextAttemptAt = this.now() + Math.min(cap, base * 2 ** Math.min(this.failures - 1, 10));
      this.log.warn("usage report failed; will retry", { error: errorMessage(e) });
      return false;
    }
  }
}

export class RunMeter {
  private last: number;
  private timer: NodeJS.Timeout | undefined;
  private finished = false;

  constructor(
    private readonly rep: UsageReporter,
    private readonly o: { wakeId: string | null; driver: UsageDriver; cli: string },
    private readonly startMs: number,
  ) {
    this.last = startMs;
  }

  start(): void {
    this.timer = setInterval(() => this.tick(), this.rep.sliceMs);
    this.timer.unref?.();
  }

  private slice(
    endMs: number,
    extra: Partial<Omit<LocalUsageRecord, "status">> & Pick<LocalUsageRecord, "status">,
  ): LocalUsageRecord {
    const ms = Math.max(0, endMs - this.last);
    const rec: LocalUsageRecord = {
      id: newId(),
      wake_id: this.o.wakeId,
      started_at: new Date(this.last).toISOString(),
      ended_at: new Date(endMs).toISOString(),
      active_ms: ms,
      input_tokens: null,
      output_tokens: null,
      cache_read_tokens: null,
      cache_write_tokens: null,
      model: null,
      driver: this.o.driver,
      source: this.o.cli === "claude" ? "cli_log" : "protocol",
      ...extra,
    };
    this.last = endMs;
    return rec;
  }

  tick(): void {
    if (this.finished) return;
    const now = Date.now();
    if (now - this.last < 1) return;
    this.rep.enqueue(this.slice(now, { status: "running" }));
  }

  finish(o: {
    status: UsageStatus;
    usage?: TokenUsage | undefined;
    model?: string | undefined;
  }): void {
    if (this.finished) return;
    this.finished = true;
    clearInterval(this.timer);
    const tokens = tokensFromCli(this.o.cli, o.usage);
    const status: UsageStatus = o.status === "ok" && !tokens ? "partial" : o.status;
    const rec = this.slice(Date.now(), {
      status,
      ...(tokens ?? {}),
      model: o.model ? [...o.model].slice(0, P1_LIMITS.usage_model_max_codepoints).join("") : null,
    });
    this.rep.enqueue(rec, this.o.wakeId ? `final:${this.o.wakeId}` : undefined);
  }
}
