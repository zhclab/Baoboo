// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  DELIVERY_APP_LANE_CAPABILITY,
  DELIVERY_CAPABILITY,
  DELIVERY_ROUTES,
  WakeReportResponseSchema,
  serverSupportsDelivery,
  type HAND_OFF_LANES,
  type OnComputerReason,
  type WakeReportRequest,
} from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import { errorMessage } from "./util.js";
import { nullLogger, type Logger } from "./logger.js";
import { SERVER_CAPS_KEY } from "./store.js";
import { processInfo, type ProcInfo } from "./proc.js";

export type HandOffLane = (typeof HAND_OFF_LANES)[number];

export interface ReportStore {
  db: {
    prepare(sql: string): {
      run(...a: unknown[]): { changes: number };
      get(...a: unknown[]): unknown;
    };
  };
  getKv(key: string): string | undefined | null;
}

export const WAKE_REPORT_TIMEOUT_MS = 30_000;

export interface ReportTarget {
  api: ApiClient;
  store: ReportStore;
  serverHas?: (capability: string) => boolean;
}

export type ReportResult =
  "accepted" | "canceled" | "ended" | "gone" | "not_ours" | "failed" | "unsupported";

export function reportsSupported(t: ReportTarget): boolean {
  if (t.serverHas) return t.serverHas(DELIVERY_CAPABILITY);
  return serverSupportsDelivery(storedCapabilities(t.store));
}

export function appLaneSupported(t: ReportTarget): boolean {
  if (t.serverHas) return t.serverHas(DELIVERY_APP_LANE_CAPABILITY);
  return storedCapabilities(t.store).includes(DELIVERY_APP_LANE_CAPABILITY);
}

function storedCapabilities(store: ReportStore): string[] {
  try {
    const caps = JSON.parse(store.getKv(SERVER_CAPS_KEY) ?? "[]") as unknown;
    return Array.isArray(caps) ? caps.filter((c): c is string => typeof c === "string") : [];
  } catch {
    return [];
  }
}

export function mayHandOff(r: ReportResult): boolean {
  return r === "accepted" || r === "unsupported";
}

export async function reportWake(
  t: ReportTarget,
  wakeId: string,
  body: WakeReportRequest,
  log: Logger = nullLogger,
): Promise<ReportResult> {
  return (await reportWakeDetailed(t, wakeId, body, log)).result;
}

export async function reportWakeDetailed(
  t: ReportTarget,
  wakeId: string,
  body: WakeReportRequest,
  log: Logger = nullLogger,
  o: { timeoutMs?: number } = {},
): Promise<{ result: ReportResult; state?: string }> {
  if (!reportsSupported(t)) {
    if (body.kind === "hand_off") noteHanded(t.store, wakeId, body.lane);
    return { result: "unsupported" };
  }
  const route = DELIVERY_ROUTES.wakes_report;
  try {
    const res = await t.api.request(route.method, route.path.replace("{id}", wakeId), {
      body: { ...body, v: 1 },
      schema: WakeReportResponseSchema,
      maxRetries: 2,
      signal: AbortSignal.timeout(o.timeoutMs ?? WAKE_REPORT_TIMEOUT_MS),
    });
    const r = res.data.result;
    const out: ReportResult = r === "accepted" || r === "canceled" || r === "ended" ? r : "failed";
    if (out !== "accepted")
      log.info("wake report answered", {
        wake_id: wakeId,
        kind: body.kind,
        result: r,
        rule: res.data.rule ?? null,
        state: res.data.state ?? null,
      });
    if (out === "accepted" && body.kind === "hand_off") noteHanded(t.store, wakeId, body.lane);
    return { result: out, state: res.data.state };
  } catch (e) {
    const status = (e as { status?: number }).status;
    const code = (e as { code?: string }).code;
    if (status === 404) {
      log.info("wake report: the server does not have this wake", { wake_id: wakeId, code });
      return { result: "gone" };
    }
    if (status === 409) {
      log.info("wake report refused: not this device's wake", { wake_id: wakeId, code });
      return { result: "not_ours" };
    }
    log.warn("wake report failed", { wake_id: wakeId, kind: body.kind, error: errorMessage(e) });
    return { result: "failed" };
  }
}

export const reportHandOff = (
  t: ReportTarget,
  wakeId: string,
  lane: HandOffLane,
  log?: Logger,
): Promise<ReportResult> => reportWake(t, wakeId, { kind: "hand_off", lane, v: 1 }, log);

export const reportHead = (t: ReportTarget, wakeId: string, log?: Logger): Promise<ReportResult> =>
  reportWake(t, wakeId, { kind: "head", v: 1 }, log);

export const reportHeadDetailed = (t: ReportTarget, wakeId: string, log?: Logger) =>
  reportWakeDetailed(t, wakeId, { kind: "head", v: 1 }, log);

const STARTABLE_STATES: ReadonlySet<string> = new Set([
  "recorded",
  "waiting_for_computer",
  "waiting_for_app",
  "sent",
  "on_computer",
]);
export function serverStateAllowsStart(state: string | undefined): boolean {
  return state !== undefined && STARTABLE_STATES.has(state);
}

export const reportSubReason = (
  t: ReportTarget,
  wakeId: string,
  sub: OnComputerReason,
  log?: Logger,
): Promise<ReportResult> =>
  reportWake(t, wakeId, { kind: "sub_reason", sub_reason: sub, v: 1 }, log);

export const reportRelease = (
  t: ReportTarget,
  wakeId: string,
  reason: string,
  log?: Logger,
): Promise<ReportResult> => reportWake(t, wakeId, { kind: "release", reason, v: 1 }, log);

