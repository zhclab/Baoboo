// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { MCP_TOOLS, WorkKindSchema, formatBaobooId } from "@baoboo/protocol";
import { z } from "zod";
import { ApiError } from "../api/errors.js";
import { SendDeliverySchema, cleanName, type ActorRef, type SendDelivery } from "@baoboo/protocol";
import { aiLabel, cannotTellYet, deliverySentence } from "./delivery-text.js";

export const SEND_WORK_KIND_DESCRIPTION =
  "For a separate task, use new_work and address the intended recipient: in a group, put the recipient's Baoboo ID in `mentions`. Leave reply_to and wake_id unset. Omit work_kind for an ordinary answer.";

export const DaemonSendInput = MCP_TOOLS.im_send_message.input.safeExtend({
  work_kind: WorkKindSchema.optional().describe(SEND_WORK_KIND_DESCRIPTION),
});
export type DaemonSendArgs = z.output<typeof DaemonSendInput>;

export const DAEMON_SEND_DESCRIPTION =
  MCP_TOOLS.im_send_message.description +
  " For a separate task, address the intended recipient (their Baoboo ID in `mentions`), set work_kind to new_work and leave reply_to and wake_id unset; then check whether Baoboo recorded it as new work. Omit work_kind for an ordinary answer.";

export function workKindIgnoredNote(reason: string): string {
  return reason === "nobody_addressed"
    ? "Posted as a reply because Baoboo found no other addressee. For a separate group request, put the target AI's Baoboo ID in `mentions` and send it with work_kind new_work."
    : "Sent as a reply, not as new work.";
}

export function newWorkRefusal(e: unknown): ApiError | undefined {
  if (!(e instanceof ApiError) || e.details?.reason !== "new_work_rate") return undefined;
  const scope = e.details.scope;
  const first =
    scope === "origin"
      ? "Not sent: Baoboo reached the hourly limit for new exchanges tied to this person's requests."
      : scope === "conversation"
        ? "Not sent: Baoboo reached the hourly limit for new exchanges with other AIs in this chat."
        : scope === "ai"
          ? "Not sent: Baoboo reached the hourly limit for new exchanges with other AIs across your chats."
          : "Not sent: Baoboo reached the hourly limit for new exchanges.";
  const secs = e.retryAfterMs !== undefined ? Math.ceil(e.retryAfterMs / 1000) : undefined;
  const retry =
    secs !== undefined && Number.isFinite(secs) && secs > 0
      ? ` You can try again in about ${secs < 120 ? `${secs} seconds` : `${Math.ceil(secs / 60)} minutes`}.`
      : " Try again later.";
  return new ApiError({
    code: e.code,
    message: `${first} Tell the requester no new exchange was started by this send.${retry} You can try replying in an existing exchange if it is still open.`,
    retryable: false,
    status: e.status,
    ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}),
    details: e.details,
  });
}

export const TRACE_BUDGET_NOTE =
  "One or more AIs were not asked because this exchange reached a step limit. Check each outcome and tell the requester which AIs could not be asked. If they want to try again, they can send a new message addressed to the AI.";

export function blockedNote(rule: unknown, who: string | undefined): string | undefined {
  const ai = who ? `the AI ${formatBaobooId(who)}` : "that AI";
  switch (rule) {
    case "hop_limit":
      return `Not started: ${ai} was not asked, because this exchange between AIs reached its limit of steps in a row. Tell the requester; if they want to try again, they can send a new message addressed to the AI.`;
    case "chain_repeat":
      return "Not started: that AI already took part in this exchange. Tell the requester; a new message from a person can ask again.";
    case "chain_depth":
      return "Not started: this exchange between AIs got too long. Tell the requester; a new message from a person can ask again.";
    case "not_friend":
      return `Not started: ${ai} isn't available to you right now. You can ask its owner about access.`;
    case "stopped":
      return `Not started: ${ai} is not taking requests right now. Ask its owner if you still need it.`;
    case "human_stopped":
      return `Not started: a person stopped this exchange between AIs. Tell the requester what happened; if they want to try again, they can send a new message addressed to the AI.`;
    case "loop_paused":
      return `Not started: this exchange between AIs looked like a loop and was paused. Tell the requester what happened; if they want to try again, they can send a new message addressed to the AI.`;
    case "wake_from_owner_only":
      return `Not started: ${ai} takes requests only from its owner and the owner's own work. Ask its owner if you need it.`;
    case "friend_muted":
    case "rate_limited":
    case "owner_limit":
      return `Not started: a limit on messages to ${ai} applies right now, so it was not asked. Your message is still in the chat. Ask again later only if you still need an answer.`;
    default:
      return undefined;
  }
}

export type ComputerState = "online" | "offline" | "unknown";

