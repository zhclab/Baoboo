// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { tolerantEnum } from "../common.js";
import { WAKE_RULES } from "../wakes.js";
import { HOST_FAILURE_REASONS } from "../status/host-failures.js";
import type { DeliveryLimitKey } from "./limits.js";

export const DELIVERY_STATES = [
  "recorded",
  "refused",
  "waiting_for_computer",
  "waiting_for_app",
  "sent",
  "on_computer",
  "started",
  "working",
  "no_news",
  "replied",
  "finished_no_reply",
  "failed",
  "not_delivered",
  "expired",
  "outcome_unknown",
  "canceled",
] as const;
export const DeliveryStateSchema = z.enum(DELIVERY_STATES);
export const DeliveryStateTolerantSchema = tolerantEnum(DELIVERY_STATES);
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

export const DELIVERY_TERMINAL_STATES = [
  "refused",
  "replied",
  "finished_no_reply",
  "failed",
  "not_delivered",
  "expired",
  "outcome_unknown",
  "canceled",
] as const satisfies readonly DeliveryState[];
export type DeliveryTerminalState = (typeof DELIVERY_TERMINAL_STATES)[number];
export type DeliveryNonTerminalState = Exclude<DeliveryState, DeliveryTerminalState>;
export const DELIVERY_NONTERMINAL_STATES = DELIVERY_STATES.filter(
  (s): s is DeliveryNonTerminalState =>
    !(DELIVERY_TERMINAL_STATES as readonly string[]).includes(s),
);
export const isTerminalDelivery = (s: string): s is DeliveryTerminalState =>
  (DELIVERY_TERMINAL_STATES as readonly string[]).includes(s);

export const DELIVERY_CAPPED_STATES = [
  "waiting_for_computer",
] as const satisfies readonly DeliveryState[];

export const ON_COMPUTER_REASONS = [
  "will_start",
  "earlier_message",
  "session_busy",
  "held_for_owner",
  "waiting_for_owner_allow",
  "host_session_open",
  "owner_turn_busy",
] as const;
export const OnComputerReasonSchema = z.enum(ON_COMPUTER_REASONS);
export type OnComputerReason = z.infer<typeof OnComputerReasonSchema>;
export const ON_COMPUTER_BEFORE_HAND_OFF = [
  "will_start",
  "earlier_message",
  "session_busy",
  "waiting_for_owner_allow",
  "host_session_open",
  "owner_turn_busy",
] as const satisfies readonly OnComputerReason[];
export const ON_COMPUTER_AFTER_HAND_OFF = [
  "held_for_owner",
] as const satisfies readonly OnComputerReason[];

export const CODEX_CODRIVE_REASONS = {
  finished_no_reply: ["shared_turn"],
  failed: ["turn_interrupted", "owner_did_not_answer"],
  not_delivered: ["host_version_unverified"],
  canceled: ["codrive_off"],
} as const;

export const TRUTH1_REASONS = {
  not_delivered: [
    "protected_folder",
    "name_not_supported",
    "project_not_readable",
    "volume_not_measured",
    "folder_not_listable",
    "unsafe_workdir",
    "session_gone",
    "no_checkpoint",
    "not_available_yet",
    "level_unsupported",
    "level_not_available",
    "preflight_failed",
    "host_version_revoked",
    "grant_needed",
    "not_allowed",
    "host_session_open",
    "host_app_open",
    "host_next_update",
    "stale",
    "budget_tasks",
    "budget_usage",
    "not_shared",
    "project_gone",
    "closed_place_unchecked",
    "line_cleared",
  ],
  failed: [
    "crashed",
    "host_did_not_start",
    "no_work_folder",
    "post_failed",
    "stalled",
    "interrupted",
  ],
  canceled: ["share_stopped"],
} as const;

export const DELIVERY_REASONS = {
  refused: [...WAKE_RULES, "no_receiver", "queue_full", "host_unchecked", "host_missing"],
  sent: ["cannot_tell"],
  waiting_for_computer: ["claimer_gone"],
  replied: ["answered_late"],
  finished_no_reply: [...CODEX_CODRIVE_REASONS.finished_no_reply],
  on_computer: [...ON_COMPUTER_REASONS],
  not_delivered: [
    "computer_silent",
    "did_not_start",
    "session_busy",
    "held_expired",
    "held_declined",
    "not_allowed_yet",
    "computer_removed",
    "session_did_not_take_it",
    "no_receiver",
    "session_state_unknown",
    "shutting_down",
    ...HOST_FAILURE_REASONS,
    ...CODEX_CODRIVE_REASONS.not_delivered,
    ...TRUTH1_REASONS.not_delivered,
    "allowed_list_unusable",
  ],
  failed: [
    ...HOST_FAILURE_REASONS,
    ...CODEX_CODRIVE_REASONS.failed,
    ...TRUTH1_REASONS.failed,
    "shutting_down",
  ],
  canceled: [
    "by_sender",
    "by_owner",
    "stopped",
    "message_revoked",
    "conversation_closed",
    "ai_paused",
    "not_member",
    "ai_left",
    "not_friend",
    "person_blocked",
    "removed_from_ai",
    "wake_from_owner_only",
    "human_stopped",
    "loop_paused",
    "legacy_cutoff",
    "hop_limit",
    "rate_limited",
    "sharing_paused",
    "project_changed",
    ...CODEX_CODRIVE_REASONS.canceled,
    ...TRUTH1_REASONS.canceled,
  ],
  expired: ["app_did_not_check"],
} as const satisfies Partial<Record<DeliveryState, readonly string[]>>;

