// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { serverAddress } from "./config.js";
import {
  HostRulesStore,
  hostRulesStatusSentence,
  type HostRulesFailure,
} from "../session-bind/host-rules.js";
import { unlistedVersionsSeen } from "./unlisted-versions.js";
import { HOST_MEASURED_ROUTE, measuredSerialOf } from "@baoboo/protocol/host-measured";
import { HostMeasuredStore, type HostMeasuredFailure } from "../session-bind/host-measured.js";

export const HOST_RULES_ROUTE = "/v1/host-rules";
export const MAX_RULES_BYTES = 64 * 1024;
const HOUR_MS = 60 * 60_000;

export type FetchOutcome =
  | { kind: "applied"; serial: number }
  | { kind: "unchanged" }
  | { kind: "none" }
  | { kind: "offline"; detail: string }
  | { kind: "refused"; reason: HostRulesFailure | "too_big" | "not_json" };

export interface HostRulesFetchDeps {
  home: string;
  server: () => string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
  store?: HostRulesStore;
  measuredStore?: HostMeasuredStore;
  timeoutMs?: number;
}

async function readCapped(res: Response, cap: number): Promise<string | undefined> {
  const len = Number(res.headers.get("content-length") ?? "0");
  if (len > cap) return undefined;
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > cap) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

function judgedAt(answeredAt: Date | undefined): Date {
  const local = new Date();
  return answeredAt && answeredAt.getTime() > local.getTime() ? answeredAt : local;
}
function dateOfResponse(res: Response): Date | undefined {
  const h = res.headers?.get?.("date");
  if (!h) return undefined;
  const t = new Date(h);
  return Number.isFinite(t.getTime()) ? t : undefined;
}

export async function fetchHostRulesOnce(d: HostRulesFetchDeps): Promise<FetchOutcome> {
  const store = d.store ?? new HostRulesStore(d.home);
  const stored = d.server();
  if (!stored) return { kind: "offline", detail: "no server configured" };
  const base = serverAddress(stored);
  let url: URL;
  try {
    url = new URL(HOST_RULES_ROUTE, base.replace(/\/+$/, "") + "/");
  } catch {
    return { kind: "offline", detail: "bad server address" };
  }
  let text: string | undefined;
  let answeredAt: Date | undefined;
  try {
    const res = await (d.fetch ?? fetch)(url, {
      redirect: "error",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(d.timeoutMs ?? 15_000),
    });
    if (res.status === 404) return { kind: "none" };
    if (!res.ok) return { kind: "offline", detail: `HTTP ${res.status}` };
    text = await readCapped(res, MAX_RULES_BYTES);
    answeredAt = dateOfResponse(res);
  } catch (e) {
    return { kind: "offline", detail: e instanceof Error ? e.name : "error" };
  }
  if (text === undefined) return { kind: "refused", reason: "too_big" };
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    return { kind: "refused", reason: "not_json" };
  }
  const before = store.highWater();
  const r = await store.applyAsync(envelope, (d.now ?? (() => judgedAt(answeredAt)))());
  if (r.ok) return { kind: "applied", serial: store.highWater() };
  if (r.reason === "rollback" && serialOf(envelope) === before) return { kind: "unchanged" };
  return { kind: "refused", reason: r.reason };
}

export type MeasuredFetchOutcome =
  | { kind: "applied"; serial: number }
  | { kind: "unchanged" }
  | { kind: "none" }
  | { kind: "off" }
  | { kind: "offline"; detail: string }
  | { kind: "refused"; reason: HostMeasuredFailure | "too_big" | "not_json" };

export async function fetchHostMeasuredOnce(d: HostRulesFetchDeps): Promise<MeasuredFetchOutcome> {
  const store = d.measuredStore ?? new HostMeasuredStore(d.home);
  if (!store.enabled) return { kind: "off" };
  const stored = d.server();
  if (!stored) return { kind: "offline", detail: "no server configured" };
  let url: URL;
  try {
    url = new URL(HOST_MEASURED_ROUTE, serverAddress(stored).replace(/\/+$/, "") + "/");
  } catch {
    return { kind: "offline", detail: "bad server address" };
  }
  let text: string | undefined;
  let answeredAt: Date | undefined;
  try {
    const res = await (d.fetch ?? fetch)(url, {
      redirect: "error",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(d.timeoutMs ?? 15_000),
    });
    if (res.status === 404) return { kind: "none" };
    if (!res.ok) return { kind: "offline", detail: `HTTP ${res.status}` };
    text = await readCapped(res, MAX_RULES_BYTES);
    answeredAt = dateOfResponse(res);
  } catch (e) {
    return { kind: "offline", detail: e instanceof Error ? e.name : "error" };
  }
  if (text === undefined) return { kind: "refused", reason: "too_big" };
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    return { kind: "refused", reason: "not_json" };
  }
  const before = store.highWater();
  const r = await store.applyAsync(envelope, (d.now ?? (() => judgedAt(answeredAt)))());
  if (r.ok) return { kind: "applied", serial: store.highWater() };
  if (r.reason === "rollback" && measuredSerialOf(envelope) === before)
    return { kind: "unchanged" };
  return { kind: "refused", reason: r.reason };
}

