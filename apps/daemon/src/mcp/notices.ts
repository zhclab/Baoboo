// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ActorRefSchema,
  DELIVERY_LIMITS,
  DeliveryAckResponseSchema,
  DeliveryNoticeListResponseSchema,
  type ActorRef,
  type DeliveryNotice,
} from "@baoboo/protocol";
import { errorMessage } from "../core/util.js";
import { RESEND_STATES, aiLabel, noticeSentence } from "./delivery-text.js";
import type { AgentRuntime } from "./runtime.js";
import { noticeScope } from "./scope.js";

export const NOTICE_TIMEOUTS = {
  notice_http_ms: 3_000,
  notice_call_budget_ms: 4_000,
  send_ms: 60_000,
  resend_ms: 30_000,
  status_read_ms: 3_000,
};
export const NOTICE_HTTP_TIMEOUT_MS = NOTICE_TIMEOUTS.notice_http_ms;
export const NOTICE_CALL_BUDGET_MS = NOTICE_TIMEOUTS.notice_call_budget_ms;

export interface ShownNotice {
  id: string;
  message_id: string;
  chat_id: string;
  to: string;
  state: string;
  sentence: string;
  can_resend: boolean;
}

export type PullResult =
  { kind: "none" } | { kind: "notices"; scope: string; items: ShownNotice[] } | { kind: "failed" };

interface Box {
  lastPullAt: number;
  cursor?: string;
  shown: Set<string>;
  unacked?: string;
  inflight?: Promise<PullResult>;
}

const boxes = new WeakMap<AgentRuntime, Map<string, Box>>();
function boxOf(rt: AgentRuntime, scope: string): Box {
  let m = boxes.get(rt);
  if (!m) boxes.set(rt, (m = new Map()));
  let b = m.get(scope);
  if (!b) m.set(scope, (b = { lastPullAt: Number.NEGATIVE_INFINITY, shown: new Set() }));
  return b;
}

const bounded = (ms: number): AbortSignal => AbortSignal.timeout(ms);

async function membersOf(rt: AgentRuntime, chat: string): Promise<ActorRef[]> {
  try {
    const res = await rt.api.request("GET", `/v1/conversations/${encodeURIComponent(chat)}`, {
      maxRetries: 0,
      signal: bounded(NOTICE_TIMEOUTS.notice_http_ms),
    });
    return ((res.data as { members?: Array<{ actor: unknown }> }).members ?? [])
      .map((x) => ActorRefSchema.safeParse(x?.actor))
      .flatMap((p) => (p.success ? [p.data] : []));
  } catch {
    return [];
  }
}

async function render(rt: AgentRuntime, list: DeliveryNotice[]): Promise<ShownNotice[]> {
  const chats = [...new Set(list.map((n) => n.conversation_id))];
  const members = new Map(
    await Promise.all(chats.map(async (c) => [c, await membersOf(rt, c)] as const)),
  );
  return list.map((n) => {
    const who = members.get(n.conversation_id)?.find((a) => a.id === n.target_actor_id);
    return {
      id: n.id,
      message_id: n.message_id,
      chat_id: n.conversation_id,
      to: n.target_actor_id,
      state: n.state,
      sentence: noticeSentence(n, aiLabel(who ?? {})),
      can_resend: (RESEND_STATES as readonly string[]).includes(n.state) && n.resendable !== false,
    };
  });
}

export async function pullNotices(
  rt: AgentRuntime,
  o: { force?: boolean; now?: number } = {},
): Promise<PullResult> {
  const scope = noticeScope(rt, { create: false });
  if (!scope) return { kind: "none" };
  const b = boxOf(rt, scope.token);
  const now = o.now ?? Date.now();
  if (b.inflight) return { kind: "none" };
  if (!o.force && now - b.lastPullAt < DELIVERY_LIMITS.notice_pull_min_interval_ms) {
    if (b.unacked) void ackNotices(rt, scope.token);
    return { kind: "none" };
  }
  b.lastPullAt = now;
  const run = (async (): Promise<PullResult> => {
    if (b.unacked) await ackNotices(rt, scope.token);
    let list: DeliveryNotice[];
    try {
      const res = await rt.api.request("GET", "/v1/delivery-notices", {
        query: { scope: scope.token, ...(b.cursor ? { after: b.cursor } : {}) },
        maxRetries: 0,
        signal: bounded(NOTICE_TIMEOUTS.notice_http_ms),
      });
      const parsed = DeliveryNoticeListResponseSchema.safeParse(res.data);
      if (!parsed.success) return { kind: "failed" };
      list = parsed.data.notices;
    } catch (e) {
      if ((e as { status?: number }).status === 404) return { kind: "none" };
      rt.log.warn("delivery notices: pull failed", { error: errorMessage(e) });
      return { kind: "failed" };
    }
    const fresh = list.filter((n) => !b.shown.has(n.id));
    if (fresh.length === 0) return { kind: "none" };
    return { kind: "notices", scope: scope.token, items: await render(rt, fresh) };
  })();
  b.inflight = run;
  try {
    return await run;
  } finally {
    b.inflight = undefined;
  }
}

export function markShown(rt: AgentRuntime, scope: string, items: readonly ShownNotice[]): void {
  if (items.length === 0) return;
  const b = boxOf(rt, scope);
  for (const i of items) b.shown.add(i.id);
  const top = items.map((i) => i.id).reduce((a, c) => (c > a ? c : a));
  if (!b.cursor || top > b.cursor) b.cursor = top;
  if (!b.unacked || top > b.unacked) b.unacked = top;
  void ackNotices(rt, scope);
}

export async function ackNotices(rt: AgentRuntime, scope: string): Promise<boolean> {
  const b = boxOf(rt, scope);
  const upTo = b.unacked;
  if (!upTo) return true;
  try {
    const res = await rt.api.request("POST", "/v1/delivery-notices/ack", {
      body: { v: 1, scope, up_to: upTo },
      maxRetries: 0,
      signal: bounded(NOTICE_TIMEOUTS.notice_http_ms),
    });
    if (!DeliveryAckResponseSchema.safeParse(res.data).success) return false;
    if (b.unacked === upTo) b.unacked = undefined;
    return true;
  } catch (e) {
    rt.log.warn("delivery notices: ack failed", { error: errorMessage(e) });
    return false;
  }
}

export function noticeText(items: readonly ShownNotice[]): string | undefined {
  if (items.length === 0) return undefined;
  return items.map((i) => i.sentence).join(" ");
}

export async function pullForCall(rt: AgentRuntime): Promise<PullResult> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<PullResult>((ok) => {
    timer = setTimeout(() => ok({ kind: "none" }), NOTICE_TIMEOUTS.notice_call_budget_ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([pullNotices(rt), late]);
  } finally {
    clearTimeout(timer);
  }
}
