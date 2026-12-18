// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AiStatusPhase } from "./index.js";
import {
  SENDER_BURST_HOUR_STATUS_TEXT,
  SENDER_BURST_WAIT_STATUS_TEXT,
  SENDER_BURST_STATUS_TEXT,
} from "../session/sender-burst.js";
import { AI_EXCHANGE_PAUSED } from "../delivery/ask-truth.js";
import { OWN_USE_ONLY_FRIEND_LINE } from "../own-use.js";

export const AI_STATUS_REASONS = {
  accepted: "accepted",
  background: "background",
  quiet_run: "quiet_run",
  held: "held",
  held_expired: "held_expired",
  held_declined: "held_declined",
  source_switched: "source_switched",
  registry_unavailable: "registry_unavailable",
  open_twice: "open_twice",
  session_state_unknown: "session_state_unknown",
  source_conflict: "source_conflict",
  host_did_not_start: "host_did_not_start",
  host_config: "host_config",
  empty_result: "empty_result",
  session_closed: "session_closed",
  resume_overlap: "resume_overlap",
  host_version_unchecked: "host_version_unchecked",
  finished_result_unknown: "finished_result_unknown",
  replied_background_work: "replied_background_work",
  turn_interrupted: "turn_interrupted",
  waiting_for_computer: "waiting_for_computer",
  session_identity_unknown: "session_identity_unknown",
  checking_sharing: "checking_sharing",
  cannot_check_sharing: "cannot_check_sharing",
  host_unchecked: "host_unchecked",
  root_budget: "root_budget",
  format_not_measured: "format_not_measured",
  no_checkpoint: "no_checkpoint",
  host_missing: "host_missing",
  key_login: "key_login",
  own_use_only: "own_use_only",
  relay_origin_unknown: "relay_origin_unknown",
  own_not_passed: "own_not_passed",
  own_id_unconfirmed: "own_id_unconfirmed",
  own_restricted: "own_restricted",
  host_session_open: "host_session_open",
  host_app_open: "host_app_open",
  host_next_update: "host_next_update",
  from_last_finished_turn: "from_last_finished_turn",
  read_only_copy: "read_only_copy",
  closed_no_finished_turn: "closed_no_finished_turn",
  level_not_available: "level_not_available",
  sender_burst: "sender_burst",
  sender_burst_hour: "sender_burst_hour",
  sender_burst_wait: "sender_burst_wait",
  owner_check_mode: "owner_check_mode",
} as const;
export type NewAiStatusReason = keyof typeof AI_STATUS_REASONS;
export const NEW_AI_STATUS_REASONS = Object.keys(AI_STATUS_REASONS) as NewAiStatusReason[];

export interface AiStatusReasonInfo {
  phases: readonly AiStatusPhase[];
  text: string;
}

export const HOST_SESSION_OPEN_TEXT = {
  waiting:
    "This conversation is open in Codex. Close it so Baoboo can try while the request is still waiting.",
  expired:
    "The request expired. Close the conversation in Codex, then ask again if you still need an answer.",
  error:
    "The request ended. Check the chat for a reply if you can find it. The owner can run baoboo doctor on the AI's computer.",
  errorOwner:
    "The request ended. Check the chat for a reply if you can find it. You can run baoboo doctor on the AI's computer.",
} as const;
export type HostSessionOpenEnd = "expired" | "error" | "held";

export function hostSessionOpenEnd(
  body: { outcome: string; delivery?: string | undefined },
  prevPhase: string | null,
): HostSessionOpenEnd {
  if (body.delivery === "held") return "held";
  if (
    body.outcome === "no_reply" &&
    prevPhase === "unreachable" &&
    (body.delivery === "unsupported" || body.delivery === "stale")
  )
    return "expired";
  return "error";
}

export function hostSessionOpenEndedText(end: HostSessionOpenEnd): string {
  return end === "held" ? HOST_SESSION_OPEN_TEXT.waiting : HOST_SESSION_OPEN_TEXT[end];
}

export function isHostSessionOpenEndedText(detail: string | null | undefined): detail is string {
  return detail === HOST_SESSION_OPEN_TEXT.expired || detail === HOST_SESSION_OPEN_TEXT.error;
}

