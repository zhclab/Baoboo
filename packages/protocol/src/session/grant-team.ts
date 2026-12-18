// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { HANDLE_RE, IdSchema } from "../common.js";
import {
  ApproverKeySchema,
  GRANT_LIMITS,
  GRANT_STORE_STATES,
  GrantProjectDirSchema,
  GrantSchema,
  GrantTimestampSchema,
  SignedGrantDocumentSchema,
  canonicalGrantJson,
  selectGrantSigner,
  GrantAnchorSchema,
  type ApproverKey,
  type GrantAnchor,
  type GrantParseFailure,
  type GrantSignature,
} from "./grant.js";
import { RevocationBodySchema } from "./grant-revocations.js";
import { TaskOriginSchema, carriesTeamAuthority } from "./local-origin.js";

export const TEAM_DOC_VERSION = 1 as const;
export const TEAM_DOMAIN = "baoboo-team" as const;
export const TEAM_SIGNING_PREFIX = `${TEAM_DOMAIN}/v${TEAM_DOC_VERSION}\n`;
export const TEAM_REVOCATIONS_SIGNING_PREFIX = "baoboo-team-revocations/v1\n";

export const TEAM_FILES = {
  doc: "team.json",
  nextDoc: "team.next.json",
  log: "team-revocations.json",
  nextLog: "team-revocations.next.json",
  anchor: "team.anchor",
} as const;

export const TEAM_PERMISSION_MODES = ["plan", "default", "acceptEdits"] as const;
export type TeamPermissionMode = (typeof TEAM_PERMISSION_MODES)[number];

export const TEAM_LIMITS = {
  max_hops: 3,
  handovers_per_day: 100,
  runtime_per_root_ms: 4 * 60 * 60_000,
  concurrent_per_ai: 1,
  extra_reads_max: 16,
  rows_max: 64,
  doc_max_bytes: GRANT_LIMITS.doc_max_bytes,
} as const;

export const TeamGrantSchema = z
  .strictObject({
    grant_id: IdSchema,
    rev: z.int().min(1),
    kind: z.literal("team"),
    origin: z.literal("local_owner"),
    team_id: IdSchema,
    grantee: IdSchema,
    grantee_baoboo_id: z.string().regex(HANDLE_RE),
    grantee_name: GrantSchema.shape.grantee_name,
    grantee_owner_id: IdSchema,
    grantee_device_id: IdSchema,
    computer_id: IdSchema,
    max_hops: z.int().min(1).max(TEAM_LIMITS.max_hops),
    handovers_per_day: z.int().min(1).max(TEAM_LIMITS.handovers_per_day),
    extra_reads: z.array(GrantProjectDirSchema).max(TEAM_LIMITS.extra_reads_max),
    permission_mode: z.enum(TEAM_PERMISSION_MODES),
    issued_at: GrantTimestampSchema,
    expires_at: GrantTimestampSchema.optional(),
    issued_epoch: z.int().min(1),
  })
  .superRefine((g, ctx) => {
    if (g.expires_at !== undefined && Date.parse(g.expires_at) <= Date.parse(g.issued_at))
      ctx.addIssue({ code: "custom", path: ["expires_at"], message: "not after issued_at" });
    checkSortedPaths(g.extra_reads, ["extra_reads"], ctx);
  });
export type TeamGrant = z.infer<typeof TeamGrantSchema>;

function checkSortedPaths(paths: readonly string[], path: string[], ctx: z.RefinementCtx): void {
  if (new Set(paths).size !== paths.length)
    ctx.addIssue({ code: "custom", path, message: "listed twice" });
  for (let i = 1; i < paths.length; i++)
    if ((paths[i - 1] ?? "") >= (paths[i] ?? ""))
      ctx.addIssue({ code: "custom", path, message: "not sorted" });
}

export const TeamSetSchema = z.strictObject({
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  members: z
    .array(z.strictObject({ ai_id: IdSchema, device_id: IdSchema }))
    .min(2)
    .max(TEAM_LIMITS.rows_max),
});
export type TeamSet = z.infer<typeof TeamSetSchema>;

