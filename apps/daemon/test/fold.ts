// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  DELIVERY_REASONS,
  deliveryStateFromLegacy,
  isTerminalDelivery,
  senderVisibleReason,
  type AiStatusDevicePhase,
  type DeliveryState,
} from "@baoboo/protocol";

export function serverFold(
  statuses: Array<{ phase: string; reason?: string | null }>,
  done: { outcome: string; delivery_reason?: string } | undefined,
): { state: DeliveryState; reason: string | null } {
  let state: DeliveryState = "on_computer";
  let reason: string | null = "will_start";
  let started = false;
  const record = (s: DeliveryState, r: string | null): string | null => {
    const v = senderVisibleReason(r);
    const known = (DELIVERY_REASONS as Partial<Record<DeliveryState, readonly string[]>>)[s];
    return v !== null && known?.includes(v) ? v : null;
  };
  for (const s of statuses) {
    if (isTerminalDelivery(state)) break;
    if (!started && s.phase === "working" && s.reason === "starting") continue;
    const to = deliveryStateFromLegacy({
      type: "status",
      phase: s.phase as AiStatusDevicePhase,
      reason: s.reason ?? null,
      started,
    });
    if (to.state === "started" || to.state === "working") {
      started = true;
      state = "working";
      reason = null;
    } else if (to.state === "on_computer") {
      if (state === "on_computer") reason = to.reason;
    } else {
      state = to.state;
      reason = record(to.state, to.reason);
    }
  }
  if (done && !isTerminalDelivery(state)) {
    const to = deliveryStateFromLegacy({
      type: "done",
      outcome: done.outcome as "replied" | "no_reply" | "error",
      reason: (done.delivery_reason ?? null) as never,
    });
    state = to.state;
    reason = record(to.state, to.reason);
  }
  return { state, reason };
}
