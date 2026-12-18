// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { HANDLE_RE, IdSchema } from "../common.js";
import {
  GrantDocumentSchema,
  GrantTimestampSchema,
  OwnerRowKindSchema,
  canonicalGrantJson,
  type AudienceRow,
  type Grant,
  type GrantDocument,
  type OwnerRow,
} from "./grant.js";
import { BudgetPresetSchema, GrantLevelSchema, budgetRank, levelRank } from "./levels.js";

const entryBase = { seq: z.int().min(1), at: GrantTimestampSchema };
export const RevocationEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...entryBase, kind: z.literal("revoke"), grant_id: IdSchema }),
  z.strictObject({ ...entryBase, kind: z.literal("stop") }),
  z.strictObject({ ...entryBase, kind: z.literal("owner_off"), row: OwnerRowKindSchema }),
  z.strictObject({ ...entryBase, kind: z.literal("audience_off"), audience_id: IdSchema }),
  z.strictObject({
    ...entryBase,
    kind: z.literal("audience_exclude"),
    actor_id: IdSchema,
    baoboo_id: z.string().regex(HANDLE_RE),
  }),
  z.strictObject({
    ...entryBase,
    kind: z.literal("audience_readmit"),
    actor_id: IdSchema,
    exclude_seq: z.int().min(1),
  }),
  z.strictObject({
    ...entryBase,
    kind: z.literal("grant_readmit"),
    grant_id: IdSchema,
    revoke_seq: z.int().min(1),
  }),
  z.strictObject({
    ...entryBase,
    kind: z.literal("owner_device_off"),
    key_id: z.string().regex(/^[0-9a-f]{32}$/),
  }),
  z
    .strictObject({
      ...entryBase,
      kind: z.literal("lower"),
      grant_id: IdSchema,
      level: GrantLevelSchema.optional(),
      budget: BudgetPresetSchema.optional(),
      tool_network: z.literal(false).optional(),
      expires_at: GrantTimestampSchema.optional(),
    })
    .refine(
      (e) =>
        e.level !== undefined ||
        e.budget !== undefined ||
        e.tool_network !== undefined ||
        e.expires_at !== undefined,
      "empty lowering",
    ),
]);
export type RevocationEntry = z.infer<typeof RevocationEntrySchema>;

export const RevocationBodySchema = z
  .strictObject({
    v: z.literal(1),
    ai_id: IdSchema,
    device_id: IdSchema,
    seq: z.int().min(0),
    entries: z.array(RevocationEntrySchema).max(10_000),
  })
  .superRefine((log, ctx) => {
    for (let i = 0; i < log.entries.length; i++) {
      const e = log.entries[i]!;
      if (e.seq > log.seq || (i > 0 && e.seq !== log.entries[i - 1]!.seq + 1))
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "seq"],
          message: "noncontiguous sequence",
        });
    }
    if (log.entries.length && log.entries.at(-1)!.seq !== log.seq)
      ctx.addIssue({ code: "custom", path: ["seq"], message: "not the last sequence" });
  });
export type RevocationBody = z.infer<typeof RevocationBodySchema>;

export const SignedRevocationsSchema = z.strictObject({
  body: RevocationBodySchema,
  sig: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
});
export type SignedRevocations = z.infer<typeof SignedRevocationsSchema>;

export function revocationSigningBytes(body: RevocationBody): Uint8Array {
  return new TextEncoder().encode(
    "baoboo-revocations/v1\n" + canonicalGrantJson(RevocationBodySchema.parse(body)),
  );
}

