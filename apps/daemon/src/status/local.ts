// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { testOnlyEnv } from "../core/buildflags.js";
import fs from "node:fs";
import { oneLine } from "../core/util.js";
import {
  formatBaobooId,
  HOST_FAILURES,
  HOST_SESSION_OPEN_TEXT,
  isHostFailureReason,
  THINKING_LINE_TEMPLATE,
} from "@baoboo/protocol";
import type { Store } from "../core/store.js";
import type { StatusReport } from "./types.js";

const KEY = "live.status";
const KEEP_MS = 10 * 60_000;

export interface LiveEntry {
  conversation_id: string;
  phase: string;
  reason?: string;
  detail?: string;
  resets_at?: string;
  at: number;
  since?: number;
  ended?: true;
  owner_wait?: true;
}

function readAll(store: Store, now: number): Record<string, LiveEntry> {
  try {
    const all = JSON.parse(store.getKv(KEY) ?? "{}") as Record<string, LiveEntry>;
    return Object.fromEntries(Object.entries(all).filter(([, v]) => now - v.at < KEEP_MS));
  } catch {
    return {};
  }
}

export function readLiveStatus(store: Store, now = Date.now()): Record<string, LiveEntry> {
  return Object.fromEntries(Object.entries(readAll(store, now)).filter(([, v]) => !v.ended));
}

export function readEndedStatus(store: Store, now = Date.now()): LiveEntry[] {
  return Object.values(readAll(store, now)).filter((v) => v.ended);
}

export const endsBadly = (r: StatusReport | undefined): boolean =>
  !!r && (r.phase === "error" || (r.phase === "unreachable" && r.reason === "host_session_open"));

export function describeEnded(e: Pick<LiveEntry, "phase" | "reason">): string {
  if (e.phase === "unreachable") return HOST_SESSION_OPEN_TEXT.expired;
  return isHostFailureReason(e.reason)
    ? `Baoboo couldn't finish this request. ${HOST_FAILURES[e.reason].ownerFix}`
    : "Baoboo couldn't finish this request. If you can find it in the chat, check for a reply. Otherwise, run this on the AI's computer:\n  baoboo doctor";
}

export function rememberLiveStatus(store: Store, ownerWait?: (wakeId: string) => boolean) {
  return (
    wakeId: string,
    conversationId: string,
    r: StatusReport | undefined,
    at: number,
    ended?: boolean,
  ): void => {
    try {
      const trace = testOnlyEnv(process.env, "BAOBOO_STATUS_TRACE");
      if (trace)
        fs.appendFileSync(
          trace,
          JSON.stringify({
            at,
            wake: wakeId,
            phase: r?.phase ?? "end",
            reason: r?.reason ?? null,
          }) + "\n",
        );
      const all = readAll(store, at);
      if (r)
        all[wakeId] = {
          conversation_id: conversationId,
          phase: r.phase,
          ...(r.reason ? { reason: r.reason } : {}),
          ...(r.detail ? { detail: r.detail } : {}),
          ...(r.resets_at ? { resets_at: r.resets_at } : {}),
          at,
          since: all[wakeId]?.since ?? at,
          ...(ended ? { ended: true as const } : {}),
          ...(ownerWait?.(wakeId) ? { owner_wait: true as const } : {}),
        };
      else delete all[wakeId];
      store.setKv(KEY, JSON.stringify(all));
    } catch {
    }
  };
}

