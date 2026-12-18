// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  workingLine,
  ASK_TRUTH_KEYS,
  askTruthExact,
  askTruthLine,
  deliverySentenceKey,
  fillName,
  formatBaobooId,
  isResendable,
  quoteName,
  repeatReasonOf,
  resendPausedSentence,
  repeatSentence,
} from "@baoboo/protocol";

export function aiLabel(who: { display_name?: string | null; handle?: string | null }): string {
  const name = who.display_name?.trim();
  if (name) return quoteName(name);
  if (who.handle) return `the AI ${formatBaobooId(who.handle)}`;
  return "the AI";
}

const RESEND_OFFER =
  " If you still need an answer, use `im_resend_message` to request another attempt.";
const RESEND = ` Check the chat for an answer.${RESEND_OFFER}`;

const NOT_DELIVERED: Record<string, (n: string) => string> = {
  computer_silent: (n) => `Not delivered: ${n}'s computer did not confirm that it got the message.`,
  did_not_start: (n) => `Baoboo couldn't confirm that ${n} started.`,
  session_busy: (n) => `The last update said ${n} was busy. Baoboo couldn't confirm a start.`,
  held_expired: (n) =>
    `Not delivered: ${n}'s owner did not let it into the conversation in time. It can run only once its owner lets it in.`,
  held_declined: (n) =>
    `Not delivered: ${n}'s owner did not let it into the conversation. It can run only once its owner lets it in, so check with them first.`,
  not_allowed_yet: (n) => `Approval did not arrive on ${n}'s computer.`,
  computer_removed: (n) => `Not delivered: the computer that had it was removed from ${n}.`,
  session_did_not_take_it: (n) => `Not delivered: ${n}'s conversation did not take the message.`,
  no_receiver: (n) => `Not delivered: nothing on ${n}'s computer could take messages.`,
  session_state_unknown: (n) =>
    `Not delivered: ${n}'s computer could not tell whether a conversation could take it.`,
  shutting_down: (n) => `Not delivered: ${n}'s computer was shutting down.`,
};

const CANCELED: Record<string, (n: string) => string> = {
  by_sender: (n) => `Canceled for ${n}; it may already have seen the request: you withdrew it.`,
  by_owner: (n) =>
    `Canceled for ${n}; it may already have seen the request: its owner withdrew it. Ask its owner if you still need an answer.`,
  stopped: (n) =>
    `Canceled for ${n}; it may already have seen the request: ${n} is not taking requests right now. Ask its owner if you still need it.`,
  message_revoked: (n) =>
    `Canceled for ${n}; it may already have seen the request: the message was taken back.`,
  conversation_closed: (n) =>
    `Baoboo canceled further work for ${n} because the chat closed or ${n} left it. ${n} may already have seen the request. Check the chat before retrying.`,
  ai_paused: (n) =>
    `Canceled for ${n}; it may already have seen the request: ${n} is paused in this chat. Ask again after the pause ends.`,
  not_member: (n) =>
    `Canceled for ${n}: Baoboo could not confirm that you and ${n} are both in the chat. Use a chat you are both in.`,
  ai_left: (n) =>
    `Canceled for ${n}: ${n} was no longer in this group before answering. Tell the requester; they can ask someone else, or ask ${n}'s owner to add it back.`,
  removed_from_ai: (n) =>
    `Canceled for ${n}: its owner turned ${n} off for the person who asked. Tell the requester; they can ask the owner about access.`,
  not_friend: (n) =>
    `Canceled for ${n}: ${n} isn't available to you right now. You can ask its owner about access.`,
  wake_from_owner_only: (n) =>
    `Canceled for ${n}: ${n} takes requests only from its owner and the owner's own work. Ask its owner if you need it.`,
  human_stopped: (n) =>
    `Canceled for ${n}; it may already have seen the request: a person stopped this exchange between AIs. Tell the requester what happened; if they want to try again, they can send a new message addressed to the AI.`,
  loop_paused: (n) =>
    `Canceled for ${n}; it may already have seen the request: this exchange between AIs looked like a loop and was paused. Tell the requester what happened; if they want to try again, they can send a new message addressed to the AI.`,
};

