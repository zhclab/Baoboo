// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { AI_STATUS_LIMITS } from "@baoboo/protocol";
import { STATUS_POST_TIMEOUT_MS } from "./sink.js";
import { endsBadly } from "./local.js";
import type { HostObservation, StatusReport, StatusSink } from "./types.js";

const LIVE = new Set([
  "working",
  "thinking",
  "replying",
  "waiting_approval",
  "queued",
  "waiting_roster",
]);
const URGENT = new Set([
  "provider_limit",
  "unreachable",
  "error",
  "waiting_approval",
  "waiting_roster",
]);

const isHostAck = (r: StatusReport): boolean => r.phase === "working" && r.reason === "accepted";

function bounded<T>(p: Promise<T>, ms: number): Promise<T | "failed"> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<"failed">((ok) => {
      t = setTimeout(() => ok("failed"), ms);
      t.unref?.();
    }),
  ]).finally(() => clearTimeout(t));
}

export interface ReporterOptions {
  wakeId: string;
  conversationId: string;
  sink: StatusSink;
  heartbeatMs?: number;
  minIntervalMs?: number;
  postTimeoutMs?: number;
  now?: () => number;
  remember?: (
    wakeId: string,
    conversationId: string,
    r: StatusReport | undefined,
    at: number,
    ended?: boolean,
  ) => void;
}

export class StatusReporter {
  private last: StatusReport | undefined;
  private lastSentAt = 0;
  private pending: StatusReport | undefined;
  private timer: NodeJS.Timeout | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  private gone = false;
  private chain: Promise<void> = Promise.resolve();
  private ended = false;
  private readonly now: () => number;
  private readonly postTimeoutMs: number;

  constructor(private readonly o: ReporterOptions) {
    this.now = o.now ?? Date.now;
    this.postTimeoutMs = o.postTimeoutMs ?? STATUS_POST_TIMEOUT_MS;
  }

  get current(): StatusReport | undefined {
    return this.last;
  }

  static derive(obs: HostObservation): StatusReport | undefined {
    if (obs.failure) return obs.failure;
    if (obs.approval === "exact")
      return { phase: "waiting_approval", reason: "session_permission" };
    if (obs.approval === "inferred")
      return { phase: "waiting_approval", reason: "may_need_approval" };
    if (obs.replying) return { phase: "replying" };
    if (obs.turnStarted) return { phase: "thinking" };
    if (obs.busy && !obs.accepted) return { phase: "queued", reason: "busy" };
    if (obs.accepted) return { phase: "working" };
    return undefined;
  }

  observe(obs: HostObservation): void {
    const r = StatusReporter.derive(obs);
    if (r) this.set(r);
  }

  set(r: StatusReport): void {
    if (this.ended) return;
    const same =
      this.last &&
      this.last.phase === r.phase &&
      this.last.reason === r.reason &&
      this.last.detail === r.detail;
    if (same) return;
    this.last = r;
    this.o.remember?.(this.o.wakeId, this.o.conversationId, r, this.now());
    if (this.gone) return;
    this.schedule(r);
    this.keepAlive();
  }

  async drain(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const p = this.pending;
    this.pending = undefined;
    if (p && !this.ended && !this.gone) this.send(p);
    await bounded(this.chain, this.postTimeoutMs);
  }

  end(): void {
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.timer = this.flushTimer = undefined;
    if (endsBadly(this.last))
      this.o.remember?.(this.o.wakeId, this.o.conversationId, this.last, this.now(), true);
    else this.o.remember?.(this.o.wakeId, this.o.conversationId, undefined, this.now());
  }

  private schedule(r: StatusReport): void {
    const gap = this.o.minIntervalMs ?? AI_STATUS_LIMITS.min_interval_ms;
    const wait = URGENT.has(r.phase) || isHostAck(r) ? 0 : this.lastSentAt + gap - this.now();
    if (wait <= 0) return this.send(r);
    this.pending = r;
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        const p = this.pending;
        this.pending = undefined;
        if (p && !this.ended && !this.gone) this.send(p);
      }, wait);
      this.flushTimer.unref?.();
    }
  }

  private send(r: StatusReport): void {
    this.lastSentAt = this.now();
    this.pending = undefined;
    this.chain = this.chain
      .then(() => bounded(this.o.sink.post(this.o.wakeId, r), this.postTimeoutMs))
      .then((res) => {
        if (res === "gone") this.gone = true;
      })
      .catch(() => undefined);
  }

  private keepAlive(): void {
    if (this.timer || !this.last || !LIVE.has(this.last.phase)) return;
    const period = this.o.heartbeatMs ?? 20_000;
    this.timer = setInterval(() => {
      if (this.ended || this.gone || !this.last) return;
      if (!LIVE.has(this.last.phase)) return;
      this.send(this.last);
    }, period);
    this.timer.unref?.();
  }
}
