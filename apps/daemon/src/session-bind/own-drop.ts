// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type OwnDropReason = "own_id_unconfirmed" | "own_restricted" | "own_not_passed";

export function ownDropReason(why: string | undefined): OwnDropReason {
  if (why === "permission_changed") return "own_id_unconfirmed";
  if (why === "not_allowed") return "own_restricted";
  return "own_not_passed";
}
