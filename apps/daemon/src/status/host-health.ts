// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { HOST_FAILURES, isHostFailureReason, type HostFailureReason } from "@baoboo/protocol";
import type { Store } from "../core/store.js";

const KEY = "host.health";
export const BLOCK_MS = 30 * 60_000;
export const KEEP_MS = 24 * 60 * 60_000;

export type HostLane = "headless" | "live" | "fork" | "adapter";

export interface HostHealthEntry {
  host: string;
  reason: HostFailureReason;
  lane: HostLane;
  at: number;
  line?: string;
  fingerprint?: string;
  streak?: number;
}

export const PAUSE_AFTER = 2;
export const PAUSE_MS = 3 * 60_000;
const PAUSING: readonly string[] = ["timeout", "host_error"];

export function readHostHealth(store: Store, now = Date.now()): Record<string, HostHealthEntry> {
  try {
    const all = JSON.parse(store.getKv(KEY) ?? "{}") as Record<string, HostHealthEntry>;
    const out: Record<string, HostHealthEntry> = {};
    for (const [k, v] of Object.entries(all))
      if (v && isHostFailureReason(v.reason) && typeof v.at === "number" && now - v.at < KEEP_MS)
        out[k] = v;
    return out;
  } catch {
    return {};
  }
}

function write(store: Store, all: Record<string, HostHealthEntry>): void {
  try {
    store.setKv(KEY, JSON.stringify(all));
  } catch {
  }
}

const known = new WeakMap<object, Set<string>>();
function hostsWithRecord(store: Store): Set<string> {
  let s = known.get(store);
  if (!s) {
    s = new Set(Object.keys(readHostHealth(store)));
    known.set(store, s);
  }
  return s;
}
export function mayHaveHostRecord(store: Store, host: string): boolean {
  return hostsWithRecord(store).has(host);
}

export function recordHostFailure(store: Store, e: HostHealthEntry, now = Date.now()): void {
  probes(store).delete(e.host);
  const all = readHostHealth(store, now);
  const prev = all[e.host];
  const streak = PAUSING.includes(e.reason)
    ? prev && PAUSING.includes(prev.reason)
      ? (prev.streak ?? 1) + 1
      : 1
    : undefined;
  all[e.host] = {
    ...e,
    ...(e.line ? { line: e.line.slice(0, 200) } : {}),
    ...(streak !== undefined ? { streak } : {}),
  };
  write(store, all);
  hostsWithRecord(store).add(e.host);
}

export function clearHostFailure(store: Store, host: string, now = Date.now()): void {
  probes(store).delete(host);
  if (!mayHaveHostRecord(store, host)) return;
  const all = readHostHealth(store, now);
  hostsWithRecord(store).delete(host);
  if (!(host in all)) return;
  delete all[host];
  write(store, all);
}

export function blockingHostFailure(
  store: Store,
  host: string,
  fingerprint: string | undefined,
  now = Date.now(),
): HostHealthEntry | undefined {
  if (!mayHaveHostRecord(store, host)) return undefined;
  const e = readHostHealth(store, now)[host];
  if (!e || !HOST_FAILURES[e.reason].blocksHost) return undefined;
  if (now - e.at >= BLOCK_MS) return undefined;
  if (e.fingerprint !== undefined && fingerprint !== undefined && e.fingerprint !== fingerprint)
    return undefined;
  return e;
}

export function pausedHost(
  store: Store,
  host: string,
  now = Date.now(),
  o: { take?: boolean } = {},
): HostHealthEntry | undefined {
  if (!mayHaveHostRecord(store, host)) return undefined;
  const e = readHostHealth(store, now)[host];
  if (!e || !PAUSING.includes(e.reason) || (e.streak ?? 1) < PAUSE_AFTER) return undefined;
  if (now - e.at < PAUSE_MS) return { ...e, reason: "host_paused" };
  const m = probes(store);
  const t = m.get(host);
  if (t !== undefined && now - t < PAUSE_MS) return { ...e, reason: "host_paused" };
  if (o.take) m.set(host, now);
  return undefined;
}

const probing = new WeakMap<object, Map<string, number>>();
function probes(store: Store): Map<string, number> {
  let m = probing.get(store);
  if (!m) probing.set(store, (m = new Map()));
  return m;
}

export function headlessReadiness(
  store: Store,
  hosts: readonly string[],
  fingerprints: Readonly<Record<string, string | undefined>> = {},
  now = Date.now(),
): {
  headless: "ok" | "signed_out" | "model_unavailable" | "needs_fix";
  headless_reason?: HostFailureReason;
} {
  for (const h of hosts) {
    const b = blockingHostFailure(store, h, fingerprints[h], now);
    if (!b) continue;
    if (b.reason === "signed_out") return { headless: "signed_out", headless_reason: b.reason };
    if (b.reason === "model_unavailable")
      return { headless: "model_unavailable", headless_reason: b.reason };
    return { headless: "needs_fix", headless_reason: b.reason };
  }
  return { headless: "ok" };
}