export function applyGrantRevocations(
  document: GrantDocument,
  raw: unknown,
):
  | {
      ok: true;
      grants: Grant[];
      owner_rows: OwnerRow[];
      audiences: AudienceRow[];
      owner_devices_off: string[];
      stopped: boolean;
      seq: number;
    }
  | { ok: false; reason: "revocation_invalid" | "revocation_widening" } {
  const doc = GrantDocumentSchema.safeParse(document);
  const log = RevocationBodySchema.safeParse(raw);
  const invalid = { ok: false, reason: "revocation_invalid" } as const;
  if (!doc.success || !log.success) return invalid;
  const d = doc.data,
    l = log.data;
  if (l.ai_id !== d.ai_id || l.device_id !== d.device_id || l.seq < d.folded_rev_seq)
    return invalid;
  const entries = l.entries.filter((e) => e.seq > d.folded_rev_seq);
  if (l.seq !== d.folded_rev_seq && entries[0]?.seq !== d.folded_rev_seq + 1) return invalid;
  if (entries.length === 0 && l.seq !== d.folded_rev_seq) return invalid;
  const grants = new Map(d.grants.map((g) => [g.grant_id, g]));
  const ownerRows = new Map((d.owner_rows ?? []).map((r) => [r.kind, r]));
  const audiences = new Map((d.audiences ?? []).map((r) => [r.audience_id, r]));
  let stopped = false;
  const devicesOff = new Set<string>();
  const readmitted = readmittedEntries(entries);
  if (!readmitted) return invalid;
  for (const e of entries) {
    if (e.kind === "audience_readmit") {
      if (d.v < 2) return invalid;
      continue;
    }
    if (e.kind === "grant_readmit") continue;
    if (e.kind === "audience_exclude" && readmitted.has(e.seq)) {
      if (d.v < 2) return invalid;
      continue;
    }
    if (e.kind === "revoke" && readmitted.has(e.seq)) continue;
    if (e.kind === "stop") {
      stopped = true;
      grants.clear();
      for (const k of [...ownerRows.keys()]) if (k !== "owner_devices") ownerRows.delete(k);
      audiences.clear();
      continue;
    }
    if (e.kind === "audience_off" || e.kind === "audience_exclude") {
      if (d.v < 2) return invalid;
      if (e.kind === "audience_off") audiences.delete(e.audience_id);
      else
        for (const [id, r] of audiences) {
          if (r.excluded.some((p) => p.actor_id === e.actor_id)) continue;
          const excluded = [...r.excluded, { actor_id: e.actor_id, baoboo_id: e.baoboo_id }].sort(
            (a, b) => (a.actor_id < b.actor_id ? -1 : 1),
          );
          audiences.set(id, { ...r, excluded });
        }
      continue;
    }
    if (e.kind === "owner_off") {
      ownerRows.delete(e.row);
      continue;
    }
    if (e.kind === "owner_device_off") {
      devicesOff.add(e.key_id);
      continue;
    }
    if (e.kind === "revoke") {
      grants.delete(e.grant_id);
      continue;
    }
    const old = grants.get(e.grant_id);
    if (!old) continue;
    if (
      (e.level && levelRank(e.level) > levelRank(old.level)) ||
      (e.budget && budgetRank(e.budget) > budgetRank(old.budget)) ||
      (e.expires_at && old.expires_at && Date.parse(e.expires_at) > Date.parse(old.expires_at))
    )
      return { ok: false, reason: "revocation_widening" };
    const next = { ...old };
    if (e.level) next.level = e.level;
    if (e.budget) next.budget = e.budget;
    if (e.expires_at) next.expires_at = e.expires_at;
    if (next.expires_at && Date.parse(next.expires_at) <= Date.parse(next.issued_at)) {
      grants.delete(e.grant_id);
      continue;
    }
    if (e.tool_network === false || next.level !== "sandbox") next.tool_network = false;
    grants.set(e.grant_id, next);
  }
  return {
    ok: true,
    grants: [...grants.values()],
    owner_rows: [...ownerRows.values()],
    audiences: [...audiences.values()],
    owner_devices_off: [...devicesOff].sort(),
    stopped,
    seq: l.seq,
  };
}

export function readmittedEntries(entries: readonly RevocationEntry[]): Set<number> | undefined {
  const out = new Set<number>();
  const bySeq = new Map(entries.map((e) => [e.seq, e]));
  for (const e of entries) {
    if (e.kind !== "audience_readmit" && e.kind !== "grant_readmit") continue;
    const x = bySeq.get(e.kind === "audience_readmit" ? e.exclude_seq : e.revoke_seq);
    if (!x || x.seq >= e.seq || out.has(x.seq)) return undefined;
    if (
      e.kind === "audience_readmit"
        ? x.kind !== "audience_exclude" || x.actor_id !== e.actor_id
        : x.kind !== "revoke" || x.grant_id !== e.grant_id
    )
      return undefined;
    out.add(x.seq);
  }
  return out;
}