function serialOf(envelope: unknown): number | undefined {
  try {
    const p = (envelope as { payload?: unknown }).payload;
    if (typeof p !== "string") return undefined;
    const b = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { serial?: unknown };
    return Number.isInteger(b.serial) ? (b.serial as number) : undefined;
  } catch {
    return undefined;
  }
}

export const UNLISTED_EVERY_MS = HOUR_MS;
export const UNLISTED_LOOK_MS = 30_000;
export const EARLY_GAP_MS = 2 * 60_000;

export interface HostRulesUpdaterOptions {
  firstMs?: number;
  everyMs?: number;
  unlistedEveryMs?: number;
  lookMs?: number;
  earlyGapMs?: number;
  clock?: () => number;
  random?: () => number;
}

export function startHostRulesUpdater(
  d: HostRulesFetchDeps & { log?: (m: string) => void },
  o: HostRulesUpdaterOptions = {},
): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let said: string | undefined;
  let busy = false;
  const now = (): number => (o.clock ?? Date.now)();
  const date = (): Date => (d.now ?? (() => new Date()))();
  const started = now();
  let nextAt = started + (o.firstMs ?? 30_000);
  let lastFetch: number | undefined;
  const fetchedFor = new Set<string>();
  const unlisted = (): string[] => {
    try {
      const store = d.store ?? new HostRulesStore(d.home);
      return unlistedVersionsSeen(d.home, store.current(date()), date().getTime());
    } catch {
      return [];
    }
  };
  const jittered = (ms: number): number =>
    Math.round(ms * (0.9 + 0.2 * (o.random ?? Math.random)()));
  const run = async (): Promise<void> => {
    if (stopped) return;
    lastFetch = now();
    const r = await fetchHostRulesOnce(d).catch((): FetchOutcome => ({
      kind: "offline",
      detail: "error",
    }));
    if (r.kind === "applied") d.log?.(`Checked app versions updated (list ${r.serial}).`);
    const m = await fetchHostMeasuredOnce(d).catch((): MeasuredFetchOutcome => ({
      kind: "offline",
      detail: "error",
    }));
    if (m.kind === "applied") d.log?.(`More checked app versions arrived (list ${m.serial}).`);
    if (r.kind === "refused")
      d.log?.(
        r.reason === "expired"
          ? "The server's list of checked app versions was out of date, so Baoboo kept its current list and will check again later."
          : "Baoboo got a list of checked app versions it could not use, so it keeps the one it had. Nothing to do on your side.",
      );
    try {
      const line = hostRulesStatusSentence(
        (d.store ?? new HostRulesStore(d.home)).status((d.now ?? (() => new Date()))()),
      );
      if (line !== said && line) d.log?.(line.charAt(0).toUpperCase() + line.slice(1));
      said = line;
    } catch {
    }
    nextAt =
      now() +
      (unlisted().length > 0
        ? jittered(o.unlistedEveryMs ?? UNLISTED_EVERY_MS)
        : (o.everyMs ?? 6 * HOUR_MS));
  };
  const tick = async (): Promise<void> => {
    if (stopped || busy) return;
    busy = true;
    try {
      const fresh = unlisted().filter((v) => !fetchedFor.has(v));
      const early =
        fresh.length > 0 &&
        (lastFetch === undefined || now() - lastFetch >= (o.earlyGapMs ?? EARLY_GAP_MS));
      if (early) for (const v of fresh) fetchedFor.add(v);
      if (early || now() >= nextAt) await run();
    } finally {
      busy = false;
    }
  };
  const loop = (): void => {
    if (stopped) return;
    timer = setTimeout(
      () => void tick().finally(loop),
      Math.max(1, Math.min(o.lookMs ?? UNLISTED_LOOK_MS, nextAt - now())),
    );
    timer.unref?.();
  };
  loop();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