export const AI_STATUS_REASON_INFO: Readonly<Record<NewAiStatusReason, AiStatusReasonInfo>> = {
  accepted: { phases: ["working"], text: "The message arrived and was accepted." },
  closed_no_finished_turn: {
    phases: ["queued", "error"],
    text: "The conversation was closed before it finished an answer, so there is nothing to answer from yet.",
  },
  from_last_finished_turn: {
    phases: ["working"],
    text: "Answering from the last finished reply in the shared conversation.",
  },
  read_only_copy: {
    phases: ["working"],
    text: "Answering from a read-only copy, so nothing in the conversation changes.",
  },
  background: { phases: ["working"], text: "Still working in the background." },
  quiet_run: {
    phases: ["working"],
    text: "The AI's app has been quiet for a few minutes. It may be stuck; Baoboo ends the run if it stays quiet.",
  },
  held: {
    phases: ["waiting_approval"],
    text: "Waiting for the owner's OK on their computer.",
  },
  held_expired: { phases: ["error"], text: "The message waited too long and was not delivered." },
  held_declined: { phases: ["error"], text: "The owner didn't allow this message." },
  source_switched: {
    phases: ["waiting_approval"],
    text: "Paused: this AI's conversation changed on the computer. Waiting for the owner to check it.",
  },
  registry_unavailable: {
    phases: ["unreachable"],
    text: "The computer cannot see its open conversations right now.",
  },
  open_twice: { phases: ["unreachable"], text: "This conversation is open in two places." },
  session_state_unknown: {
    phases: ["unreachable", "queued"],
    text: "Cannot tell what this conversation is doing right now.",
  },
  source_conflict: {
    phases: ["unreachable"],
    text: "Two conversations look like they belong to this AI. Its owner can check which one is shared.",
  },
  host_did_not_start: { phases: ["error"], text: "The app on the computer did not start." },
  host_config: {
    phases: ["error"],
    text: "The app on the computer is set up in a way that does not work.",
  },
  empty_result: { phases: ["error"], text: "The AI finished without a reply." },
  session_closed: { phases: ["unreachable", "error"], text: "The conversation was closed." },
  resume_overlap: {
    phases: ["queued"],
    text: "The conversation was just in use, so this message is waiting.",
  },
  host_version_unchecked: {
    phases: ["queued", "unreachable"],
    text: "This version of the AI's app hasn't been checked yet.",
  },
  finished_result_unknown: {
    phases: ["error"],
    text: "The AI stopped, and Baoboo can't tell whether it answered. The sender can ask again.",
  },
  replied_background_work: {
    phases: ["working"],
    text: "Replied; still finishing background work.",
  },
  turn_interrupted: { phases: ["error"], text: "The answer was interrupted." },
  waiting_for_computer: {
    phases: ["queued"],
    text: "Waiting for the computer to apply this.",
  },
  session_identity_unknown: {
    phases: ["queued", "unreachable"],
    text: "Baoboo can't yet tell which AI uses this conversation. Wait for it to check again.",
  },
  checking_sharing: {
    phases: ["queued"],
    text: "Checking that this conversation is still shared before delivering.",
  },
  cannot_check_sharing: {
    phases: ["unreachable"],
    text: "Can't check right now whether this conversation is still shared, so nothing was delivered.",
  },
  host_unchecked: {
    phases: ["queued", "error"],
    text: "This version of the AI's app hasn't been checked yet.",
  },
  sender_burst: {
    phases: ["limit_reached"],
    text: SENDER_BURST_STATUS_TEXT,
  },
  sender_burst_wait: {
    phases: ["queued"],
    text: SENDER_BURST_WAIT_STATUS_TEXT,
  },
  sender_burst_hour: {
    phases: ["limit_reached"],
    text: SENDER_BURST_HOUR_STATUS_TEXT,
  },
  owner_check_mode: {
    phases: ["queued", "waiting_approval"],
    text: "Waiting for the owner to check a setting on their computer. Nothing was passed on yet.",
  },
  root_budget: {
    phases: ["limit_reached"],
    text: AI_EXCHANGE_PAUSED,
  },
  format_not_measured: {
    phases: ["queued", "waiting_approval", "error"],
    text: "The AI's app writes this conversation in a form that hasn't been checked yet, so nothing was delivered.",
  },
  no_checkpoint: {
    phases: ["error"],
    text: "The conversation could not be copied for this request, so nothing was run.",
  },
  host_missing: {
    phases: ["unreachable"],
    text: "Baoboo can't find the AI's app on its computer.",
  },
  key_login: {
    phases: ["unreachable"],
    text: "The AI's app uses a sign-in setting friends' requests can't use. Its owner can sign in to the app on that computer.",
  },
  own_use_only: { phases: ["unreachable"], text: OWN_USE_ONLY_FRIEND_LINE },
  own_not_passed: {
    phases: ["unreachable"],
    text: "This message was not passed to the AI. Check Baoboo on the AI's computer, then send it again.",
  },
  own_restricted: {
    phases: ["unreachable"],
    text: "This message was held back by a setting on the AI's computer. Change the setting there, then send it again.",
  },
  own_id_unconfirmed: {
    phases: ["unreachable"],
    text: "Baoboo could not verify the sender's Baoboo ID here, so this message was not passed on.",
  },
  relay_origin_unknown: {
    phases: ["unreachable"],
    text: "Another AI sent this, and Baoboo couldn't tell whose request it carries, so it was not run.",
  },
  host_session_open: {
    phases: ["queued", "unreachable"],
    text: HOST_SESSION_OPEN_TEXT.waiting,
  },
  host_app_open: {
    phases: ["queued", "unreachable"],
    text: "The AI can't answer while the Codex app is open on its computer. Ask again once it is closed.",
  },
  host_next_update: {
    phases: ["unreachable"],
    text: "This setup doesn't support friends' questions in Codex. Ask someone else for an answer now.",
  },
  level_not_available: {
    phases: ["unreachable"],
    text: "Not available yet: the level the owner chose isn't offered in this version. Only the owner can change it.",
  },
};

export function isNewAiStatusReason(reason: string): reason is NewAiStatusReason {
  return Object.hasOwn(AI_STATUS_REASON_INFO, reason);
}

export function defaultAiStatusReasonText(reason: string | null | undefined): string | undefined {
  return reason && isNewAiStatusReason(reason) ? AI_STATUS_REASON_INFO[reason].text : undefined;
}


export const FRIENDS_FIRST_STATUS_REASON = "friends_first" as const;
export const FRIENDS_FIRST_STATUS_TEXT = (name: string): string =>
  `Waiting behind other questions to ${name}. Yours is in line.`;

export const ANSWER_REWRITE_STATUS_REASON = "answer_rewrite" as const;
export const ANSWER_REWRITE_STATUS_TEXT = (name: string): string =>
  `Someone joined, so ${name} is preparing a fresh answer.`;

export const SERVER_ONLY_STATUS_REASONS: readonly string[] = [
  FRIENDS_FIRST_STATUS_REASON,
  ANSWER_REWRITE_STATUS_REASON,
  "sharing_paused",
  "owner_limit",
];
export const isServerOnlyStatusReason = (reason: string | null | undefined): boolean =>
  !!reason && SERVER_ONLY_STATUS_REASONS.includes(reason);
