// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { ApiClient } from "../api/client.js";
import { type Wake, WAKE_DONE_OUTCOMES } from "@baoboo/protocol";
import { ClaimP1Schema, type ClaimP1, type WakeP1 } from "./p1-wake.js";
import { errorMessage } from "./util.js";
import { serverSays, type ApiError } from "../api/errors.js";
import { effectiveWakePolicy } from "../adapters/policy.js";
import { nullLogger, type Logger } from "./logger.js";
import { StatusReporter } from "../status/reporter.js";
import type { StatusSink } from "../status/types.js";
import {
  failed,
  runStatus,
  toWire,
  RunLifecycle,
  type LocalRemember,
  type RunStatus,
} from "../status/lifecycle.js";

function withEffectivePolicy(c: ClaimP1): ClaimP1 {
  const policy = effectiveWakePolicy(c.policy, c as { origin_human_relation?: unknown });
  if (policy === c.policy) return c;
  const unknown = (c as { origin_human_relation?: unknown }).origin_human_relation == null;
  return { ...c, policy, ...(unknown ? { [RELAY_ORIGIN_UNKNOWN]: true } : {}) };
}
const RELAY_ORIGIN_UNKNOWN = "u7_relay_origin_unknown";
export const relayOriginUnknown = (claim: unknown): boolean =>
  (claim as Record<string, unknown> | undefined)?.[RELAY_ORIGIN_UNKNOWN] === true;

export type WakeDoneOutcome = (typeof WAKE_DONE_OUTCOMES)[number];

export type ExecutorAction = "runs" | "nudges" | "nothing";
export const executorAction = (x: { does?: ExecutorAction }): ExecutorAction => x.does ?? "runs";

export interface WakeExecutor {
  readonly tier: number;
  readonly does?: ExecutorAction;
  execute(wake: Wake): Promise<unknown>;
  cancel?(wakeId: string): void;
}

export class NoopWakeExecutor implements WakeExecutor {
  readonly tier = 5;
  readonly does = "nothing" as const;
  async execute(): Promise<void> {
  }
}

export interface ActiveWake {
  wake: WakeP1;
  claim: ClaimP1;
  replied: boolean;
  lifecycle?: RunLifecycle;
  lapsed?: boolean;
}

export interface TrackerStatus {
  sink: StatusSink;
  remember?: LocalRemember;
  heartbeatMs?: number;
  store?: { getKv(k: string): string | undefined | null; setKv(k: string, v: string): void };
}

import {
  flushPending,
  registerRunner,
  releaseOrKeep,
  sendKept,
  type PostStore,
} from "../session-bind/pending-posts.js";