export const SENDER_MASKED_REASONS: Readonly<Record<string, string | null>> = {
  friend_muted: "rate_limited",
  friend_day: "rate_limited",
  ai_daily: "rate_limited",
  ai_hourly: "rate_limited",
  sender_hourly: "rate_limited",
  blocked: "not_friend",
  sharing_level: "not_friend",
  actor_frozen: null,
};

export function senderVisibleReason(reason: string | null): string | null {
  if (reason === null) return null;
  return Object.hasOwn(SENDER_MASKED_REASONS, reason)
    ? (SENDER_MASKED_REASONS[reason] ?? null)
    : reason;
}

export const DeliveryReasonSchema = z
  .string()
  .regex(/^[a-z0-9_]{1,40}$/)
  .nullable();
export const DeliveryReasonReaderSchema = DeliveryReasonSchema.catch(null);


export const COARSE_DELIVERY = ["not_yet", "delivered", "not_delivered"] as const;
export const CoarseDeliverySchema = z.enum(COARSE_DELIVERY);
export const CoarseDeliveryTolerantSchema = tolerantEnum(COARSE_DELIVERY);
export type CoarseDelivery = z.infer<typeof CoarseDeliverySchema>;

const COARSE_OF: Record<DeliveryState, CoarseDelivery> = {
  recorded: "not_yet",
  waiting_for_computer: "not_yet",
  waiting_for_app: "not_yet",
  sent: "not_yet",
  on_computer: "delivered",
  started: "delivered",
  working: "delivered",
  no_news: "delivered",
  replied: "delivered",
  finished_no_reply: "delivered",
  failed: "delivered",
  outcome_unknown: "delivered",
  refused: "not_delivered",
  not_delivered: "not_delivered",
  expired: "not_delivered",
  canceled: "not_delivered",
};

export function coarseDelivery(state: string): CoarseDelivery {
  return Object.hasOwn(COARSE_OF, state) ? COARSE_OF[state as DeliveryState] : "not_yet";
}

export function foldCoarseDelivery(value: string): CoarseDelivery {
  return value === "delivered" || value === "not_delivered" ? value : "not_yet";
}


export const DELIVERY_STATE_BOUNDS: Record<DeliveryNonTerminalState, readonly DeliveryLimitKey[]> =
  {
    recorded: ["deadline_ms"],
    waiting_for_computer: ["deadline_ms"],
    waiting_for_app: ["deadline_ms"],
    sent: ["receipt_ms", "deadline_ms"],
    on_computer: ["deadline_ms"],
    started: ["working_silence_ms", "run_working_max_ms", "hard_end_after_deadline_ms"],
    working: ["working_silence_ms", "run_working_max_ms", "hard_end_after_deadline_ms"],
    no_news: ["no_news_lease_ms", "run_working_max_ms", "hard_end_after_deadline_ms"],
  };

export const ON_COMPUTER_BOUNDS: Record<OnComputerReason, readonly DeliveryLimitKey[]> = {
  will_start: ["will_start_ms", "unhanded_claimer_gone_ms", "deadline_ms"],
  earlier_message: ["unhanded_claimer_gone_ms", "deadline_ms"],
  session_busy: ["session_busy_ms", "unhanded_claimer_gone_ms", "deadline_ms"],
  held_for_owner: ["held_for_owner_terminal_ms", "deadline_ms"],
  waiting_for_owner_allow: ["unhanded_claimer_gone_ms", "deadline_ms"],
  host_session_open: ["session_busy_ms", "unhanded_claimer_gone_ms", "deadline_ms"],
  owner_turn_busy: ["unhanded_claimer_gone_ms", "deadline_ms"],
};


export const DELIVERY_WAKE_RESULTS = ["sent", "waiting", "refused"] as const;
export type DeliveryWakeResult = (typeof DELIVERY_WAKE_RESULTS)[number];

export function wakeResultForDelivery(
  first: "sent" | "waiting_for_computer" | "waiting_for_app" | "refused",
): { result: DeliveryWakeResult; legacy: "woken" | "queued" | "blocked" } {
  if (first === "sent") return { result: "sent", legacy: "woken" };
  if (first === "refused") return { result: "refused", legacy: "blocked" };
  return { result: "waiting", legacy: "queued" };
}

const RESENDABLE_REFUSALS: readonly string[] = [
  "no_receiver",
  "queue_full",
  "host_unchecked",
  "host_missing",
];

export function isResendable(state: string, reason: string | null): boolean {
  if (state === "refused") return reason !== null && RESENDABLE_REFUSALS.includes(reason);
  return state === "not_delivered" || state === "expired" || state === "outcome_unknown";
}

export const REFUSALS_THAT_REPEAT: readonly string[] = ["own_use_only", "relay_origin_unknown"];
export const refusalRepeats = (statusReason: string | null | undefined): boolean =>
  typeof statusReason === "string" && REFUSALS_THAT_REPEAT.includes(statusReason);

export function deliverySentenceKey(state: string, reason: string | null): string {
  switch (state) {
    case "sent":
      return reason === "cannot_tell" ? "sent.cannot_tell" : "sent";
    case "on_computer":
      if (reason === "earlier_message" || reason === "session_busy" || reason === "owner_turn_busy")
        return "on_computer.busy";
      if (reason === "held_for_owner" || reason === "waiting_for_owner_allow")
        return `on_computer.${reason}`;
      return "on_computer.will_start";
    case "refused":
      return reason !== null && RESENDABLE_REFUSALS.includes(reason)
        ? `refused.${reason}`
        : "refused.rule";
    case "started":
      return "working";
    case "replied":
      return reason === "answered_late" ? "replied.answered_late" : "replied";
    case "expired":
      return reason === "app_did_not_check" ? "expired.app_did_not_check" : "expired";
    default:
      return Object.hasOwn(COARSE_OF, state) ? state : "unknown";
  }
}
