// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const RECONNECT_BACKOFF_BASE_MS = 1_000;
export const RECONNECT_BACKOFF_CAP_MS = 10_000;
export const RECONNECT_RETRY_AFTER_CAP_MS = 5_000;
export const RECONNECT_RETRY_AFTER_FLOOR_MS = 500;
export const RECONNECT_HINT_CLOSE_CODE = 4500;

export interface ReconnectStreak {
  readonly attempt: number;
  readonly hintUsed: boolean;
}

export const RECONNECT_STREAK_START: ReconnectStreak = Object.freeze({
  attempt: 0,
  hintUsed: false,
});

export interface ReconnectLastError {
  readonly code?: unknown;
  readonly retry_after_ms?: unknown;
}

export interface ReconnectTiming {
  random?: () => number;
  baseMs?: number;
  capMs?: number;
}

export function reconnectDelayMs(
  attempt: number,
  random: () => number = Math.random,
  baseMs: number = RECONNECT_BACKOFF_BASE_MS,
  capMs: number = RECONNECT_BACKOFF_CAP_MS,
): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.floor(random() * ceiling);
}

export function retryAfterHintMs(
  code: number,
  lastError: ReconnectLastError | null | undefined,
): number | undefined {
  if (code !== RECONNECT_HINT_CLOSE_CODE || lastError?.code !== "unavailable") return undefined;
  const ms = lastError.retry_after_ms;
  if (typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < 0) return undefined;
  return Math.min(Math.max(ms, RECONNECT_RETRY_AFTER_FLOOR_MS), RECONNECT_RETRY_AFTER_CAP_MS);
}

export interface ReconnectStep {
  readonly delayMs: number;
  readonly hinted: boolean;
  readonly streak: ReconnectStreak;
}

export function nextReconnect(
  streak: ReconnectStreak,
  code: number,
  lastError: ReconnectLastError | null | undefined,
  timing: ReconnectTiming = {},
): ReconnectStep {
  const random = timing.random ?? Math.random;
  const ordinary = (attempt: number) =>
    reconnectDelayMs(attempt, random, timing.baseMs, timing.capMs);
  const w = retryAfterHintMs(code, lastError);
  if (w === undefined)
    return {
      delayMs: ordinary(streak.attempt),
      hinted: false,
      streak: { attempt: streak.attempt + 1, hintUsed: streak.hintUsed },
    };
  if (!streak.hintUsed)
    return {
      delayMs: w + Math.floor(random() * (w / 4)),
      hinted: true,
      streak: { attempt: 1, hintUsed: true },
    };
  return {
    delayMs: w + ordinary(streak.attempt),
    hinted: true,
    streak: { attempt: streak.attempt + 1, hintUsed: true },
  };
}
