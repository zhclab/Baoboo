// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Grant } from "@baoboo/protocol";

export interface IdentityPair {
  id: string;
  handle: string | undefined;
}

export type SignedIdRefusal =
  | { why: "no_baoboo_id"; who: string }
  | { why: "signed_id_differs"; who: string; grant_id: string };

const digits = (h: string): string => h.replace(/\D/g, "");

export function signedIdRefusal(
  grants: readonly Pick<Grant, "grant_id" | "grantee" | "grantee_baoboo_id">[],
  used: readonly string[],
  people: readonly IdentityPair[],
): SignedIdRefusal | undefined {
  const byId = new Map(grants.map((g) => [g.grant_id, g]));
  for (const id of used) {
    const g = byId.get(id);
    if (!g?.grantee_baoboo_id) continue;
    const p = people.find((x) => x.id.toLowerCase() === g.grantee.toLowerCase());
    if (!p) continue;
    if (!p.handle) return { why: "no_baoboo_id", who: p.id };
    if (digits(g.grantee_baoboo_id) !== digits(p.handle))
      return { why: "signed_id_differs", who: p.id, grant_id: id };
  }
  return undefined;
}
