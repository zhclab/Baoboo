// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { LIMITS } from "../common.js";
import type { AiStatusDevicePhase } from "../status/index.js";
import type { WAKE_DONE_OUTCOMES } from "../wakes.js";
import { senderVisibleReason, type DeliveryState } from "./states.js";
import type { DoneDeliveryReason } from "./scope.js";

export const LEGACY_WILL_START_MS = LIMITS.lease_ms;

export type LegacyDeliveryEvent =
  | { type: "claim" }
  | { type: "status"; phase: AiStatusDevicePhase; reason: string | null; started: boolean }
  | {
      type: "done";
      outcome: (typeof WAKE_DONE_OUTCOMES)[number];
      reason?: DoneDeliveryReason | null | undefined;
    }
  | { type: "reply_linked" };

export interface LegacyDeliveryState {
  state: DeliveryState;
  reason: string | null;
}

type PhaseMap = (reason: string | null, started: boolean) => LegacyDeliveryState;

const running: PhaseMap = (_r, started) => ({
  state: started ? "working" : "started",
  reason: null,
});
const waiting =
  (sub: string, busyReasons?: Record<string, string>): PhaseMap =>
  (reason, started) =>
    started
      ? { state: "working", reason: null }
      : {
          state: "on_computer",
          reason:
            reason !== null && busyReasons && Object.hasOwn(busyReasons, reason)
              ? (busyReasons[reason] ?? sub)
              : sub,
        };
const failure =
  (phase: AiStatusDevicePhase): PhaseMap =>
  (reason, started) =>
    reason === "codrive_off"
      ? { state: "canceled", reason: "codrive_off" }
      : {
          state: started ? "failed" : "not_delivered",
          reason: senderVisibleReason(reason) ?? phase,
        };

const DONE_REASON_MAP: Record<DoneDeliveryReason, LegacyDeliveryState> = {
  shared_turn: { state: "finished_no_reply", reason: "shared_turn" },
  codrive_off: { state: "canceled", reason: "codrive_off" },
  outcome_unknown: { state: "outcome_unknown", reason: null },
  post_failed: { state: "failed", reason: "post_failed" },
  share_stopped: { state: "canceled", reason: "share_stopped" },
  interrupted: { state: "failed", reason: "interrupted" },
};

const STATUS_MAP: Record<AiStatusDevicePhase, PhaseMap> = {
  working: running,
  thinking: running,
  replying: running,
  waiting_approval: waiting("held_for_owner"),
  queued: waiting("session_busy", {
    earlier_message: "earlier_message",
    host_session_open: "host_session_open",
    host_app_open: "will_start",
    host_unchecked: "will_start",
    host_version_unchecked: "will_start",
    checking_sharing: "will_start",
    session_state_unknown: "will_start",
    session_identity_unknown: "will_start",
    owner_turn_busy: "owner_turn_busy",
    owner_turn_terminal: "owner_turn_busy",
    owner_turn_codex_open: "host_session_open",
    owner_turn_two_windows: "will_start",
  }),
  waiting_roster: waiting("waiting_for_owner_allow"),
  unreachable: failure("unreachable"),
  error: failure("error"),
  provider_limit: failure("provider_limit"),
  limit_reached: failure("limit_reached"),
};

const DONE_MAP: Record<(typeof WAKE_DONE_OUTCOMES)[number], DeliveryState> = {
  replied: "replied",
  no_reply: "finished_no_reply",
  error: "failed",
};

export function deliveryStateFromLegacy(event: LegacyDeliveryEvent): LegacyDeliveryState {
  switch (event.type) {
    case "claim":
      return { state: "on_computer", reason: "will_start" };
    case "status":
      if (!Object.hasOwn(STATUS_MAP, event.phase))
        return event.started
          ? { state: "working", reason: null }
          : { state: "on_computer", reason: "will_start" };
      return STATUS_MAP[event.phase](event.reason, event.started);
    case "done":
      if (
        event.outcome === "no_reply" &&
        typeof event.reason === "string" &&
        Object.hasOwn(DONE_REASON_MAP, event.reason)
      )
        return DONE_REASON_MAP[event.reason];
      return Object.hasOwn(DONE_MAP, event.outcome)
        ? { state: DONE_MAP[event.outcome], reason: null }
        : { state: "outcome_unknown", reason: null };
    case "reply_linked":
      return { state: "replied", reason: null };
  }
}