export const TeamDocumentSchema = z
  .strictObject({
    v: z.literal(TEAM_DOC_VERSION),
    ai_id: IdSchema,
    device_id: IdSchema,
    owner_id: IdSchema,
    computer_id: IdSchema,
    epoch: z.int().min(1),
    folded_rev_seq: z.int().min(0),
    issued_at: GrantTimestampSchema,
    approvers: z.array(ApproverKeySchema).min(1).max(GRANT_LIMITS.approvers_max),
    team: z.array(TeamGrantSchema).max(TEAM_LIMITS.rows_max),
    team_set: TeamSetSchema,
  })
  .superRefine((d, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const keys = new Set<string>();
    d.approvers.forEach((k, i) => {
      if (keys.has(k.key_id)) issue(["approvers", i, "key_id"], "listed twice");
      keys.add(k.key_id);
      if (k.added_epoch > d.epoch) issue(["approvers", i, "added_epoch"], "above epoch");
    });
    if (!d.team_set.members.some((m) => m.ai_id === d.ai_id && m.device_id === d.device_id))
      issue(["team_set", "members"], "the document's own AI is not listed");
    const ids = new Set<string>();
    const members = new Set<string>();
    d.team.forEach((t, i) => {
      if (ids.has(t.grant_id)) issue(["team", i, "grant_id"], "listed twice");
      ids.add(t.grant_id);
      if (members.has(`${t.team_id}|${t.grantee}`))
        issue(["team", i], "a second row for the same member");
      members.add(`${t.team_id}|${t.grantee}`);
      if (t.issued_epoch > d.epoch) issue(["team", i, "issued_epoch"], "above epoch");
      if (t.grantee_owner_id !== d.owner_id)
        issue(["team", i, "grantee_owner_id"], "another owner");
      if (t.computer_id !== d.computer_id) issue(["team", i, "computer_id"], "another computer");
      if (t.grantee === d.ai_id) issue(["team", i, "grantee"], "an AI is not its own team member");
      if (t.grantee_device_id === d.device_id)
        issue(["team", i, "grantee_device_id"], "the receiving AI's own device");
    });
  });
export type TeamDocument = z.infer<typeof TeamDocumentSchema>;


const byString = <T>(key: (x: T) => string) => {
  return (a: T, b: T): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
};

export function canonicalTeamDocument(doc: TeamDocument): string {
  doc = TeamDocumentSchema.parse(doc);
  return canonicalGrantJson({
    ...doc,
    approvers: [...doc.approvers].sort(byString((k) => k.key_id)),
    team: [...doc.team].sort(byString((t) => t.grant_id)),
  });
}
export function teamSetCanonical(
  members: ReadonlyArray<{ ai_id: string; device_id: string; team: readonly TeamGrant[] }>,
): string {
  return canonicalGrantJson({
    v: 1,
    members: [...members].sort(byString((m) => m.ai_id)).map((m) => ({
      ai_id: m.ai_id,
      device_id: m.device_id,
      team: [...m.team].sort(byString((t) => t.grant_id)),
    })),
  });
}

export function teamSigningInput(canonical: string): string {
  return TEAM_SIGNING_PREFIX + canonical;
}
export function teamSigningBytes(canonical: string): Uint8Array {
  return new TextEncoder().encode(teamSigningInput(canonical));
}

export type TeamParseResult =
  | { ok: true; document: TeamDocument; canonical: string; signature: GrantSignature }
  | { ok: false; reason: GrantParseFailure; version?: number; issues?: string[] };

