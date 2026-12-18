// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AgentConfig } from "../core/config.js";
import type { Wake } from "@baoboo/protocol";
import type { WakeExecutor } from "../core/wakes.js";
import { runBoundMs } from "../headless/proc.js";
import { stopwatchForPoll } from "../core/awake.js";

export function trackInFlight(
  exec: WakeExecutor,
  n: { n: number; closed?: boolean },
): WakeExecutor {
  return {
    tier: exec.tier,
    execute: (w) => {
      if (n.closed) return Promise.resolve(undefined);
      n.n++;
      let p: Promise<unknown>;
      try {
        p = Promise.resolve(exec.execute(w));
      } catch (e) {
        p = Promise.reject(e);
      }
      return p.finally(() => {
        n.n--;
      });
    },
    ...(exec.cancel ? { cancel: (id: string) => exec.cancel!(id) } : {}),
  };
}

export function gateDeliveries<T extends { handles(w: Wake): boolean }>(
  binding: T,
  n: { closed?: boolean },
): T {
  return new Proxy(binding, {
    get(target, prop) {
      if (prop === "handles") return (w: Wake) => !n.closed && target.handles(w);
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

const HELD_MAX_MS = 10 * 60_000;

export function drainBoundMs(agents: Array<Pick<AgentConfig, "wake_timeout_minutes">>): number {
  let max = HELD_MAX_MS + 30_000;
  for (const a of agents)
    max = Math.max(max, 2 * runBoundMs((a.wake_timeout_minutes ?? 20) * 60_000) + 60_000);
  return max;
}

export async function waitUntilIdle(
  busy: () => boolean,
  boundMs: number,
  pollMs = 500,
  now: () => number = () => Date.now(),
): Promise<"idle" | "bound"> {
  const watch = stopwatchForPoll(pollMs, now);
  for (;;) {
    if (!busy()) return "idle";
    const left = boundMs - watch.elapsed();
    if (left <= 0) return "bound";
    await new Promise((r) => setTimeout(r, Math.min(pollMs, left)));
  }
}

export const drainBoundNotice = (boundMs: number): string =>
  `waited ${boundMs < 60_000 ? `${Math.ceil(boundMs / 1000)} s` : `${Math.ceil(boundMs / 60_000)} min`} for its answer to finish, then stopped anyway; that answer did not finish.`;

export const HAND_BACK_MS = 3000;

export function withinMs(p: Promise<unknown>, ms: number): Promise<unknown> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([
    p.catch(() => undefined),
    new Promise((r) => (t = setTimeout(r, ms))),
  ]).finally(() => clearTimeout(t));
}

export const waitingSentence = (n: number): string =>
  `Waiting for ${n} ${n === 1 ? "answer" : "answers"} to finish. Press Ctrl-C to stop now.`;