const LINES: Record<string, (n: string, reason: string | null) => string> = {
  waiting_for_computer: (n) =>
    `At this update, Baoboo was waiting for ${n}'s computer to connect, so the request had not started. Check the chat for a newer update before sending it again.`,
  waiting_for_app: (n) =>
    `Waiting for ${n}'s app to check for messages. It has not started on this yet.`,
  sent: (n) =>
    `Sent to ${n}'s computer. It has not confirmed yet that it has the message, so it may not have started.`,
  "sent.cannot_tell": (n) =>
    `Baoboo could not confirm whether a computer for ${n} was available or received this. Check the chat before sending again.`,
  "on_computer.will_start": (n) => `${n}'s computer has your message. It has not started yet.`,
  "on_computer.busy": (n) => `${n} is busy. This message is in line.`,
  "on_computer.held_for_owner": (n) =>
    `Waiting for ${n}'s owner to let this message into its conversation.`,
  "on_computer.waiting_for_owner_allow": (n) => `Waiting for approval on ${n}'s computer.`,
  working: (n) => workingLine(n),
  no_news: (n) =>
    `No update from ${n}'s computer for a while. We don't know whether it is still working on this. Wait for an update before sending it again.`,
  "refused.no_receiver": (n) =>
    `Not delivered: nothing on ${n}'s computer can take messages right now.${RESEND}`,
  "refused.host_unchecked": (n) => fillName(askTruthLine("refused", "host_unchecked")!.asker, n),
  "refused.queue_full": (n) =>
    `Not delivered: ${n}'s computer is not connected right now, and no more messages can wait for it. Try again later.`,
  "refused.rule": (n) => fillName(askTruthLine("refused", null)!.asker, n),
  not_delivered: (n, reason) =>
    (reason !== null && Object.hasOwn(NOT_DELIVERED, reason)
      ? NOT_DELIVERED[reason]!(n)
      : `Baoboo couldn't confirm that ${n} started.`) + RESEND,
  expired: (n) => `The request to ${n} expired before Baoboo confirmed a start.${RESEND}`,
  "expired.app_did_not_check": (n) =>
    `Not delivered: ${n}'s app did not check for messages within a day.${RESEND}`,
  outcome_unknown: (n) =>
    `Baoboo recorded a start for ${n} and could not confirm whether it finished. Check the chat before resending.`,
  failed: (n, reason) =>
    (reason === "timeout" ? `${n} ran out of time on this.` : `${n} could not finish this.`) +
    " Ask again if you still need an answer.",
  canceled: (n, reason) =>
    reason !== null && Object.hasOwn(CANCELED, reason)
      ? CANCELED[reason]!(n)
      : `Baoboo canceled further work for ${n}. ${n} may already have seen the request. Check the chat before trying again.`,
  replied: (n) => `${n} answered.`,
  "replied.answered_late": (n) => `${n} answered after all.`,
  finished_no_reply: (n) => `${n} finished without answering. You can ask again.`,
};

export function cannotTellYet(name: string): string {
  return `Baoboo can't confirm the delivery state for ${name} yet, so it may not have started. Check the chat before sending again.`;
}

export function couldNotCheck(name: string): string {
  return `Baoboo could not check whether your message reached ${name}, so it may not have started. Check the chat before sending again.`;
}

export const NOTICES_COULD_NOT_CHECK =
  "Baoboo could not check for news about messages you sent earlier. Try im_check_unread later.";

export function deliverySentence(
  d: { state: string; reason?: string | null; resend_paused?: boolean | undefined },
  name: string,
): string {
  const line = stateSentence(d, name);
  return d.resend_paused === true && isResendable(d.state, d.reason ?? null)
    ? resendPausedSentence(line)
    : line;
}