export function parseSignedTeamDocument(raw: unknown): TeamParseResult {
  let outer: unknown = raw;
  if (typeof raw === "string") {
    try {
      outer = JSON.parse(raw);
    } catch {
      return { ok: false, reason: "malformed" };
    }
  }
  const env = SignedGrantDocumentSchema.safeParse(outer);
  if (!env.success) return { ok: false, reason: "malformed" };
  if (new TextEncoder().encode(env.data.doc).length > TEAM_LIMITS.doc_max_bytes)
    return { ok: false, reason: "invalid", issues: ["doc: too large"] };
  let inner: unknown;
  try {
    inner = JSON.parse(env.data.doc);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const v = (inner as { v?: unknown } | null)?.v;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1)
    return { ok: false, reason: "malformed" };
  if (v !== TEAM_DOC_VERSION) return { ok: false, reason: "unsupported_version", version: v };
  const doc = TeamDocumentSchema.safeParse(inner);
  if (!doc.success)
    return {
      ok: false,
      reason: "invalid",
      version: v,
      issues: doc.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    };
  if (canonicalTeamDocument(doc.data) !== env.data.doc)
    return { ok: false, reason: "not_canonical", version: v };
  return { ok: true, document: doc.data, canonical: env.data.doc, signature: env.data.sig };
}

export function selectTeamSigner(
  signature: GrantSignature,
  trusted: readonly ApproverKey[],
): ReturnType<typeof selectGrantSigner> {
  return selectGrantSigner(signature, trusted);
}


export const PENDING_REVOKES_FILE = "pending-revokes.json" as const;

export const STOP_WRITE_ORDER = [
  "record_intent_in_pending_revokes_json",
  "append_stop_to_team_revocations_json",
  "append_stop_to_revocations_json",
  "clear_intent_in_pending_revokes_json",
] as const;

export const TeamAnchorSchema = GrantAnchorSchema.extend({ friend_mark: z.int().min(0) });
export type TeamAnchor = z.infer<typeof TeamAnchorSchema>;

export function teamFriendMark(anchors: readonly TeamAnchor[]): number | undefined {
  return anchors.length ? Math.min(...anchors.map((a) => a.friend_mark)) : undefined;
}
export function teamStoreAnchors(anchors: readonly TeamAnchor[]): GrantAnchor[] {
  return anchors.map(({ epoch, doc_sha256, rev_seq }) => ({ epoch, doc_sha256, rev_seq }));
}

export const FriendStoreViewSchema = z.strictObject({
  store_state: z.enum(GRANT_STORE_STATES),
  ai_id: IdSchema,
  device_id: IdSchema,
  folded_rev_seq: z.int().min(0),
  log: RevocationBodySchema,
});
export type FriendStoreView = z.infer<typeof FriendStoreViewSchema>;

export type FriendReconcile =
  | {
      ok: true;
      append_stop: boolean;
      new_mark: number;
    }
  | { ok: false; reason: "friend_store_unavailable" | "team_needs_check" };

export function reconcileFriendLog(x: {
  self: { ai_id: string; device_id: string };
  friend: unknown;
  friend_mark: number;
}): FriendReconcile {
  const unavailable = { ok: false, reason: "friend_store_unavailable" } as const;
  const check = { ok: false, reason: "team_needs_check" } as const;
  const f = FriendStoreViewSchema.safeParse(x.friend);
  if (!f.success || f.data.store_state !== "ok") return unavailable;
  const v = f.data;
  if (
    v.ai_id !== x.self.ai_id ||
    v.device_id !== x.self.device_id ||
    v.log.ai_id !== x.self.ai_id ||
    v.log.device_id !== x.self.device_id
  )
    return unavailable;
  if (!Number.isSafeInteger(x.friend_mark) || x.friend_mark < 0) return check;
  if (v.folded_rev_seq > x.friend_mark || v.log.seq < x.friend_mark) return check;
  const seen = new Map(v.log.entries.map((e) => [e.seq, e]));
  let append_stop = false;
  for (let seq = x.friend_mark + 1; seq <= v.log.seq; seq++) {
    const e = seen.get(seq);
    if (!e) return check;
    if (e.kind === "stop") append_stop = true;
  }
  return { ok: true, append_stop, new_mark: v.log.seq };
}


