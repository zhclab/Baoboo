// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { HOST_FAILURES, isHostFailureReason, type HostFailureReason } from "@baoboo/protocol";
import type { StatusReport } from "./types.js";
import { classifyHostFailure, isPlanLimitText } from "./host-failure.js";

export const GENERIC_ERROR_DETAIL = "The AI's app reported an error.";

const GENERIC_ERROR_STEP =
  "The AI's app reported an error. If it keeps happening, to see why, its owner can run:\n  baoboo doctor";

const RESET_PART =
  /(?:\u00b7|\||-|,|^|\s)\s*resets?\s+(?:at\s+|on\s+)?([^\u00b7\n]{1,48}?)\s*(?=\u00b7|$|\n|\.\s)/i;

export { isPlanLimitText };

export function resetTextOf(text: string): string | undefined {
  const m = RESET_PART.exec(text);
  return m?.[1]?.trim() || undefined;
}

export function resetsAtFromEpoch(v: unknown, now: number = Date.now()): string | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  const ms = v > 1e12 ? v : v * 1000;
  if (ms < now - 60_000 || ms > now + 62 * 86_400_000) return undefined;
  return new Date(ms).toISOString();
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function zoneOffsetMs(zone: string | undefined, at: number): number | undefined {
  try {
    const f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
    const local = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour! % 24, +p.minute!, +p.second!);
    return local - Math.floor(at / 1000) * 1000;
  } catch {
    return undefined;
  }
}

function localParts(
  zone: string | undefined,
  at: number,
): { y: number; m: number; d: number } | undefined {
  const off = zoneOffsetMs(zone, at);
  if (off === undefined) return undefined;
  const t = new Date(at + off);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate() };
}

function fromLocal(
  zone: string | undefined,
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
): number | undefined {
  const guess = Date.UTC(y, mo, d, h, mi);
  const o1 = zoneOffsetMs(zone, guess);
  if (o1 === undefined) return undefined;
  const o2 = zoneOffsetMs(zone, guess - o1) ?? o1;
  return guess - o2;
}