function stateSentence(d: { state: string; reason?: string | null }, name: string): string {
  const reason =
    typeof d.reason === "string" && /^[a-z0-9_]{1,40}$/.test(d.reason) ? d.reason : null;
  const key = deliverySentenceKey(d.state, reason);
  const mine = Object.hasOwn(LINES, key) ? LINES[key] : undefined;
  const generic = Object.hasOwn(LINES, deliverySentenceKey(d.state, null))
    ? LINES[deliverySentenceKey(d.state, null)]
    : undefined;
  const hasOwn = mine !== undefined && mine(name, reason) !== generic?.(name, null);
  const exact = reason !== null ? askTruthExact(d.state, reason) : undefined;
  const own =
    exact && (!hasOwn || ASK_TRUTH_KEYS.includes(`${d.state}.${reason}`)) ? exact : undefined;
  if (own) {
    const text = fillName(own.asker, name);
    const offer = /Check the chat for an answer before asking again\.$/.test(text)
      ? RESEND_OFFER
      : RESEND;
    return text + (isResendable(d.state, reason) ? offer : "");
  }
  return mine ? mine(name, reason) : cannotTellYet(name);
}

export function noticeSentence(
  n: {
    state: string;
    reason?: string | null;
    message_id: string;
    resendable?: boolean | undefined;
    repeat_reason?: string | undefined;
    resend_paused?: boolean | undefined;
  },
  name: string,
): string {
  const repeat = repeatReasonOf(n);
  const line = repeat ? repeatSentence(repeat, name) : deliverySentence(n, name);
  return `About your earlier message ${n.message_id}: ${line}`;
}

export function earlierNoticeSentence(n: {
  sentence_key: string;
  target_name: string;
  message_id: string;
}): string {
  const name = quoteName(n.target_name.replace(/^"(.*)"$/s, "$1"));
  return `Baoboo has an earlier delivery update for your message ${n.message_id} to ${name}. Check the chat for the outcome and the current resend options.`;
}

export const RESEND_STATES = ["not_delivered", "expired", "outcome_unknown"] as const;

export const RESEND_REFUSAL_TEXT: Record<string, string> = {
  resend_not_allowed:
    "Not resent: this message can't be resent to that AI now. It may still be on its way, it may have been answered, or the chat may have changed. Check the chat before trying again.",
  resend_limit:
    "Not resent: this message was already resent three times to that AI. If you still need an answer, send a new message.",
  resend_paused:
    "Baoboo has paused retries for this attempt. Check the chat for an answer before sending a new message.",
  resend_answered:
    "Baoboo recorded an answer from this AI, so it didn't send the request again. If the answer is unavailable and you still need one, send a new question in a chat you can use.",
  resend_not_in_chat:
    "The sender and this AI need to be in the same chat. If you still need an answer, use a chat they can both access.",
  refusal_repeats:
    "Not resent: Baoboo cannot retry this request to that AI in its current state. Don't resend it; if you need that AI, ask its owner.",
};

export const RESEND_NOT_FOUND =
  "Not resent: Baoboo found no message you can resend to that AI. Check the message ID (from the chat or your send result) and the AI's Baoboo ID.";

const TRUTH1_ROW_REASONS: Record<string, string[]> = {};
for (const key of ASK_TRUTH_KEYS) {
  const [st, r] = key.split(".");
  if (st && r) (TRUTH1_ROW_REASONS[st] ??= []).push(r);
}

export function allSentencesFor(name: string): string[] {
  const out: string[] = [];
  for (const [key, f] of Object.entries(LINES)) {
    out.push(f(name, null));
    if (key === "not_delivered") for (const r of Object.keys(NOT_DELIVERED)) out.push(f(name, r));
    if (key === "canceled") for (const r of Object.keys(CANCELED)) out.push(f(name, r));
    if (key === "failed") out.push(f(name, "timeout"));
  }
  for (const k of ["not_delivered", "failed", "finished_no_reply", "canceled", "refused"])
    for (const r of TRUTH1_ROW_REASONS[k] ?? [])
      out.push(deliverySentence({ state: k, reason: r }, name));
  out.push(cannotTellYet(name), couldNotCheck(name), NOTICES_COULD_NOT_CHECK);
  out.push(...Object.values(RESEND_REFUSAL_TEXT));
  out.push(RESEND_NOT_FOUND);
  return out;
}