const HANDED_PREFIX = "wk3.handed.";
const KEEP_MS = 2 * 24 * 3600_000;

function noteHanded(store: ReportStore, wakeId: string, lane: string, now = Date.now()): void {
  store.db
    .prepare(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(HANDED_PREFIX + wakeId, `${lane}|${now}`);
}

export function handedLane(store: ReportStore, wakeId: string): string | undefined {
  const row = store.db.prepare("SELECT value FROM kv WHERE key = ?").get(HANDED_PREFIX + wakeId) as
    { value: string } | undefined;
  return row?.value.split("|")[0];
}

export function wasHandedOff(store: ReportStore, wakeId: string): boolean {
  return !!store.db.prepare("SELECT 1 AS x FROM kv WHERE key = ?").get(HANDED_PREFIX + wakeId);
}


export type WakeTaker = "engine" | "channel";
const TAKER_PREFIX = "wk3.taker.";

export interface TakerRow {
  who: WakeTaker;
  state: "taken" | "handing" | "done";
  at: number;
  pid: number;
  pstart: number;
  raw: string;
}

function parseRow(raw: string | undefined): TakerRow | undefined {
  if (!raw) return undefined;
  const [who, at, pid, state, pstart] = raw.split("|");
  if (who !== "engine" && who !== "channel") return undefined;
  return {
    who,
    at: Number(at) || 0,
    pid: Number(pid) || 0,
    state: state === "handing" ? "handing" : state === "done" ? "done" : "taken",
    pstart: Number(pstart) || 0,
    raw,
  };
}

let ownStart: number | undefined;
export function ownProcessStart(): number {
  ownStart ??= processInfo(process.pid).startEpochMs ?? 0;
  return ownStart;
}

export function writerGone(
  row: TakerRow,
  info: (pid: number) => ProcInfo = (pid) => processInfo(pid),
): boolean {
  if (!row.pid) return true;
  const p = info(row.pid);
  if (!p.alive) return true;
  if (row.pstart && p.startEpochMs && Math.abs(p.startEpochMs - row.pstart) > 2000) return true;
  return false;
}

export function takerRow(store: ReportStore, wakeId: string): TakerRow | undefined {
  const row = store.db.prepare("SELECT value FROM kv WHERE key = ?").get(TAKER_PREFIX + wakeId) as
    { value: string } | undefined;
  return parseRow(row?.value);
}

export function takerOf(store: ReportStore, wakeId: string): WakeTaker | undefined {
  return takerRow(store, wakeId)?.who;
}

export function takeWake(
  store: ReportStore,
  wakeId: string,
  who: WakeTaker,
  o: { now?: number; pid?: number; pstart?: number } = {},
): boolean {
  const pstart = o.pstart ?? (o.pid === undefined ? ownProcessStart() : 0);
  const value = `${who}|${o.now ?? Date.now()}|${o.pid ?? process.pid}|taken|${pstart}`;
  const r = store.db
    .prepare("INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)")
    .run(TAKER_PREFIX + wakeId, value);
  if (r.changes === 1) return true;
  const cur = takerRow(store, wakeId);
  if (cur?.who === who && cur.pid === (o.pid ?? process.pid)) return true;
  if (
    who === "engine" &&
    o.pid === undefined &&
    cur?.who === "engine" &&
    cur.state === "taken" &&
    writerGone(cur)
  )
    return takeOver(store, wakeId, cur);
  return false;
}

export function markHanding(store: ReportStore, wakeId: string, pid = process.pid): boolean {
  const cur = takerRow(store, wakeId);
  if (!cur || cur.who !== "channel" || cur.pid !== pid) return false;
  const r = store.db
    .prepare("UPDATE kv SET value = ? WHERE key = ? AND value = ?")
    .run(`channel|${cur.at}|${pid}|handing|${cur.pstart}`, TAKER_PREFIX + wakeId, cur.raw);
  return r.changes === 1;
}

export function markDone(store: ReportStore, wakeId: string, pid = process.pid): boolean {
  const cur = takerRow(store, wakeId);
  if (!cur || cur.who !== "channel" || cur.pid !== pid) return false;
  const r = store.db
    .prepare("UPDATE kv SET value = ? WHERE key = ? AND value = ?")
    .run(`channel|${cur.at}|${pid}|done|${cur.pstart}`, TAKER_PREFIX + wakeId, cur.raw);
  return r.changes === 1;
}

export function takeOver(
  store: ReportStore,
  wakeId: string,
  expected: TakerRow,
  now = Date.now(),
): boolean {
  const r = store.db
    .prepare("UPDATE kv SET value = ? WHERE key = ? AND value = ?")
    .run(
      `engine|${now}|${process.pid}|taken|${ownProcessStart()}`,
      TAKER_PREFIX + wakeId,
      expected.raw,
    );
  return r.changes === 1;
}

export function dropTaker(store: ReportStore, wakeId: string, who: WakeTaker): void {
  const cur = takerRow(store, wakeId);
  if (!cur || cur.who !== who) return;
  store.db
    .prepare("DELETE FROM kv WHERE key = ? AND value = ?")
    .run(TAKER_PREFIX + wakeId, cur.raw);
}

export function processAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

export function pruneTakers(store: ReportStore, now = Date.now()): void {
  for (const prefix of [TAKER_PREFIX, HANDED_PREFIX])
    try {
      store.db
        .prepare(
          "DELETE FROM kv WHERE key LIKE ? AND CAST(substr(value, instr(value, '|') + 1) AS INTEGER) < ?",
        )
        .run(`${prefix}%`, now - KEEP_MS);
    } catch {
    }
}