export function resetsAtFromText(t: string, now: number = Date.now()): string | undefined {
  const m =
    /^(?:([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (?:(\d{4}),? )?(?:at )?)?(\d{1,2})(?::(\d{2}))?\s?([ap])\.?m\.?(?:\s*\(([A-Za-z_+\-/0-9]{1,40})\))?$/i.exec(
      t.trim(),
    );
  if (!m) return undefined;
  const zone = m[7];
  let h = Number(m[4]);
  const mi = m[5] ? Number(m[5]) : 0;
  if (h < 1 || h > 12 || mi > 59) return undefined;
  if (m[6]!.toLowerCase() === "p" && h !== 12) h += 12;
  if (m[6]!.toLowerCase() === "a" && h === 12) h = 0;
  const today = localParts(zone, now);
  if (!today) return undefined;
  let at: number | undefined;
  if (m[1]) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    const d = Number(m[2]);
    if (mo < 0 || d < 1 || d > 31) return undefined;
    const y = m[3] ? Number(m[3]) : today.y;
    at = fromLocal(zone, y, mo, d, h, mi);
    if (at !== undefined && !m[3] && at < now - 86_400_000)
      at = fromLocal(zone, y + 1, mo, d, h, mi);
  } else {
    at = fromLocal(zone, today.y, today.m, today.d, h, mi);
    if (at !== undefined && at <= now) at += 86_400_000;
  }
  return at === undefined ? undefined : resetsAtFromEpoch(at, now);
}

export function planResetOf(ev: Record<string, unknown>): number | undefined {
  const params = (ev.api_error_params ?? ev.apiErrorParams) as
    { rate_limit_info?: unknown } | undefined;
  const info = (ev.type === "rate_limit_event" ? ev.rate_limit_info : params?.rate_limit_info) as
    { status?: unknown; resetsAt?: unknown } | undefined;
  if (!info || info.status !== "rejected") return undefined;
  return typeof info.resetsAt === "number" ? info.resetsAt : undefined;
}

export interface PlanSignals {
  apiError?: string;
  resetsAt?: number;
}

export function nextPlanSignals(s: PlanSignals, ev: Record<string, unknown>): PlanSignals {
  if (ev.type === "rate_limit_event") {
    const at = planResetOf(ev);
    return {
      ...(s.apiError !== undefined ? { apiError: s.apiError } : {}),
      ...(at !== undefined ? { resetsAt: at } : {}),
    };
  }
  if (ev.type !== "assistant" && ev.type !== "user") return s;
  if (typeof ev.parent_tool_use_id === "string") return s;
  if (
    ev.type === "assistant" &&
    (ev.is_api_error_message === true || typeof ev.error === "string")
  ) {
    const at = planResetOf(ev) ?? s.resetsAt;
    return {
      ...(typeof ev.api_error === "string" ? { apiError: ev.api_error } : {}),
      ...(at !== undefined ? { resetsAt: at } : {}),
    };
  }
  return {};
}

export function planLimitReport(
  text: string,
  resetsAtEpoch?: unknown,
  now: number = Date.now(),
): StatusReport {
  const fromHost = resetsAtFromEpoch(resetsAtEpoch, now);
  const rt = fromHost ? undefined : resetTextOf(text);
  const at = fromHost ?? (rt ? resetsAtFromText(rt, now) : undefined);
  return { phase: "provider_limit", reason: "usage_exhausted", ...(at ? { resets_at: at } : {}) };
}

export function reportFor(r: HostFailureReason): StatusReport {
  if (r === "signed_out") return { phase: "unreachable", reason: "signed_out" };
  if (r === "usage_exhausted" || r === "rate_limited")
    return { phase: "provider_limit", reason: r };
  if (r === "host_error") return errorReport();
  return { phase: HOST_FAILURES[r].phase, reason: r, detail: HOST_FAILURES[r].full };
}

export function classifyClaudeError(
  code: string | undefined,
  text: string | undefined,
  status?: number,
  d1: { resetsAt?: unknown; apiError?: string | undefined } = {},
): StatusReport {
  return withPlanReset(
    reportFor(
      classifyHostFailure({ host: "claude-code", code, text, status, apiError: d1.apiError }),
    ),
    text,
    d1.resetsAt,
  );
}

export function classifyCodexError(
  code: string | undefined,
  text: string | undefined,
): StatusReport {
  return withPlanReset(reportFor(classifyHostFailure({ host: "codex", code, text })), text);
}

export function reasonOfReport(r: StatusReport): HostFailureReason {
  if (r.phase === "unreachable" && r.reason === "signed_out") return "signed_out";
  if (r.phase === "provider_limit")
    return r.reason === "usage_exhausted" ? "usage_exhausted" : "rate_limited";
  return isHostFailureReason(r.reason) ? r.reason : "host_error";
}

export function classifyErrorText(text: string, resetsAt?: unknown): StatusReport {
  return withPlanReset(reportFor(classifyHostFailure({ host: "other", text })), text, resetsAt);
}

export function withPlanReset(
  r: StatusReport,
  text: string | undefined,
  resetsAt?: unknown,
): StatusReport {
  if (r.phase !== "provider_limit" || r.reason !== "usage_exhausted") return r;
  return planLimitReport(text ?? "", resetsAt);
}

export const PLAN_LIMIT_SENTENCE =
  "The AI service account this AI uses hit a usage or billing limit.";

export function failureSentence(r: StatusReport): string {
  if (r.phase === "provider_limit")
    return r.reason === "usage_exhausted"
      ? PLAN_LIMIT_SENTENCE
      : "The app this AI answers from is busy or has hit a limit.";
  if (r.phase === "unreachable")
    return r.reason === "signed_out"
      ? "The AI's app couldn't use its sign-in."
      : "The AI's conversation can't be reached right now. To see why, its owner can run:\n  baoboo doctor";
  return r.detail === undefined || r.detail === GENERIC_ERROR_DETAIL
    ? GENERIC_ERROR_STEP
    : r.detail;
}

export const errorReport = (detail: string = GENERIC_ERROR_DETAIL): StatusReport => ({
  phase: "error",
  detail,
});