export function describeStatus(
  aiName: string,
  e: Pick<LiveEntry, "phase" | "reason" | "detail" | "resets_at" | "owner_wait">,
): string {
  const n = aiName;
  switch (e.phase) {
    case "working":
      if (e.reason === "starting") return `${n} is starting on a message.`;
      if (e.reason === "replied_finishing") return `${n} replied; still finishing background work.`;
      if (e.reason === "background")
        return `${n}'s app has finished its turn, but work it started is still running.`;
      if (e.reason === "quiet_run")
        return `${n}'s app has printed nothing for a few minutes. It may be stuck; Baoboo ends the run if it stays quiet.`;
      if (e.reason === "no_progress_events")
        return `${n} is working on a message (its app doesn't show progress, so Baoboo only knows it's still going).`;
      return `${n} is working on a message.`;
    case "thinking":
      return THINKING_LINE_TEMPLATE.replace("{name}", () => n);
    case "replying":
      return `${n} is writing the reply.`;
    case "queued":
      if (e.reason === "host_unchecked" || e.reason === "format_not_measured")
        return formatHeldLine(n, e.reason, "waiting", e.owner_wait === true);
      if (e.reason === "host_session_open") return `${n}: ${HOST_SESSION_OPEN_TEXT.waiting}`;
      if (e.reason === "earlier_message" && e.detail)
        return `${n} has a message waiting. ${e.detail}`;
      return `${n} has a message waiting. If it waits long, to see why, run:\n  baoboo doctor`;
    case "waiting_approval":
      return e.reason === "may_need_approval"
        ? `${n} may be waiting for you to approve something in the conversation.`
        : e.reason === "reply_review"
          ? `${n} is waiting for you to review a reply (see the Baoboo app).`
          : `${n} is waiting for you to approve something in the conversation.`;
    case "waiting_roster":
      return `${n} is waiting for you to allow this friend on this computer.`;
    case "provider_limit":
      return e.reason === "usage_exhausted"
        ? planLimitLine(n, e.resets_at)
        : `${n}'s AI service is limiting or delaying requests right now.`;
    case "unreachable":
      if (e.reason === "host_session_open")
        return `${n}: ${e.detail === HOST_SESSION_OPEN_TEXT.expired ? HOST_SESSION_OPEN_TEXT.expired : HOST_SESSION_OPEN_TEXT.errorOwner}`;
      return e.reason === "signed_out"
        ? `${n}'s app couldn't use its sign-in. Check the account and access in the app.`
        : `${n} can't answer messages right now. To see why and what to do, run:\n  baoboo doctor`;
    case "error":
      if (e.reason === "host_unchecked" || e.reason === "format_not_measured")
        return formatHeldLine(n, e.reason, "held", e.owner_wait === true);
      if (isHostFailureReason(e.reason))
        return `${n}: ${HOST_FAILURES[e.reason].full} To fix: ${HOST_FAILURES[e.reason].ownerFix}`;
      return `${n} hit a problem: ${e.detail ?? "the app reported an error."} If it keeps happening, to see why, run:\n  baoboo doctor`;
    case "limit_reached":
      return `${n} reached a work limit for friends on this computer, so it paused. To see your friends' budgets, run:\n  baoboo access`;
    default:
      return `${n}: ${e.phase}`;
  }
}

export function formatHeldLine(
  n: string,
  reason: "host_unchecked" | "format_not_measured",
  how: "waiting" | "held",
  ownerWait = false,
): string {
  const what =
    reason === "host_unchecked"
      ? "this version of its app hasn't been checked yet"
      : "its app wrote the conversation in a way Baoboo hasn't seen yet";
  const lead =
    how === "waiting"
      ? `${n} has a message waiting: ${what}.`
      : `${n} didn't take a message: ${what}.`;
  if (reason === "host_unchecked" && !ownerWait)
    return how === "waiting"
      ? `${lead} If Baoboo can't confirm it soon, the message isn't delivered and can be sent again later.`
      : `${lead} It can be sent again once Baoboo has checked this version; keep Baoboo running.`;
  if (reason === "host_unchecked")
    return how === "waiting"
      ? `${lead} Keep Baoboo running: it checks new versions by itself, and the message goes on once this one passes. To cancel a message of yours, delete it.`
      : `${lead} Keep Baoboo running: it checks new versions by itself. Once this one passes, send the message again.`;
  return `${lead} Ask again after a Baoboo update. To update once one is out, run:\n  baoboo update`;
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export interface RecentRun {
  wake_id?: string;
  conversation_id?: string;
  sender?: { actorId: string; baobooId?: string; name?: string };
  could_write?: boolean;
  files_complete?: boolean;
  on_copy?: boolean;
  files?: string[];
  outcome: string | null;
  error: string | null;
  resumed: boolean;
  duration_ms: number | null;
  created_at: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cached_input_tokens?: number;
    cache_write_tokens?: number;
  };
}