const entryBase = { seq: z.int().min(1), at: GrantTimestampSchema };
export const TeamRevocationEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...entryBase, kind: z.literal("revoke"), grant_id: IdSchema }),
  z.strictObject({ ...entryBase, kind: z.literal("stop") }),
  z
    .strictObject({
      ...entryBase,
      kind: z.literal("lower"),
      grant_id: IdSchema,
      max_hops: z.int().min(1).max(TEAM_LIMITS.max_hops).optional(),
      handovers_per_day: z.int().min(1).max(TEAM_LIMITS.handovers_per_day).optional(),
      extra_reads: z.array(GrantProjectDirSchema).max(TEAM_LIMITS.extra_reads_max).optional(),
      expires_at: GrantTimestampSchema.optional(),
    })
    .superRefine((e, ctx) => {
      if (
        e.max_hops === undefined &&
        e.handovers_per_day === undefined &&
        e.extra_reads === undefined &&
        e.expires_at === undefined
      )
        ctx.addIssue({ code: "custom", message: "empty lowering" });
      if (e.extra_reads) checkSortedPaths(e.extra_reads, ["extra_reads"], ctx);
    }),
]);
export type TeamRevocationEntry = z.infer<typeof TeamRevocationEntrySchema>;

export const TeamRevocationBodySchema = z
  .strictObject({
    v: z.literal(1),
    ai_id: IdSchema,
    device_id: IdSchema,
    seq: z.int().min(0),
    entries: z.array(TeamRevocationEntrySchema).max(10_000),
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
export type TeamRevocationBody = z.infer<typeof TeamRevocationBodySchema>;

export const SignedTeamRevocationsSchema = z.strictObject({
  body: TeamRevocationBodySchema,
  sig: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
});
export function teamRevocationSigningBytes(body: TeamRevocationBody): Uint8Array {
  return new TextEncoder().encode(
    TEAM_REVOCATIONS_SIGNING_PREFIX + canonicalGrantJson(TeamRevocationBodySchema.parse(body)),
  );
}
export function emptyTeamRevocations(doc: TeamDocument): TeamRevocationBody {
  return { v: 1, ai_id: doc.ai_id, device_id: doc.device_id, seq: doc.folded_rev_seq, entries: [] };
}

export type EffectiveTeamRows =
  | { ok: true; rows: TeamGrant[]; stopped: boolean; seq: number }
  | { ok: false; reason: "revocation_invalid" | "revocation_widening" };

export function applyTeamRevocations(document: TeamDocument, raw: unknown): EffectiveTeamRows {
  const doc = TeamDocumentSchema.safeParse(document);
  const log = TeamRevocationBodySchema.safeParse(raw);
  const invalid = { ok: false, reason: "revocation_invalid" } as const;
  if (!doc.success || !log.success) return invalid;
  const d = doc.data,
    l = log.data;
  if (l.ai_id !== d.ai_id || l.device_id !== d.device_id || l.seq < d.folded_rev_seq)
    return invalid;
  const entries = l.entries.filter((e) => e.seq > d.folded_rev_seq);
  if (l.seq !== d.folded_rev_seq && entries[0]?.seq !== d.folded_rev_seq + 1) return invalid;
  if (entries.length === 0 && l.seq !== d.folded_rev_seq) return invalid;
  const rows = new Map(d.team.map((t) => [t.grant_id, t]));
  let stopped = false;
  for (const e of entries) {
    if (e.kind === "stop") {
      stopped = true;
      rows.clear();
      continue;
    }
    if (e.kind === "revoke") {
      rows.delete(e.grant_id);
      continue;
    }
    const old = rows.get(e.grant_id);
    if (!old) continue;
    if (
      (e.max_hops !== undefined && e.max_hops > old.max_hops) ||
      (e.handovers_per_day !== undefined && e.handovers_per_day > old.handovers_per_day) ||
      (e.extra_reads && e.extra_reads.some((p) => !old.extra_reads.includes(p))) ||
      (e.expires_at && old.expires_at && Date.parse(e.expires_at) > Date.parse(old.expires_at))
    )
      return { ok: false, reason: "revocation_widening" };
    const next: TeamGrant = { ...old };
    if (e.max_hops !== undefined) next.max_hops = e.max_hops;
    if (e.handovers_per_day !== undefined) next.handovers_per_day = e.handovers_per_day;
    if (e.extra_reads) next.extra_reads = [...e.extra_reads];
    if (e.expires_at) next.expires_at = e.expires_at;
    if (next.expires_at && Date.parse(next.expires_at) <= Date.parse(next.issued_at)) {
      rows.delete(e.grant_id);
      continue;
    }
    rows.set(e.grant_id, next);
  }
  return { ok: true, rows: [...rows.values()], stopped, seq: l.seq };
}


const TEAM_FIELDS = [
  "team_id",
  "grantee",
  "grantee_baoboo_id",
  "grantee_name",
  "grantee_owner_id",
  "grantee_device_id",
  "computer_id",
  "max_hops",
  "handovers_per_day",
  "extra_reads",
  "permission_mode",
  "issued_at",
  "expires_at",
] as const;
export type TeamGrantField = (typeof TEAM_FIELDS)[number];

const sameValue = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;

export function changedTeamFields(before: TeamGrant, after: TeamGrant): TeamGrantField[] {
  return TEAM_FIELDS.filter((f) => !sameValue(before[f], after[f]));
}

export function wideningTeamFields(before: TeamGrant, after: TeamGrant): TeamGrantField[] {
  const out: TeamGrantField[] = [];
  for (const f of changedTeamFields(before, after)) {
    if (f === "max_hops" || f === "handovers_per_day") {
      if (after[f] > before[f]) out.push(f);
    } else if (f === "permission_mode") {
      if (
        TEAM_PERMISSION_MODES.indexOf(after.permission_mode) >
        TEAM_PERMISSION_MODES.indexOf(before.permission_mode)
      )
        out.push(f);
    } else if (f === "extra_reads") {
      if (after.extra_reads.some((p) => !before.extra_reads.includes(p))) out.push(f);
    } else if (f === "expires_at") {
      if (
        after.expires_at === undefined ||
        (before.expires_at !== undefined &&
          Date.parse(after.expires_at) > Date.parse(before.expires_at))
      )
        out.push(f);
    } else if (f === "issued_at") {
      if (Date.parse(after.issued_at) < Date.parse(before.issued_at)) out.push(f);
    } else out.push(f);
  }
  return out;
}

export const TEAM_SUCCESSOR_VIOLATIONS = [
  "first_epoch_not_1",
  "epoch_not_next",
  "identity_changed",
  "folded_rev_seq_lower",
  "approver_altered",
  "approver_added_epoch",
  "team_rev",
  "team_issued_epoch",
  "team_member_changed",
] as const;
export type TeamSuccessorViolation = (typeof TEAM_SUCCESSOR_VIOLATIONS)[number];

const sameApprover = (a: ApproverKey, b: ApproverKey): boolean =>
  a.alg === b.alg &&
  a.public_key === b.public_key &&
  a.kind === b.kind &&
  a.added_epoch === b.added_epoch;

export function checkTeamSuccessor(
  prev: TeamDocument | undefined,
  next: TeamDocument,
): TeamSuccessorViolation[] {
  const out = new Set<TeamSuccessorViolation>();
  if (!prev) {
    if (next.epoch !== 1) out.add("first_epoch_not_1");
    if (next.approvers.some((k) => k.added_epoch !== 1)) out.add("approver_added_epoch");
    for (const t of next.team) {
      if (t.rev !== 1) out.add("team_rev");
      if (t.issued_epoch !== 1) out.add("team_issued_epoch");
    }
    return [...out];
  }
  if (next.epoch !== prev.epoch + 1) out.add("epoch_not_next");
  if (
    next.ai_id !== prev.ai_id ||
    next.device_id !== prev.device_id ||
    next.owner_id !== prev.owner_id ||
    next.computer_id !== prev.computer_id
  )
    out.add("identity_changed");
  if (next.folded_rev_seq < prev.folded_rev_seq) out.add("folded_rev_seq_lower");
  const oldKeys = new Map(prev.approvers.map((k) => [k.key_id, k]));
  for (const k of next.approvers) {
    const old = oldKeys.get(k.key_id);
    if (old ? !sameApprover(old, k) : false) out.add("approver_altered");
    if (!old && k.added_epoch !== next.epoch) out.add("approver_added_epoch");
  }
  const old = new Map(prev.team.map((t) => [t.grant_id, t]));
  for (const t of next.team) {
    const o = old.get(t.grant_id);
    if (!o) {
      if (t.rev !== 1) out.add("team_rev");
      if (t.issued_epoch !== next.epoch) out.add("team_issued_epoch");
    } else if (changedTeamFields(o, t).length === 0) {
      if (t.rev !== o.rev) out.add("team_rev");
      if (t.issued_epoch !== o.issued_epoch) out.add("team_issued_epoch");
    } else {
      if (t.grantee !== o.grantee || t.team_id !== o.team_id) out.add("team_member_changed");
      if (t.rev !== o.rev + 1) out.add("team_rev");
      if (t.issued_epoch !== next.epoch) out.add("team_issued_epoch");
    }
  }
  return [...out];
}

export type TeamGrantChange =
  | { kind: "team_added"; row: TeamGrant }
  | { kind: "team_removed"; row: TeamGrant }
  | {
      kind: "team_changed";
      before: TeamGrant;
      after: TeamGrant;
      fields: TeamGrantField[];
      widening: TeamGrantField[];
    };

export function describeTeamChanges(
  prev: TeamDocument | undefined,
  next: TeamDocument,
): TeamGrantChange[] {
  const before = new Map((prev?.team ?? []).map((t) => [t.grant_id, t]));
  const after = new Map(next.team.map((t) => [t.grant_id, t]));
  const out: TeamGrantChange[] = [];
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const x = before.get(id);
    const y = after.get(id);
    if (!x && y) out.push({ kind: "team_added", row: y });
    else if (x && !y) out.push({ kind: "team_removed", row: x });
    else if (x && y) {
      const fields = changedTeamFields(x, y);
      if (fields.length > 0)
        out.push({
          kind: "team_changed",
          before: x,
          after: y,
          fields,
          widening: wideningTeamFields(x, y),
        });
    }
  }
  return out;
}


export const TEAM_ERROR_CODES = [
  "invalid_team_context",
  "team_store_unavailable",
  "not_own_document",
  "friend_store_unavailable",
  "team_needs_check",
  "team_stopped",
  "revocation_invalid",
  "origin_not_local",
  "no_team_grant",
  "grant_revoked",
  "team_owner_mismatch",
  "team_device_mismatch",
  "team_computer_mismatch",
  "grant_expired",
  "grant_not_yet_valid",
  "hop_limit",
  "daily_limit",
  "already_on_chain",
  "not_allowed",
  "host_cannot_run",
  "team_set_incomplete",
] as const;
export type TeamErrorCode = (typeof TEAM_ERROR_CODES)[number];

export const TEAM_RUN_MODES = ["fork", "headless"] as const;
export const TeamHostRunSchema = z.enum([...TEAM_RUN_MODES, "none"]);

export interface TeamRunProfile {
  mode: (typeof TEAM_RUN_MODES)[number];
  permission_mode: TeamPermissionMode;
  auto_approval: false;
  confined_to: "own_folder";
  extra_reads: string[];
}

export const TeamDecisionContextSchema = z
  .strictObject({
    self: z.strictObject({ ai_id: IdSchema, device_id: IdSchema }),
    document: TeamDocumentSchema,
    revocations: z.unknown(),
    store_state: z.enum(GRANT_STORE_STATES),
    friend_mark: z.int().min(0),
    friend: z.unknown(),
    origin: TaskOriginSchema,
    team_id: IdSchema,
    sender: z.strictObject({ ai_id: IdSchema, owner_id: IdSchema, device_id: IdSchema }),
    local: z.strictObject({ computer_id: IdSchema }),
    hop: z.int().min(1),
    chain: z.array(IdSchema).max(TEAM_LIMITS.max_hops + 1),
    handovers_today: z.strictObject({ team_id: IdSchema, count: z.int().min(0) }),
    now: GrantTimestampSchema,
    host_run: TeamHostRunSchema,
    team_set: z.strictObject({ digest: z.string(), complete: z.boolean() }),
    restrictions: z.strictObject({ allowed: z.boolean().optional() }).optional(),
  })
  .superRefine((x, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (x.chain.length !== x.hop) issue("chain", "length is not hop");
    if (x.chain.at(-1) !== x.sender.ai_id) issue("chain", "last entry is not the sender");
    if (new Set(x.chain).size !== x.chain.length) issue("chain", "an AI listed twice");
    if (x.handovers_today.team_id !== x.team_id) issue("handovers_today", "another team");
  });

export type TeamPermissionResult =
  | { ok: false; reason: TeamErrorCode }
  | {
      ok: true;
      run: TeamRunProfile;
      max_hops: number;
      handovers_per_day: number;
      grant_id: string;
      team_id: string;
    };

export function resolveTeamPermission(raw: unknown): TeamPermissionResult {
  const parsed = TeamDecisionContextSchema.safeParse(raw);
  if (!parsed.success) {
    const originBad = parsed.error.issues.some((i) => i.path[0] === "origin");
    return { ok: false, reason: originBad ? "origin_not_local" : "invalid_team_context" };
  }
  const x = parsed.data;
  const refuse = (reason: TeamErrorCode): TeamPermissionResult => ({ ok: false, reason });
  if (x.store_state !== "ok") return refuse("team_store_unavailable");
  if (x.document.ai_id !== x.self.ai_id || x.document.device_id !== x.self.device_id)
    return refuse("not_own_document");
  const friend = reconcileFriendLog({ self: x.self, friend: x.friend, friend_mark: x.friend_mark });
  if (!friend.ok) return refuse(friend.reason);
  if (friend.append_stop) return refuse("team_stopped");
  if (!carriesTeamAuthority(x.origin)) return refuse("origin_not_local");
  if (x.restrictions?.allowed === false) return refuse("not_allowed");
  if (x.origin.kind === "local_owner" ? x.hop !== 1 : x.hop < 2)
    return refuse("invalid_team_context");
  const d = x.document;
  if (x.local.computer_id !== d.computer_id) return refuse("team_computer_mismatch");
  if (!x.team_set.complete || x.team_set.digest !== d.team_set.digest)
    return refuse("team_set_incomplete");
  if (x.sender.owner_id !== d.owner_id) return refuse("team_owner_mismatch");
  const effective = applyTeamRevocations(d, x.revocations);
  if (!effective.ok) return refuse("revocation_invalid");
  const pick = (rows: readonly TeamGrant[]) =>
    rows.find((t) => t.team_id === x.team_id && t.grantee === x.sender.ai_id);
  const row = pick(effective.rows);
  if (!row) return refuse(pick(d.team) ? "grant_revoked" : "no_team_grant");
  if (row.grantee_owner_id !== x.sender.owner_id) return refuse("team_owner_mismatch");
  if (row.grantee_device_id !== x.sender.device_id) return refuse("team_device_mismatch");
  if (row.computer_id !== x.local.computer_id) return refuse("team_computer_mismatch");
  const now = Date.parse(x.now);
  if (Date.parse(row.issued_at) > now) return refuse("grant_not_yet_valid");
  if (row.expires_at && Date.parse(row.expires_at) <= now) return refuse("grant_expired");
  if (x.chain.includes(d.ai_id)) return refuse("already_on_chain");
  if (x.hop > row.max_hops) return refuse("hop_limit");
  if (x.handovers_today.count >= row.handovers_per_day) return refuse("daily_limit");
  if (x.host_run === "none") return refuse("host_cannot_run");
  return {
    ok: true,
    run: {
      mode: x.host_run,
      permission_mode: row.permission_mode,
      auto_approval: false,
      confined_to: "own_folder",
      extra_reads: [...row.extra_reads],
    },
    max_hops: row.max_hops,
    handovers_per_day: row.handovers_per_day,
    grant_id: row.grant_id,
    team_id: row.team_id,
  };
}
