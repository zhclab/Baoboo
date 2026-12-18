// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Store } from "../core/store.js";
import { localDay } from "../core/local-time.js";
import type { RosterAuditRow } from "./roster.js";

export function howLabel(how: string): string {
  switch (how) {
    case "helper-dialog":
    case "native-dialog":
    case "setup-dialog":
      return "the Baoboo confirmation window on this computer";
    case "desktop-dialog":
    case "desktop-accept":
      return "the Baoboo desktop app on this computer";
    case "terminal":
      return "a typed answer in a terminal on this computer";
    case "cli-allow":
    case "cli-seed":
      return "a command on this computer (an older Baoboo version, without a window)";
    default:
      return `"${how.replace(/[^\w-]/g, "_").slice(0, 24)}"`;
  }
}

export function removedWhy(how: string): string {
  switch (how) {
    case "friend-removed":
      return "they are no longer friends with this AI";
    case "cli-remove":
      return "you removed them with a command on this computer";
    case "sync-shrink":
      return "they were not on the friends list any more";
    case "migration-retire":
      return "an update retired the old list";
    default:
      return `"${how.replace(/[^\w-]/g, "_").slice(0, 24)}"`;
  }
}

function sentences(rows: RosterAuditRow[]): string[] {
  const groups = new Map<string, number>();
  for (const r of rows) {
    if (r.added.length === 0) continue;
    const k = `${localDay(r.at)}|${r.how}`;
    groups.set(k, (groups.get(k) ?? 0) + r.added.length);
  }
  return [...groups.entries()].map(([k, n]) => {
    const [day, how] = k.split("|") as [string, string];
    return `${n} ${n === 1 ? "friend was" : "friends were"} allowed on ${day} via ${howLabel(how)}`;
  });
}

export function recentAdditions(
  rows: RosterAuditRow[],
  o: { now?: number; days?: number } = {},
): string[] {
  const since = (o.now ?? Date.now()) - (o.days ?? 14) * 86_400_000;
  return sentences(
    rows.filter((r) => {
      const t = Date.parse(r.at);
      return !Number.isNaN(t) && t >= since;
    }),
  );
}

const K_NOTICED = "bind.roster_additions_noticed";

export function additionsSinceLastStart(
  store: Pick<Store, "getKv" | "setKv">,
  rows: RosterAuditRow[],
  now = Date.now(),
): string[] {
  const seen = Number(store.getKv(K_NOTICED) ?? 0) || 0;
  const fresh = rows.filter((r) => r.id > seen && r.added.length > 0);
  const last = rows.reduce((m, r) => Math.max(m, r.id), seen);
  if (last !== seen) store.setKv(K_NOTICED, String(last));
  return recentAdditions(fresh, { now });
}

export const ADDITIONS_HINT =
  "If you did not allow them yourself, remove each one by running:\n  baoboo allowed remove <Baoboo ID>\nTo see who was allowed and when, run:\n  baoboo allowed --history";
