// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export function chosenGrantRow<G>(
  rows: readonly G[],
  conversationId: string,
  conversationOf: (row: G) => string | null | undefined,
): G | undefined {
  return (
    rows.find((g) => conversationOf(g) === conversationId) ??
    rows.find((g) => conversationOf(g) == null)
  );
}

export const audienceFallbackApplies = (reason: string): boolean => reason === "no_grant";

export function computerConfirmFacts(x: {
  row: { ok: true } | { ok: false; reason: string } | undefined;
  only_confirmed: boolean;
  friends_live: boolean;
  link_held: boolean;
}): { only_confirmed: boolean; confirmed: boolean } {
  const listed = x.row !== undefined;
  const selectedRefuses = !!x.row && !x.row.ok && !audienceFallbackApplies(x.row.reason);
  return {
    only_confirmed:
      x.only_confirmed || (listed && !x.friends_live) || x.link_held || selectedRefuses,
    confirmed: !!x.row?.ok,
  };
}