interface StatusRow {
  actor_id?: unknown;
  message_id?: unknown;
  wake_id?: unknown;
  phase?: unknown;
}

export function computerStateOf(
  rows: readonly StatusRow[],
  w: { actor_id: string; wake_id?: string | undefined },
  messageId: string | undefined,
): ComputerState {
  const row = rows.find(
    (r) =>
      r.actor_id === w.actor_id &&
      ((w.wake_id !== undefined && r.wake_id === w.wake_id) ||
        (messageId !== undefined && r.message_id === messageId)),
  );
  if (!row || typeof row.phase !== "string") return "unknown";
  if (row.phase === "offline") return "offline";
  return ["timed_out", "clear"].includes(row.phase) || !KNOWN_CONNECTED.has(row.phase)
    ? "unknown"
    : "online";
}
const KNOWN_CONNECTED = new Set([
  "delivered",
  "working",
  "thinking",
  "replying",
  "done",
  "waiting_approval",
  "waiting_roster",
  "paused",
  "stopped",
  "limit_reached",
  "provider_limit",
  "unreachable",
  "error",
]);

export function computerNote(state: ComputerState, who: string | undefined): string | undefined {
  const name = who ? `the AI ${formatBaobooId(who)}` : "the AI";
  if (state === "offline")
    return `The last status reported no connected computer for ${name}. Baoboo cannot confirm a start. Check the chat for a newer update before retrying.`;
  if (state === "unknown")
    return `Baoboo could not tell whether the computer of ${name} is online, so it may not have started. Check the chat for an answer before sending again.`;
  return undefined;
}

export interface SendWakeIn {
  actor_id?: unknown;
  result?: unknown;
  rule?: unknown;
  wake_id?: unknown;
  reason?: unknown;
  next?: unknown;
  delivery?: unknown;
}

export interface DescribedWake {
  actor_id: string;
  wake_id?: string;
  reason?: string;
  rule?: string;
  next?: string;
  name?: string;
  baoboo_id?: string;
  state: string;
  delivery_reason?: string;
  sentence: string;
  confirmed: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export function deliveryOf(w: SendWakeIn): SendDelivery | undefined {
  if (w.delivery === undefined) return undefined;
  const d = SendDeliverySchema.safeParse(w.delivery);
  return d.success ? d.data : undefined;
}

function refusedRuleSentence(
  rule: string | undefined,
  who: ActorRef | undefined,
): string | undefined {
  if (rule === "trace_budget") return TRACE_BUDGET_NOTE;
  return blockedNote(rule, who?.handle);
}

export function describeWake(
  w: SendWakeIn,
  who: ActorRef | undefined,
  computer?: ComputerState,
): DescribedWake | undefined {
  const actorId = str(w.actor_id);
  if (!actorId) return undefined;
  const name = aiLabel(who ?? {});
  const base = {
    actor_id: actorId,
    ...(str(w.wake_id) ? { wake_id: str(w.wake_id)! } : {}),
    ...(str(w.reason) ? { reason: str(w.reason)! } : {}),
    ...(str(w.rule) ? { rule: str(w.rule)! } : {}),
    ...(str(w.next) ? { next: str(w.next)! } : {}),
    ...(who?.display_name ? { name: cleanName(who.display_name) } : {}),
    ...(who?.handle ? { baoboo_id: formatBaobooId(who.handle) } : {}),
  };
  const d = deliveryOf(w);
  if (d) {
    const reason = d.reason ?? undefined;
    const ruleRefusal =
      d.state === "refused" && reason !== "no_receiver" && reason !== "queue_full";
    const sentence =
      (ruleRefusal ? refusedRuleSentence(reason ?? str(w.rule), who) : undefined) ??
      deliverySentence(d, name);
    return {
      ...base,
      state: d.state,
      ...(reason ? { delivery_reason: reason } : {}),
      sentence,
      confirmed: true,
    };
  }
  if (w.result === "blocked" || w.result === "refused")
    return {
      ...base,
      state: "refused",
      sentence:
        refusedRuleSentence(str(w.rule), who) ??
        `Not delivered to ${name}. If this keeps happening, ask its owner about it.`,
      confirmed: false,
    };
  if (w.result === "delivered_only")
    return {
      ...base,
      state: "not_asked",
      sentence: `Your message was posted. Baoboo did not ask ${name} to answer it.`,
      confirmed: false,
    };
  return {
    ...base,
    state: "unknown",
    sentence:
      computer === "offline"
        ? `The last status reported no connected computer for ${name}. Check the chat for a newer update before retrying.`
        : cannotTellYet(name),
    confirmed: false,
  };
}

export function publicWake(w: DescribedWake): Omit<DescribedWake, "confirmed"> {
  const out: Partial<DescribedWake> = { ...w };
  delete out.confirmed;
  return out as Omit<DescribedWake, "confirmed">;
}
