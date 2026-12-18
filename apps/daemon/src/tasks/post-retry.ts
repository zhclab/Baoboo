// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ApiError, DaemonOfflineError } from "../api/errors.js";
import { newId } from "../core/util.js";
import { AwakeStopwatch } from "../core/awake.js";

export const REPLY_RETRY_TOTAL_MS = 120_000;

export function serverUnreachable(err: unknown): boolean {
  return (
    err instanceof DaemonOfflineError ||
    (err instanceof ApiError && err.status >= 500 && err.retryable)
  );
}

export function certainlyNotArrived(err: unknown): boolean {
  if (err instanceof DaemonOfflineError) return !err.mayHaveArrived;
  return (
    serverUnreachable(err) && !(err instanceof ApiError && err.details?.reason === "new_work_rate")
  );
}

export async function postWithRetry<T>(
  send: (clientMsgId: string) => Promise<T>,
  o: {
    signal: AbortSignal;
    clientMsgId?: string;
    stop?: () => boolean;
    totalMs?: number;
    now?: () => number;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
): Promise<T> {
  const clientMsgId = o.clientMsgId ?? newId();
  const now = o.now ?? Date.now;
  const total = o.totalMs ?? REPLY_RETRY_TOTAL_MS;
  const awake = new AwakeStopwatch(now);
  const sleep =
    o.sleep ??
    ((ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      }));
  for (;;) {
    try {
      return await send(clientMsgId);
    } catch (err) {
      const wait =
        err instanceof ApiError && err.code === "rate_limited"
          ? Math.min(Math.max(err.retryAfterMs ?? 1000, 50), 30_000)
          : null;
      if (wait === null || o.stop?.() || awake.elapsed() + wait > total) throw err;
      await sleep(wait, o.signal);
      if (o.signal.aborted) throw err;
    }
  }
}

export const LIVE_REPLY_AWAKE_MS = 10 * 60_000;
const REPLY_KEEP_WALL_MS = 24 * 3_600_000;

export async function postThroughWake<T>(
  send: (clientMsgId: string) => Promise<T>,
  o: {
    clientMsgId: string;
    stop?: () => boolean;
    awakeMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    retryOn?: (err: unknown) => boolean;
  },
): Promise<T> {
  const now = o.now ?? (() => Date.now());
  const budget = o.awakeMs ?? LIVE_REPLY_AWAKE_MS;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const endWall = now() + REPLY_KEEP_WALL_MS;
  let awake = new AwakeStopwatch(now);
  for (let backoff = 1000; ;) {
    try {
      return await send(o.clientMsgId);
    } catch (err) {
      const limited = err instanceof ApiError && err.code === "rate_limited";
      if (!(o.retryOn ? o.retryOn(err) : limited || serverUnreachable(err))) throw err;
      awake.elapsed();
      if (awake.slept) {
        awake = new AwakeStopwatch(now);
        backoff = 1000;
      }
      if (o.stop?.() || awake.elapsed() >= budget || now() >= endWall) throw err;
      const wait = limited
        ? Math.min(Math.max((err as ApiError).retryAfterMs ?? 1000, 50), 30_000)
        : backoff;
      if (!limited) backoff = Math.min(backoff * 2, 30_000);
      await sleep(wait);
    }
  }
}