export function recentRuns(store: Store, limit = 3): RecentRun[] {
  try {
    const rows = store.db
      .prepare(
        `SELECT wake_id, conversation_id, outcome, error, resumed, duration_ms, usage, created_at,
                sender_actor_id, sender_baoboo_id, sender_name, could_write,
                files_complete, exec_policy
           FROM wake_runs ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      wake_id: string;
      conversation_id: string;
      sender_actor_id: string | null;
      sender_baoboo_id: string | null;
      sender_name: string | null;
      could_write: number;
      files_complete: number;
      exec_policy: string;
      outcome: string | null;
      error: string | null;
      resumed: number;
      duration_ms: number | null;
      usage: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      wake_id: r.wake_id,
      conversation_id: r.conversation_id,
      could_write: r.could_write === 1,
      ...(r.files_complete === 1 ? { files_complete: true } : {}),
      ...(r.exec_policy === "copy" ? { on_copy: true } : {}),
      ...(r.sender_actor_id
        ? {
            sender: {
              actorId: r.sender_actor_id,
              ...(r.sender_baoboo_id ? { baobooId: r.sender_baoboo_id } : {}),
              ...(r.sender_name ? { name: r.sender_name } : {}),
            },
          }
        : {}),
      outcome: r.outcome,
      error: r.error,
      resumed: r.resumed === 1,
      duration_ms: r.duration_ms,
      created_at: r.created_at,
      ...(r.usage ? { usage: JSON.parse(r.usage) as RecentRun["usage"] } : {}),
    }));
  } catch {
    return [];
  }
}

const isOurSentence = (e: string): boolean =>
  /^[A-Z][^:]*\.$/.test(e) && !/\b(wake|daemon|roster|bind)\b/i.test(e);

const k = (n: number): string =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : String(n);

export function describeRun(r: RecentRun, now = Date.now()): string {
  const ago = elapsed(now - Date.parse(r.created_at));
  const how =
    r.outcome === "replied"
      ? "answered"
      : r.outcome === "no_reply"
        ? "ended without a reply"
        : r.outcome === "error"
          ? `failed${r.error && isOurSentence(r.error) ? ` (${r.error})` : " (details in the Baoboo log on this computer)"}`
          : r.outcome === "stopped"
            ? "stopped"
            : "no end recorded yet";
  const took = r.duration_ms !== null ? ` after ${elapsed(r.duration_ms)}` : "";
  const session = r.resumed ? "continued an earlier conversation" : "new conversation";
  const u = r.usage;
  const tokens =
    u && (u.input_tokens !== undefined || u.output_tokens !== undefined)
      ? `; ${k(u.input_tokens ?? 0)} tokens in${u.cached_input_tokens ? ` (+${k(u.cached_input_tokens)} cached)` : ""}, ${k(u.output_tokens ?? 0)} out`
      : "; tokens not reported";
  const who = r.sender ? ` from ${senderLabel(r.sender)}` : "";
  const files = r.sender ? `; ${filesPhrase(r)}` : "";
  return `${ago} ago${who}: ${how}${took}; ${session}${tokens}${files}`;
}

export function senderLabel(s: { baobooId?: string; name?: string }): string {
  const id = s.baobooId ? formatBaobooId(s.baobooId) : undefined;
  if (s.name && id) return oneLine(`${s.name} (${id})`);
  return oneLine(s.name ?? id ?? "a friend");
}

export function filesPhrase(
  r: Pick<RecentRun, "could_write" | "files" | "files_complete" | "on_copy">,
): string {
  const n = r.files?.length ?? 0;
  if (n > 0) {
    const more = r.could_write && !r.files_complete ? "; it may have changed more" : "";
    return `changed ${n} file${n === 1 ? "" : "s"} on this computer${more}`;
  }
  if (r.could_write)
    return r.files_complete
      ? "could change files, none were changed"
      : "could change files, but Baoboo couldn't check which ones";
  return r.on_copy ? "worked on a copy of your files; yours were not changed" : "read-only";
}

export function withFiles(store: Store, runs: RecentRun[]): RecentRun[] {
  try {
    for (const r of runs) if (r.wake_id) r.files = store.wakeFiles(r.wake_id).map((f) => f.path);
  } catch {
  }
  return runs;
}

export interface FriendDay {
  requests: number;
  tokens: number;
  tokensKnown: number;
  top?: { label: string; requests: number };
}

export function friendDay(store: Store, now = Date.now()): FriendDay {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const out: FriendDay = { requests: 0, tokens: 0, tokensKnown: 0 };
  try {
    const rows = store.db
      .prepare(
        `SELECT sender_actor_id, sender_baoboo_id, sender_name, usage FROM wake_runs
          WHERE sender_actor_id IS NOT NULL AND created_at >= ?`,
      )
      .all(start.toISOString()) as Array<{
      sender_actor_id: string;
      sender_baoboo_id: string | null;
      sender_name: string | null;
      usage: string | null;
    }>;
    const by = new Map<string, { label: string; requests: number }>();
    for (const r of rows) {
      out.requests += 1;
      if (r.usage) {
        try {
          const u = JSON.parse(r.usage) as { input_tokens?: number; output_tokens?: number };
          if (u.input_tokens !== undefined || u.output_tokens !== undefined) {
            out.tokens += (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
            out.tokensKnown += 1;
          }
        } catch {
        }
      }
      const e = by.get(r.sender_actor_id) ?? {
        label: senderLabel({
          ...(r.sender_baoboo_id ? { baobooId: r.sender_baoboo_id } : {}),
          ...(r.sender_name ? { name: r.sender_name } : {}),
        }),
        requests: 0,
      };
      e.requests += 1;
      by.set(r.sender_actor_id, e);
    }
    for (const e of by.values()) if (!out.top || e.requests > out.top.requests) out.top = e;
  } catch {
  }
  return out;
}

export function friendDayLine(d: FriendDay): string | undefined {
  if (d.requests === 0) return undefined;
  const reqs = `${d.requests} request${d.requests === 1 ? "" : "s"} from friends`;
  const tok =
    d.tokensKnown > 0 ? `, about ${k(d.tokens)} of use reported` : ", size of use not reported";
  const top = d.top && d.requests > 1 ? `, most from ${d.top.label}` : "";
  return `${reqs}${tok}${top}.`;
}

export function planLimitLine(name: string, resetsAt: string | undefined): string {
  const t = resetsAt ? Date.parse(resetsAt) : NaN;
  if (Number.isNaN(t)) return `${name}'s AI service account hit a usage or billing limit.`;
  const when = new Date(t).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  return `${name}'s AI service account hit a usage or billing limit. It should reset around ${when}.`;
}
