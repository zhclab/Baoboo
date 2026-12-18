// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { releaseOrKeep, type PostStore } from "../session-bind/pending-posts.js";
import { ApiError } from "../api/errors.js";
import {
  MessageSchema,
  UNAVAILABLE_MESSAGE_TYPE,
  type Message,
  type WakePolicy,
  type WakeSchedule,
} from "@baoboo/protocol";
import type { AgentConfig } from "../core/config.js";
import { nullLogger, type Logger } from "../core/logger.js";
import type { WakeP1 } from "../core/p1-wake.js";
import { errorMessage } from "../core/util.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import { buildWakePrompt } from "./prompt.js";
import { namedRun } from "../api/run-read.js";
import { earlierNoticeSentence } from "../mcp/delivery-text.js";
import type { ExecPolicy } from "./sandbox.js";

export async function loadMessage(
  rt: AgentRuntime,
  id: string | undefined,
  log: Logger = nullLogger,
  runWakeId?: string,
): Promise<Message | undefined> {
  if (!id) return undefined;
  const local = rt.store.getMessage(id);
  if (local) return local.type === UNAVAILABLE_MESSAGE_TYPE ? undefined : local;
  try {
    const res = await rt.api.request("GET", `/v1/messages/${id}`, namedRun(runWakeId));
    const m = MessageSchema.safeParse((res.data as { message?: unknown }).message);
    if (m.success) {
      rt.store.upsertMessage(m.data);
      return m.data.type === UNAVAILABLE_MESSAGE_TYPE ? undefined : m.data;
    }
  } catch (e) {
    log.warn("could not load a message", { error: errorMessage(e) });
  }
  return undefined;
}

export async function loadMessageChecked(
  rt: AgentRuntime,
  id: string | undefined,
  log: Logger = nullLogger,
  runWakeId?: string,
): Promise<{ kind: "found"; m: Message } | { kind: "gone" } | { kind: "unavailable" }> {
  if (!id) return { kind: "gone" };
  const found = (m: Message) =>
    m.revoked_at
      ? ({ kind: "gone" } as const)
      : m.type === UNAVAILABLE_MESSAGE_TYPE
        ? ({ kind: "unavailable" } as const)
        : ({ kind: "found", m } as const);
  const local = rt.store.getMessage(id);
  if (local) return found(local);
  try {
    const res = await rt.api.request("GET", `/v1/messages/${id}`, {
      maxRetries: 1,
      ...namedRun(runWakeId),
    });
    const m = MessageSchema.safeParse((res.data as { message?: unknown }).message);
    if (m.success) {
      rt.store.upsertMessage(m.data);
      return found(m.data);
    }
    log.warn("a message answer could not be read; nothing is decided", { message_id: id });
    return { kind: "unavailable" };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { kind: "gone" };
    log.warn("could not load a message; nothing is decided", { error: errorMessage(e) });
    return { kind: "unavailable" };
  }
}

export async function handBack(
  rt: Pick<AgentRuntime, "api"> & Partial<Pick<AgentRuntime, "store">>,
  wakeId: string,
  reason: string,
): Promise<void> {
  await releaseOrKeep(rt.api, (rt as { store?: PostStore }).store, wakeId, reason);
}

const EDITED_AGAIN_MAX = 5;

