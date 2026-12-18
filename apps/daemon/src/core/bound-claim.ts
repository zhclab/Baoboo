// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const BOUND_ELSEWHERE_REASON = "session_did_not_take_it";

export function boundForSomeoneElse(claim: {
  binding?: unknown;
  policy: { sender_relation: string };
  wake: { reason?: string };
}): boolean {
  if (claim.binding == null) return false;
  if (claim.wake.reason === "schedule") return false;
  const rel = claim.policy.sender_relation;
  return rel !== "owner" && rel !== "owner_agent";
}