const PENDING_DONE = "wake.pending_done";
const PENDING_MAX_AGE_MS = 24 * 3600_000;
const FLUSHING = new WeakMap<object, Promise<void>>();
type PendingDone = { wake_id: string; body: Record<string, unknown>; at: number; tries: number };
export const TERMINAL_REQUEST_LIMIT_MS = 15_000;
class OverLimit extends Error {}
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, no) => {
      t = setTimeout(() => no(new OverLimit(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

export function separateRunMayClaim(wake: Pick<Wake, "session_only">): boolean {
  return wake.session_only !== true;
}

export class WakeTracker {
  private readonly active = new Map<string, ActiveWake>();
  private renewTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private readonly recorded = new Map<string, WakeDoneOutcome>();
  private readonly replyFailures = new Map<string, string>();

  constructor(
    private readonly api: ApiClient,
    private readonly opts: {
      driver?: string;
      tier?: number;
      renewEveryMs?: number;
      renewRetryMs?: number;
      deferDone?: boolean;
      onLost?: (wakeId: string) => void;
      log?: Logger;
      status?: TrackerStatus;
      requestLimitMs?: number;
    } = {},
  ) {
    registerRunner(this);
    if (opts.status?.store) void this.flushPendingDone();
  }

  isRunning(wakeId: string): boolean {
    return this.active.has(wakeId);
  }

  private get limitMs(): number {
    return this.opts.requestLimitMs ?? TERMINAL_REQUEST_LIMIT_MS;
  }

  private get log(): Logger {
    return this.opts.log ?? nullLogger;
  }

  async claim(
    wake: Wake,
    o: { holdStart?: boolean } = {},
  ): Promise<ActiveWake | undefined> {
    if (!separateRunMayClaim(wake)) {
      this.log.info("not claimed: this work may run only in the shared session", {
        wake_id: wake.id,
      });
      return undefined;
    }
    try {
      const res = await this.api.request("POST", `/v1/wakes/${wake.id}/claim`, {
        body: { v: 1, driver: this.opts.driver ?? "claude-code", tier: this.opts.tier ?? 1 },
        schema: ClaimP1Schema,
      });
      if (!sameWake(wake, res.data.wake)) {
        this.log.warn("claim reply names another wake or message; handed back", {
          wake_id: wake.id,
        });
        await releaseMismatch(this.api, wake.id, this.opts.status?.store);
        return undefined;
      }
      const a: ActiveWake = {
        wake: res.data.wake,
        claim: withEffectivePolicy(res.data),
        replied: false,
      };
      const st = this.opts.status;
      if (st) {
        a.lifecycle = new RunLifecycle({
          wakeId: wake.id,
          conversationId: a.wake.conversation_id,
          wire: new StatusReporter({
            wakeId: wake.id,
            conversationId: a.wake.conversation_id,
            sink: st.sink,
            ...(st.heartbeatMs ? { heartbeatMs: st.heartbeatMs } : {}),
          }),
          ...(st.remember ? { remember: st.remember } : {}),
          ...(st.heartbeatMs ? { heartbeatMs: st.heartbeatMs } : {}),
        });
        if (!o.holdStart) a.lifecycle.started();
      }
      this.active.set(wake.id, a);
      this.ensureRenewTimer();
      return a;
    } catch (e) {
      this.log.info("wake not claimed", { wake_id: wake.id, error: errorMessage(e) });
      return undefined;
    }
  }

  adopt(claim: ClaimP1): ActiveWake {
    const a: ActiveWake = { wake: claim.wake, claim: withEffectivePolicy(claim), replied: false };
    this.active.set(claim.wake.id, a);
    this.ensureRenewTimer();
    return a;
  }

  current(): ActiveWake | undefined {
    let last: ActiveWake | undefined;
    for (const a of this.active.values()) last = a;
    return last;
  }
  forChat(conversationId: string): ActiveWake | undefined {
    let last: ActiveWake | undefined;
    for (const a of this.active.values()) if (a.wake.conversation_id === conversationId) last = a;
    return last;
  }
  get(wakeId: string): ActiveWake | undefined {
    return this.active.get(wakeId);
  }
  get size(): number {
    return this.active.size;
  }

  recordedOutcome(wakeId: string): WakeDoneOutcome | undefined {
    return this.recorded.get(wakeId);
  }

  noteReplyFailure(wakeId: string, text: string): void {
    if (this.active.has(wakeId) && this.recorded.get(wakeId) !== "replied")
      this.replyFailures.set(wakeId, text.slice(0, 300));
  }
  replyFailure(wakeId: string): string | undefined {
    return this.replyFailures.get(wakeId);
  }

  async complete(wakeId: string, outcome: WakeDoneOutcome, error?: string): Promise<void> {
    if (outcome === "replied") this.replyFailures.delete(wakeId);
    if (this.opts.deferDone) {
      if (!this.active.has(wakeId)) return;
      const prev = this.recorded.get(wakeId);
      if (prev !== "replied") this.recorded.set(wakeId, outcome);
      return;
    }
    await this.finish(wakeId, outcome, error);
  }

  async finish(
    wakeId: string,
    outcome: WakeDoneOutcome,
    error?: string,
    extras: { persona_version_applied?: number; delivery?: string } = {},
    status?: RunStatus,
    facts: { fromHost?: boolean; treeAlive?: boolean } = { fromHost: true },
  ): Promise<void> {
    this.recorded.delete(wakeId);
    this.replyFailures.delete(wakeId);
    const a = this.active.get(wakeId);
    if (!this.active.delete(wakeId)) return;
    if (a?.lifecycle) {
      const final = a.lifecycle.finish(
        status ?? (outcome === "error" ? failed("not_started") : runStatus("done", outcome)),
        facts,
      );
      const wire = toWire(final);
      if (wire && this.opts.status && !a.lifecycle.quietTerminal)
        await postRetried(this.opts.status.sink, wakeId, wire, this.limitMs);
      a.lifecycle.close();
    }
    const body = { v: 1, outcome, ...(error ? { error } : {}), ...extras };
    if (!(await this.sendDone(wakeId, body))) this.keepPendingDone(wakeId, body);
    this.maybeStopTimer();
  }

  private async sendDone(wakeId: string, body: Record<string, unknown>): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      try {
        await within(this.limitMs, this.api.request("POST", `/v1/wakes/${wakeId}/done`, { body }));
        return true;
      } catch (e) {
        const st = (e as { status?: number }).status;
        if (st === 404 || st === 409) return true;
        this.log.warn("wake done failed", { wake_id: wakeId, error: errorMessage(e) });
        if (i < 2) await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      }
    }
    return false;
  }

  private pendingList(): PendingDone[] {
    try {
      const j = JSON.parse(this.opts.status?.store?.getKv(PENDING_DONE) ?? "[]") as unknown;
      return Array.isArray(j) ? (j as PendingDone[]) : [];
    } catch {
      return [];
    }
  }
  private savePending(list: PendingDone[]): void {
    try {
      this.opts.status?.store?.setKv(PENDING_DONE, JSON.stringify(list.slice(-200)));
    } catch {
    }
  }
  private keepPendingDone(wakeId: string, body: Record<string, unknown>): void {
    if (!this.opts.status?.store) return;
    const list = this.pendingList().filter((p) => p.wake_id !== wakeId);
    list.push({ wake_id: wakeId, body, at: Date.now(), tries: 0 });
    this.savePending(list);
    this.scheduleFlush(2000);
  }
  private flushTimer: NodeJS.Timeout | undefined;
  private scheduleFlush(ms: number): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flushPendingDone();
    }, ms);
    this.flushTimer.unref?.();
  }
  flushPendingDone(): Promise<void> {
    const store = this.opts.status?.store;
    if (!store) return Promise.resolve();
    const running = FLUSHING.get(store);
    if (running) return running;
    const p = this.flushPass().finally(() => FLUSHING.delete(store));
    FLUSHING.set(store, p);
    return p;
  }
  private async flushPass(): Promise<void> {
    const store = this.opts.status?.store;
    if (store)
      await flushPending(
        store,
        (p) => sendKept(this.api, p),
        Date.now(),
        (p) => p.path !== "release",
      ).catch(() => 0);
    const list = this.pendingList();
    if (list.length === 0) return;
    const keep: PendingDone[] = [];
    for (const p of list) {
      if (Date.now() - p.at > PENDING_MAX_AGE_MS) continue;
      let ok: boolean;
      try {
        await within(
          this.limitMs,
          this.api.request("POST", `/v1/wakes/${p.wake_id}/done`, { body: p.body, maxRetries: 0 }),
        );
        ok = true;
      } catch (e) {
        const st = (e as { status?: number }).status;
        ok = st === 404 || st === 409;
      }
      if (!ok) keep.push({ ...p, tries: p.tries + 1 });
    }
    const now = this.pendingList().filter(
      (p) =>
        !list.some((q) => q.wake_id === p.wake_id) || keep.some((q) => q.wake_id === p.wake_id),
    );
    const merged = [...new Map([...now, ...keep].map((p) => [p.wake_id, p])).values()];
    this.savePending(merged);
    if (merged.length > 0)
      this.scheduleFlush(Math.min(5 * 60_000, 2000 * 2 ** Math.min(10, merged[0]!.tries)));
  }

  lifecycle(wakeId: string): RunLifecycle | undefined {
    return this.active.get(wakeId)?.lifecycle;
  }

  cancel(wakeId: string): boolean {
    this.recorded.delete(wakeId);
    const lc = this.active.get(wakeId)?.lifecycle;
    if (lc) {
      lc.finish(runStatus("failed", "cancelled"));
      lc.close();
    }
    const had = this.active.delete(wakeId);
    this.maybeStopTimer();
    return had;
  }

  async releaseAll(reason: string): Promise<void> {
    const ids = [...this.active.keys()];
    for (const [id, a] of this.active) {
      const st = runStatus("failed", reason === "shutting_down" ? "shutting_down" : "cancelled");
      a.lifecycle?.finish(st);
      const w = toWire(st);
      if (w && this.opts.status) void postRetried(this.opts.status.sink, id, w, this.limitMs);
      a.lifecycle?.close();
    }
    this.active.clear();
    this.maybeStopTimer();
    await Promise.all(
      ids.map((id) =>
        releaseOrKeep(this.api, this.opts.status?.store, id, reason).catch((e) => {
          this.log.warn("wake release failed", { wake_id: id, error: errorMessage(e) });
        }),
      ),
    );
  }

  private ensureRenewTimer(): void {
    if (this.renewTimer) return;
    this.renewTimer = setInterval(() => void this.renewAll(), this.opts.renewEveryMs ?? 8 * 60_000);
    this.renewTimer.unref?.();
  }
  private maybeStopTimer(): void {
    if (this.active.size === 0 && this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = undefined;
    }
    if (this.active.size === 0 && this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }
  private static lapsedByServer(e: unknown): boolean {
    return serverSays(e, "lease_expired") && (e as ApiError).details?.reason === "lapsed";
  }
  async renewAll(): Promise<void> {
    let retry = false;
    for (const [id, a] of [...this.active.entries()]) {
      if (a.lapsed) continue;
      try {
        await this.api.request("POST", `/v1/wakes/${id}/renew`, { body: { v: 1 } });
      } catch (e) {
        if (WakeTracker.lapsedByServer(e)) {
          a.lapsed = true;
          this.log.warn("wake lease lapsed; the run is kept, its answer is still taken", {
            wake_id: id,
          });
          continue;
        }
        if (serverSays(e, "lease_expired", "not_found")) {
          const lc = this.active.get(id)?.lifecycle;
          lc?.finish(runStatus("failed", "cancelled"));
          lc?.close();
          this.active.delete(id);
          this.opts.onLost?.(id);
        } else if ((e as Partial<ApiError>).retryable !== false) {
          retry = true;
        }
        this.log.warn("wake renew failed", { wake_id: id, error: errorMessage(e) });
      }
    }
    this.maybeStopTimer();
    if (retry && this.active.size > 0) this.scheduleRetry();
  }
  private scheduleRetry(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.renewAll();
    }, this.opts.renewRetryMs ?? 20_000);
    this.retryTimer.unref?.();
  }

  stop(): void {
    clearInterval(this.renewTimer);
    this.renewTimer = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  async settle(log = this.log): Promise<void> {
    for (const id of [...this.active.keys()]) {
      log.warn("a run ended without a final status; reporting it as failed", { wake_id: id });
      await this.finish(id, "error", failed("crashed").detail, {}, failed("crashed"));
    }
    this.stop();
  }
}

async function postRetried(
  sink: StatusSink,
  wakeId: string,
  r: import("../status/types.js").StatusReport,
  limitMs: number,
): Promise<void> {
  for (let i = 0; i < 3; i++) {
    try {
      if ((await within(limitMs, sink.post(wakeId, r))) !== "failed") return;
    } catch {
    }
    await new Promise((ok) => setTimeout(ok, 200 * (i + 1)));
  }
}

export function sameWake(
  asked: Pick<Wake, "id" | "conversation_id"> & { message_id?: string | null },
  got: Pick<Wake, "id" | "conversation_id"> & { message_id?: string | null },
): boolean {
  return (
    asked.id === got.id &&
    asked.conversation_id === got.conversation_id &&
    (asked.message_id ?? null) === (got.message_id ?? null)
  );
}

export async function releaseMismatch(
  api: ApiClient,
  wakeId: string,
  store?: PostStore,
): Promise<void> {
  await releaseOrKeep(api, store, wakeId, "claim_mismatch");
}