export async function buildWakeContext(
  rt: AgentRuntime,
  agent: Pick<AgentConfig, "persona">,
  hint: {
    from_seq: number;
    to_seq: number;
    reply_to_message_ids: string[];
    floor_seq?: number;
    earlier_notices?: ReadonlyArray<{
      sentence_key: string;
      target_name: string;
      message_id: string;
    }>;
  },
  wake: WakeP1,
  policy: WakePolicy,
  trigger: Message | undefined,
  x: {
    workdir: string;
    resumedSession: string | undefined;
    confined: boolean;
    tempDir?: string;
    execPolicy: ExecPolicy;
    degraded?: string;
    style?: string | null;
    schedule?: WakeSchedule;
    chatOnly?: boolean;
    forOthers?: boolean;
  },
  log: Logger = nullLogger,
): Promise<{
  prompt: string;
  to: number;
  priorExtra: number[];
  editedShown: Array<{ id: string; edited_at: string }>;
}> {
  const { store, api } = rt;
  const prior = x.resumedSession
    ? store.getSeen(wake.conversation_id, x.resumedSession)
    : { hwm: 0, extra: [] as number[] };
  const seen = prior.hwm;
  const from = Math.max(1, seen > 0 ? Math.max(hint.from_seq, seen + 1) : hint.from_seq);
  const to = Math.max(hint.to_seq, trigger?.seq ?? 0);
  const isTrigger = (m: Message): boolean => m.id === trigger?.id;
  let messages =
    from > to
      ? []
      : store
          .getMessages(wake.conversation_id, { afterSeq: from - 1, limit: 100 })
          .filter((m) => m.seq <= to);
  const expected = Math.min(100, to - from + 1);
  if (
    expected > 0 &&
    (messages.length < expected || (trigger && !messages.some((m) => isTrigger(m))))
  ) {
    try {
      const res = await api.request("GET", `/v1/conversations/${wake.conversation_id}/messages`, {
        query: { after_seq: from - 1, limit: Math.min(100, Math.max(1, to - from + 1)) },
        ...namedRun(wake.id),
      });
      const list = (res.data as { messages?: unknown[] }).messages ?? [];
      for (const raw of list) {
        const m = MessageSchema.safeParse(raw);
        if (m.success) store.upsertMessage(m.data);
      }
      messages = store
        .getMessages(wake.conversation_id, { afterSeq: from - 1, limit: 100 })
        .filter((m) => m.seq <= to);
    } catch (e) {
      log.warn("could not fill the context from the server", { error: errorMessage(e) });
    }
  }
  messages = messages.filter(
    (m) => m.type !== UNAVAILABLE_MESSAGE_TYPE && (isTrigger(m) || !prior.extra.includes(m.seq)),
  );
  if (trigger && !messages.some((m) => isTrigger(m))) messages = [...messages, trigger];
  const quoted: Message[] = [];
  for (const id of hint.reply_to_message_ids) {
    if (messages.some((m) => m.id === id)) continue;
    const q = await loadMessage(rt, id, log, wake.id);
    if (q) quoted.push(q);
  }
  const editedAgain: Message[] = [];
  if (x.resumedSession && (prior.hwm > 0 || prior.extra.length > 0)) {
    for (const f of store.editedUnseen(wake.conversation_id, x.resumedSession)) {
      if (editedAgain.length >= EDITED_AGAIN_MAX) break;
      if (!(f.seq <= prior.hwm || prior.extra.includes(f.seq))) continue;
      if (messages.some((m) => m.id === f.id) || quoted.some((m) => m.id === f.id)) continue;
      const m = store.getMessage(f.id);
      if (!m || m.revoked_at || !m.edited_at) continue;
      if (
        store.getConversation(wake.conversation_id)?.type !== "dm" &&
        (hint.floor_seq === undefined || m.seq < hint.floor_seq)
      )
        continue;
      editedAgain.push(m);
    }
    editedAgain.sort((a, b) => a.seq - b.seq);
  }
  const notes = x.degraded ? [`Note: ${x.degraded}.`] : [];
  for (const n of (hint.earlier_notices ?? []).slice(0, 20)) notes.push(earlierNoticeSentence(n));
  const prompt = buildWakePrompt({
    selfHandle: rt.handle,
    selfActorId: rt.actorId,
    persona: agent.persona,
    wake,
    policy: {
      exec_policy: x.execPolicy,
      sender_relation: policy.sender_relation,
      confined: x.confined,
    },
    conversation: store.getConversation(wake.conversation_id),
    messages,
    quoted,
    ...(editedAgain.length > 0 ? { editedAgain } : {}),
    ...(prior.hwm > 0 || prior.extra.length > 0
      ? { seen: { through: prior.hwm, extra: prior.extra } }
      : {}),
    windowFrom: Math.max(1, hint.from_seq),
    workdir: x.workdir,
    forOthers: x.forOthers === true,
    ...(x.tempDir ? { tempDir: x.tempDir } : {}),
    notes,
    style: x.style,
    schedule: x.schedule,
    chatOnly: x.chatOnly,
  });
  return {
    prompt,
    to,
    priorExtra: prior.extra,
    editedShown: editedAgain.map((m) => ({ id: m.id, edited_at: m.edited_at! })),
  };
}
