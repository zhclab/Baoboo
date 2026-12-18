// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { HANDLE_RE, IdSchema, TimestampSchema } from "../common.js";
import { BindingHostSchema } from "./host.js";
import { SESSION_LIMITS } from "./constants.js";
import { AUDIENCE_LIMITS, audienceRowSchema } from "./audience.js";
import {
  BudgetPresetSchema,
  GrantLevelSchema,
  budgetRank,
  levelRank,
  type BudgetPreset,
  type GrantLevel,
} from "./levels.js";

export const GRANT_DOC_VERSION = 2 as const;
export const GRANT_DOMAIN = "baoboo-grants" as const;
export const GRANT_SIGNING_PREFIX = `${GRANT_DOMAIN}/v1\n`;

export const GrantTimestampSchema = TimestampSchema.refine(
  (s) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s,
  "not an exact UTC calendar date",
);

export const GRANT_LIMITS = {
  grants_max: SESSION_LIMITS.roster_max_actors,
  approvers_max: 8,
  name_max: 64,
  project_dir_max: SESSION_LIMITS.workdir_max,
  native_session_id_max: 200,
  doc_max_bytes: 512 * 1024,
} as const;


function isWellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}
function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}
const INVISIBLE_IN_NAME = /[\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

const cleanText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => isWellFormed(s) && !hasControl(s), "control characters or a lone surrogate");

export const GrantNameSchema = cleanText(GRANT_LIMITS.name_max).refine(
  (s) => s === s.normalize("NFKC") && !INVISIBLE_IN_NAME.test(s) && s === s.trim(),
  "expected an NFKC name without invisible characters or outer spaces",
);

export const GrantProjectDirSchema = cleanText(GRANT_LIMITS.project_dir_max).refine(
  (s) =>
    s.startsWith("/") &&
    s.length > 1 &&
    !s.endsWith("/") &&
    s
      .slice(1)
      .split("/")
      .every((seg) => seg !== "" && seg !== "." && seg !== ".."),
  "expected an absolute, resolved path",
);

const B64URL_32_BYTES = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const B64URL_64_BYTES = /^[A-Za-z0-9_-]{85}[AQgw]$/;
const B64URL_65_BYTES = /^[A-Za-z0-9_-]{86}[AEIMQUYcgkosw048]$/;
const KEY_ID_RE = /^[0-9a-f]{32}$/;


export const APPROVER_ALGS = ["ed25519", "p256"] as const;
export const ApproverAlgSchema = z.enum(APPROVER_ALGS);
export type ApproverAlg = z.infer<typeof ApproverAlgSchema>;

export const APPROVER_KINDS = ["local_helper", "local_file", "remote_device"] as const;
export const ApproverKindSchema = z.enum(APPROVER_KINDS);

export const ApproverKeySchema = z
  .strictObject({
    key_id: z.string().regex(KEY_ID_RE),
    alg: ApproverAlgSchema,
    public_key: z.string(),
    kind: ApproverKindSchema,
    added_epoch: z.int().min(1),
  })
  .refine(
    (k) => (k.alg === "ed25519" ? B64URL_32_BYTES : B64URL_65_BYTES).test(k.public_key),
    "public_key has the wrong length for its algorithm",
  );
export type ApproverKey = z.infer<typeof ApproverKeySchema>;


export const GrantSourceSchema = z.strictObject({
  host: BindingHostSchema,
  native_session_id: z
    .string()
    .regex(/^[\x21-\x7e]+$/)
    .max(GRANT_LIMITS.native_session_id_max),
  project_dir: GrantProjectDirSchema,
});
export type GrantSource = z.infer<typeof GrantSourceSchema>;

export const AudienceRowSchema = audienceRowSchema({
  name: GrantNameSchema,
  projectDir: GrantProjectDirSchema,
  sessionId: GrantSourceSchema.shape.native_session_id,
  timestamp: GrantTimestampSchema,
});
export type AudienceRow = z.infer<typeof AudienceRowSchema>;

export const GrantSchema = z
  .strictObject({
    grant_id: IdSchema,
    rev: z.int().min(1),
    grantee: IdSchema,
    grantee_baoboo_id: z.string().regex(HANDLE_RE),
    grantee_name: GrantNameSchema,
    conversation_id: IdSchema.optional(),
    project_dir: GrantProjectDirSchema,
    level: GrantLevelSchema,
    tool_network: z.boolean(),
    budget: BudgetPresetSchema,
    issued_at: GrantTimestampSchema,
    expires_at: GrantTimestampSchema.optional(),
    issued_epoch: z.int().min(1),
  })
  .superRefine((g, ctx) => {
    if (g.tool_network && g.level !== "sandbox")
      ctx.addIssue({
        code: "custom",
        path: ["tool_network"],
        message: "only at the sandbox level",
      });
    if (g.expires_at !== undefined && Date.parse(g.expires_at) <= Date.parse(g.issued_at))
      ctx.addIssue({ code: "custom", path: ["expires_at"], message: "not after issued_at" });
  });
export type Grant = z.infer<typeof GrantSchema>;


export const OWNER_ROW_KINDS = ["owner_session", "owner_unconfined", "owner_devices"] as const;
export const OwnerRowKindSchema = z.enum(OWNER_ROW_KINDS);
export type OwnerRowKind = z.infer<typeof OwnerRowKindSchema>;

const ownerRowBase = {
  rev: z.int().min(1),
  issued_at: GrantTimestampSchema,
  issued_epoch: z.int().min(1),
};
export const OWNER_DEVICES_MAX = 8;

export const OwnerDeviceSchema = z.strictObject({
  key_id: z.string().regex(KEY_ID_RE),
  alg: z.literal("ed25519"),
  public_key: z.string().regex(B64URL_32_BYTES),
  name: GrantNameSchema,
  added_epoch: z.int().min(1),
});
export type OwnerDevice = z.infer<typeof OwnerDeviceSchema>;

export const OwnerRowSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("owner_session"),
    ...ownerRowBase,
    project_dir: GrantProjectDirSchema,
  }),
  z.strictObject({ kind: z.literal("owner_unconfined"), ...ownerRowBase }),
  z.strictObject({
    kind: z.literal("owner_devices"),
    ...ownerRowBase,
    devices: z.array(OwnerDeviceSchema).min(1).max(OWNER_DEVICES_MAX),
  }),
]);
export type OwnerRow = z.infer<typeof OwnerRowSchema>;

const scopeKey = (g: Pick<Grant, "grantee" | "conversation_id">): string =>
  `${g.grantee}|${g.conversation_id ?? ""}`;

export const GrantDocumentSchema = z
  .strictObject({
    v: z.union([z.literal(1), z.literal(GRANT_DOC_VERSION)]),
    ai_id: IdSchema,
    device_id: IdSchema,
    owner_id: IdSchema,
    epoch: z.int().min(1),
    share_epoch: z.int().min(1),
    folded_rev_seq: z.int().min(0),
    issued_at: GrantTimestampSchema,
    source: GrantSourceSchema.optional(),
    start_over: z.literal(true).optional(),
    approvers: z.array(ApproverKeySchema).min(1).max(GRANT_LIMITS.approvers_max),
    grants: z.array(GrantSchema).max(GRANT_LIMITS.grants_max),
    owner_rows: z.array(OwnerRowSchema).max(OWNER_ROW_KINDS.length).optional(),
    audiences: z.array(AudienceRowSchema).max(AUDIENCE_LIMITS.rows_max).optional(),
  })
  .superRefine((d, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (d.share_epoch > d.epoch) issue(["share_epoch"], "above epoch");
    const keys = new Set<string>();
    d.approvers.forEach((k, i) => {
      if (keys.has(k.key_id)) issue(["approvers", i, "key_id"], "listed twice");
      keys.add(k.key_id);
      if (k.added_epoch > d.epoch) issue(["approvers", i, "added_epoch"], "above epoch");
    });
    const ids = new Set<string>();
    const scopes = new Set<string>();
    d.grants.forEach((g, i) => {
      if (ids.has(g.grant_id)) issue(["grants", i, "grant_id"], "listed twice");
      ids.add(g.grant_id);
      if (scopes.has(scopeKey(g))) issue(["grants", i], "a second grant for the same scope");
      scopes.add(scopeKey(g));
      if (g.issued_epoch > d.epoch) issue(["grants", i, "issued_epoch"], "above epoch");
      if (d.source && g.project_dir !== d.source.project_dir)
        issue(["grants", i, "project_dir"], "not the shared session's project");
    });
    if (d.owner_rows?.length === 0) issue(["owner_rows"], "empty: leave the field out");
    const kinds = new Set<string>();
    (d.owner_rows ?? []).forEach((r, i) => {
      if (kinds.has(r.kind)) issue(["owner_rows", i, "kind"], "listed twice");
      kinds.add(r.kind);
      if (r.issued_epoch > d.epoch) issue(["owner_rows", i, "issued_epoch"], "above epoch");
      if (r.kind === "owner_session" && (!d.source || r.project_dir !== d.source.project_dir))
        issue(["owner_rows", i, "project_dir"], "not the shared session's project");
      if (r.kind === "owner_devices") {
        if (d.v < 2) issue(["owner_rows", i, "kind"], "only in version 2");
        r.devices.forEach((k, j) => {
          if (j > 0 && r.devices[j - 1]!.key_id >= k.key_id)
            issue(
              ["owner_rows", i, "devices", j, "key_id"],
              "not sorted by key_id, or listed twice",
            );
          if (k.added_epoch > d.epoch)
            issue(["owner_rows", i, "devices", j, "added_epoch"], "above epoch");
          if (d.approvers.some((a) => a.key_id === k.key_id))
            issue(
              ["owner_rows", i, "devices", j, "key_id"],
              "an approval key is never a device key",
            );
        });
      }
    });
    if (d.audiences !== undefined) {
      if (d.v !== GRANT_DOC_VERSION) issue(["audiences"], "only in version 2");
      if (d.audiences.length === 0) issue(["audiences"], "empty: leave the field out");
      const rowIds = new Set<string>();
      const rowScopes = new Set<string>();
      d.audiences.forEach((r, i) => {
        if (rowIds.has(r.audience_id)) issue(["audiences", i, "audience_id"], "listed twice");
        rowIds.add(r.audience_id);
        const scope = r.kind === "group" ? r.conversation_id : "friends";
        if (rowScopes.has(scope)) issue(["audiences", i], "a second row for the same audience");
        rowScopes.add(scope);
        if (r.issued_epoch > d.epoch) issue(["audiences", i, "issued_epoch"], "above epoch");
        if (
          !d.source ||
          r.host !== d.source.host ||
          r.native_session_id !== d.source.native_session_id ||
          r.project_dir !== d.source.project_dir
        )
          issue(["audiences", i], "not the shared session");
        r.excluded.forEach((p, j) => {
          if (j > 0 && r.excluded[j - 1]!.actor_id >= p.actor_id)
            issue(["audiences", i, "excluded", j], "not sorted by actor_id");
        });
      });
    }
  });
export type GrantDocument = z.infer<typeof GrantDocumentSchema>;


type CanonicalValue =
  string | number | boolean | CanonicalValue[] | { [key: string]: CanonicalValue | undefined };

export function canonicalGrantJson(value: CanonicalValue): string {
  if (typeof value === "string") {
    if (!isWellFormed(value) || hasControl(value))
      throw new TypeError("canonical JSON: control character or lone surrogate in a string");
    return `"${value.replace(/[\\"]/g, "\\$&")}"`;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError("canonical JSON: only non-negative safe integers");
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(canonicalGrantJson).join(",")}]`;
  if (value === null || typeof value !== "object")
    throw new TypeError("canonical JSON: unsupported value");
  const out: string[] = [];
  for (const key of Object.keys(value).sort()) {
    const v = value[key];
    if (v === undefined) continue;
    if (!/^[a-z0-9_]+$/.test(key)) throw new TypeError(`canonical JSON: bad key ${key}`);
    out.push(`"${key}":${canonicalGrantJson(v)}`);
  }
  return `{${out.join(",")}}`;
}

const byString = <T>(key: (x: T) => string) => {
  return (a: T, b: T): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
};

export function canonicalGrantDocument(doc: GrantDocument): string {
  doc = GrantDocumentSchema.parse(doc);
  return canonicalGrantJson({
    ...doc,
    approvers: [...doc.approvers].sort(byString((k) => k.key_id)),
    grants: [...doc.grants].sort(byString((g) => g.grant_id)),
    owner_rows: doc.owner_rows && [...doc.owner_rows].sort(byString((r) => r.kind)),
    audiences: doc.audiences && [...doc.audiences].sort(byString((r) => r.audience_id)),
  });
}

export function grantSigningInput(canonical: string): string {
  return GRANT_SIGNING_PREFIX + canonical;
}
export function grantSigningBytes(canonical: string): Uint8Array {
  return new TextEncoder().encode(grantSigningInput(canonical));
}


export const GrantSignatureSchema = z.strictObject({
  key_id: z.string().regex(KEY_ID_RE),
  alg: ApproverAlgSchema,
  sig: z.string().regex(B64URL_64_BYTES),
});
export type GrantSignature = z.infer<typeof GrantSignatureSchema>;

export const SignedGrantDocumentSchema = z.strictObject({
  doc: z.string().min(2),
  sig: GrantSignatureSchema,
});
export type SignedGrantDocument = z.infer<typeof SignedGrantDocumentSchema>;

export const GRANT_PARSE_FAILURES = [
  "malformed",
  "unsupported_version",
  "invalid",
  "not_canonical",
] as const;
export type GrantParseFailure = (typeof GRANT_PARSE_FAILURES)[number];

export type GrantParseResult =
  | { ok: true; document: GrantDocument; canonical: string; signature: GrantSignature }
  | { ok: false; reason: GrantParseFailure; version?: number; issues?: string[] };

function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

export function parseSignedGrantDocument(raw: unknown): GrantParseResult {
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
  if (utf8Length(env.data.doc) > GRANT_LIMITS.doc_max_bytes)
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
  if (v > GRANT_DOC_VERSION) return { ok: false, reason: "unsupported_version", version: v };
  const doc = GrantDocumentSchema.safeParse(inner);
  if (!doc.success)
    return {
      ok: false,
      reason: "invalid",
      version: v,
      issues: doc.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    };
  if (canonicalGrantDocument(doc.data) !== env.data.doc)
    return { ok: false, reason: "not_canonical", version: v };
  return { ok: true, document: doc.data, canonical: env.data.doc, signature: env.data.sig };
}

export function selectGrantSigner(
  signature: GrantSignature,
  trusted: readonly ApproverKey[],
): { ok: true; key: ApproverKey } | { ok: false; reason: "unknown_signer" | "alg_mismatch" } {
  const key = trusted.find((k) => k.key_id === signature.key_id);
  if (!key) return { ok: false, reason: "unknown_signer" };
  if (key.alg !== signature.alg) return { ok: false, reason: "alg_mismatch" };
  return { ok: true, key };
}


const GRANT_FIELDS = [
  "grantee",
  "grantee_baoboo_id",
  "grantee_name",
  "conversation_id",
  "project_dir",
  "level",
  "tool_network",
  "budget",
  "issued_at",
  "expires_at",
] as const;
export type GrantField = (typeof GRANT_FIELDS)[number];

const sameApprover = (a: ApproverKey, b: ApproverKey): boolean =>
  a.key_id === b.key_id &&
  a.alg === b.alg &&
  a.public_key === b.public_key &&
  a.kind === b.kind &&
  a.added_epoch === b.added_epoch;

export function changedGrantFields(before: Grant, after: Grant): GrantField[] {
  return GRANT_FIELDS.filter((f) => before[f] !== after[f]);
}

export function wideningGrantFields(before: Grant, after: Grant): GrantField[] {
  const out: GrantField[] = [];
  for (const f of changedGrantFields(before, after)) {
    if (f === "level") {
      if (levelRank(after.level) > levelRank(before.level)) out.push(f);
    } else if (f === "budget") {
      if (budgetRank(after.budget) > budgetRank(before.budget)) out.push(f);
    } else if (f === "tool_network") {
      if (after.tool_network) out.push(f);
    } else if (f === "conversation_id") {
      if (before.conversation_id !== undefined) out.push(f);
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

export const GRANT_SUCCESSOR_VIOLATIONS = [
  "first_epoch_not_1",
  "epoch_not_next",
  "identity_changed",
  "share_epoch",
  "folded_rev_seq_lower",
  "approver_altered",
  "approver_added_epoch",
  "grant_rev",
  "grant_issued_epoch",
  "grant_grantee_changed",
  "owner_row_rev",
  "owner_row_issued_epoch",
  "version_lowered",
  "audience_rev",
  "audience_issued_epoch",
  "audience_altered",
  "owner_device_added_epoch",
] as const;
export type GrantSuccessorViolation = (typeof GRANT_SUCCESSOR_VIOLATIONS)[number];

export function checkGrantSuccessor(
  prev: GrantDocument | undefined,
  next: GrantDocument,
): GrantSuccessorViolation[] {
  const out = new Set<GrantSuccessorViolation>();
  if (!prev) {
    if (next.epoch !== 1) out.add("first_epoch_not_1");
    if (next.share_epoch !== 1) out.add("share_epoch");
    if (next.approvers.some((k) => k.added_epoch !== 1)) out.add("approver_added_epoch");
    for (const g of next.grants) {
      if (g.rev !== 1) out.add("grant_rev");
      if (g.issued_epoch !== 1) out.add("grant_issued_epoch");
    }
    for (const r of next.owner_rows ?? []) {
      if (r.rev !== 1) out.add("owner_row_rev");
      if (r.issued_epoch !== 1) out.add("owner_row_issued_epoch");
      if (r.kind === "owner_devices" && r.devices.some((k) => k.added_epoch !== 1))
        out.add("owner_device_added_epoch");
    }
    for (const r of next.audiences ?? []) {
      if (r.rev !== 1) out.add("audience_rev");
      if (r.issued_epoch !== 1) out.add("audience_issued_epoch");
    }
    return [...out];
  }
  if (next.v < prev.v) out.add("version_lowered");
  if (next.epoch !== prev.epoch + 1) out.add("epoch_not_next");
  if (
    next.ai_id !== prev.ai_id ||
    next.device_id !== prev.device_id ||
    next.owner_id !== prev.owner_id
  )
    out.add("identity_changed");
  if (next.share_epoch !== prev.share_epoch && next.share_epoch !== next.epoch)
    out.add("share_epoch");
  if (
    next.source &&
    (!prev.source || !sameSource(prev.source, next.source)) &&
    next.share_epoch !== next.epoch
  )
    out.add("share_epoch");
  if (next.folded_rev_seq < prev.folded_rev_seq) out.add("folded_rev_seq_lower");
  const oldKeys = new Map(prev.approvers.map((k) => [k.key_id, k]));
  for (const k of next.approvers) {
    const old = oldKeys.get(k.key_id);
    if (old ? !sameApprover(old, k) : false) out.add("approver_altered");
    if (!old && k.added_epoch !== next.epoch) out.add("approver_added_epoch");
  }
  const oldGrants = new Map(prev.grants.map((g) => [g.grant_id, g]));
  for (const g of next.grants) {
    const old = oldGrants.get(g.grant_id);
    if (!old) {
      if (g.rev !== 1) out.add("grant_rev");
      if (g.issued_epoch !== next.epoch) out.add("grant_issued_epoch");
    } else if (changedGrantFields(old, g).length === 0) {
      if (g.rev !== old.rev) out.add("grant_rev");
      if (g.issued_epoch !== old.issued_epoch) out.add("grant_issued_epoch");
    } else {
      if (g.grantee !== old.grantee) out.add("grant_grantee_changed");
      if (g.rev !== old.rev + 1) out.add("grant_rev");
      if (g.issued_epoch !== next.epoch) out.add("grant_issued_epoch");
    }
  }
  const oldRows = new Map((prev.owner_rows ?? []).map((r) => [r.kind, r]));
  for (const r of next.owner_rows ?? []) {
    const old = oldRows.get(r.kind);
    if (!old) {
      if (r.rev !== 1) out.add("owner_row_rev");
      if (r.issued_epoch !== next.epoch) out.add("owner_row_issued_epoch");
    } else if (sameOwnerRow(old, r)) {
      if (r.rev !== old.rev) out.add("owner_row_rev");
      if (r.issued_epoch !== old.issued_epoch) out.add("owner_row_issued_epoch");
    } else {
      if (r.rev !== old.rev + 1) out.add("owner_row_rev");
      if (r.issued_epoch !== next.epoch) out.add("owner_row_issued_epoch");
    }
    if (r.kind === "owner_devices") {
      const before = new Map(
        (old?.kind === "owner_devices" ? old.devices : []).map((k) => [k.key_id, k]),
      );
      for (const k of r.devices) {
        const was = before.get(k.key_id);
        if (was ? canonicalGrantJson(was) !== canonicalGrantJson(k) : k.added_epoch !== next.epoch)
          out.add("owner_device_added_epoch");
      }
    }
  }
  const oldAudiences = new Map((prev.audiences ?? []).map((r) => [r.audience_id, r]));
  for (const r of next.audiences ?? []) {
    const old = oldAudiences.get(r.audience_id);
    if (!old) {
      if (r.rev !== 1) out.add("audience_rev");
      if (r.issued_epoch !== next.epoch) out.add("audience_issued_epoch");
    } else if (audienceText(old) === audienceText(r)) {
      if (r.rev !== old.rev) out.add("audience_rev");
      if (r.issued_epoch !== old.issued_epoch) out.add("audience_issued_epoch");
    } else {
      if (audienceText({ ...old, excluded: [] }) !== audienceText({ ...r, excluded: [] }))
        out.add("audience_altered");
      if (r.rev !== old.rev + 1) out.add("audience_rev");
      if (r.issued_epoch !== next.epoch) out.add("audience_issued_epoch");
    }
  }
  return [...out];
}

function audienceText(r: AudienceRow): string {
  const { rev: _rev, issued_epoch: _epoch, issued_at: _at, ...rest } = r;
  void _rev;
  void _epoch;
  void _at;
  return canonicalGrantJson(rest as never);
}

function sameOwnerRow(a: OwnerRow, b: OwnerRow): boolean {
  return (
    a.kind === b.kind &&
    a.issued_at === b.issued_at &&
    (a.kind === "owner_session" ? a.project_dir : "") ===
      (b.kind === "owner_session" ? b.project_dir : "") &&
    (a.kind === "owner_devices" ? canonicalGrantJson(a.devices) : "") ===
      (b.kind === "owner_devices" ? canonicalGrantJson(b.devices) : "")
  );
}

export type GrantDocumentChange =
  | { kind: "share_started"; to: GrantSource }
  | { kind: "share_ended"; from: GrantSource }
  | { kind: "source_changed"; from: GrantSource; to: GrantSource }
  | { kind: "grant_added"; grant: Grant }
  | { kind: "grant_removed"; grant: Grant }
  | {
      kind: "grant_changed";
      before: Grant;
      after: Grant;
      fields: GrantField[];
      widening: GrantField[];
    }
  | { kind: "approver_added"; approver: ApproverKey }
  | { kind: "approver_removed"; approver: ApproverKey }
  | { kind: "owner_row_added"; row: OwnerRow }
  | { kind: "owner_row_removed"; row: OwnerRow }
  | { kind: "owner_row_changed"; before: OwnerRow; after: OwnerRow; widening: boolean }
  | { kind: "audience_added"; row: AudienceRow }
  | { kind: "audience_removed"; row: AudienceRow }
  | { kind: "audience_changed"; before: AudienceRow; after: AudienceRow; widening: boolean };

const sameSource = (a: GrantSource, b: GrantSource): boolean =>
  a.host === b.host &&
  a.native_session_id === b.native_session_id &&
  a.project_dir === b.project_dir;

export function describeGrantChanges(
  prev: GrantDocument | undefined,
  next: GrantDocument,
): GrantDocumentChange[] {
  const out: GrantDocumentChange[] = [];
  const a = prev?.source;
  const b = next.source;
  if (!a && b) out.push({ kind: "share_started", to: b });
  else if (a && !b) out.push({ kind: "share_ended", from: a });
  else if (a && b && !sameSource(a, b)) out.push({ kind: "source_changed", from: a, to: b });
  const before = new Map((prev?.grants ?? []).map((g) => [g.grant_id, g]));
  const after = new Map(next.grants.map((g) => [g.grant_id, g]));
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const x = before.get(id);
    const y = after.get(id);
    if (!x && y) out.push({ kind: "grant_added", grant: y });
    else if (x && !y) out.push({ kind: "grant_removed", grant: x });
    else if (x && y) {
      const fields = changedGrantFields(x, y);
      if (fields.length > 0)
        out.push({
          kind: "grant_changed",
          before: x,
          after: y,
          fields,
          widening: wideningGrantFields(x, y),
        });
    }
  }
  const keysBefore = new Map((prev?.approvers ?? []).map((k) => [k.key_id, k]));
  const keysAfter = new Map(next.approvers.map((k) => [k.key_id, k]));
  for (const id of [...new Set([...keysBefore.keys(), ...keysAfter.keys()])].sort()) {
    const x = keysBefore.get(id);
    const y = keysAfter.get(id);
    if (!x && y) out.push({ kind: "approver_added", approver: y });
    else if (x && !y) out.push({ kind: "approver_removed", approver: x });
  }
  const rowsBefore = new Map((prev?.owner_rows ?? []).map((r) => [r.kind, r]));
  const rowsAfter = new Map((next.owner_rows ?? []).map((r) => [r.kind, r]));
  for (const k of OWNER_ROW_KINDS) {
    const x = rowsBefore.get(k);
    const y = rowsAfter.get(k);
    if (!x && y) out.push({ kind: "owner_row_added", row: y });
    else if (x && !y) out.push({ kind: "owner_row_removed", row: x });
    else if (x && y && !sameOwnerRow(x, y)) {
      const moved =
        x.kind === "owner_session" && y.kind === "owner_session" && x.project_dir !== y.project_dir;
      const sooner = Date.parse(y.issued_at) < Date.parse(x.issued_at);
      const had = new Set(x.kind === "owner_devices" ? x.devices.map((d) => d.key_id) : []);
      const newDevice = y.kind === "owner_devices" && y.devices.some((d) => !had.has(d.key_id));
      out.push({
        kind: "owner_row_changed",
        before: x,
        after: y,
        widening: moved || sooner || newDevice,
      });
    }
  }
  const audBefore = new Map((prev?.audiences ?? []).map((r) => [r.audience_id, r]));
  const audAfter = new Map((next.audiences ?? []).map((r) => [r.audience_id, r]));
  for (const id of [...new Set([...audBefore.keys(), ...audAfter.keys()])].sort()) {
    const x = audBefore.get(id);
    const y = audAfter.get(id);
    if (!x && y) out.push({ kind: "audience_added", row: y });
    else if (x && !y) out.push({ kind: "audience_removed", row: x });
    else if (x && y && audienceText(x) !== audienceText(y)) {
      const kept = new Set(y.excluded.map((p) => p.actor_id));
      out.push({
        kind: "audience_changed",
        before: x,
        after: y,
        widening: x.excluded.some((p) => !kept.has(p.actor_id)),
      });
    }
  }
  return out;
}


export const GrantAnchorSchema = z.strictObject({
  epoch: z.int().min(1),
  doc_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  rev_seq: z.int().min(0),
});
export type GrantAnchor = z.infer<typeof GrantAnchorSchema>;

export const GRANT_STORE_STATES = ["ok", "missing", "damaged", "rolled_back"] as const;
export type GrantStoreState = (typeof GRANT_STORE_STATES)[number];

export function grantStoreState(x: {
  doc: { epoch: number; sha256: string } | undefined;
  log_seq: number;
  anchors: readonly GrantAnchor[];
}): GrantStoreState {
  if (x.anchors.length === 0) return x.doc ? "damaged" : "missing";
  if (!x.doc) return "rolled_back";
  const top = Math.max(...x.anchors.map((a) => a.epoch));
  const hashes = new Set(x.anchors.filter((a) => a.epoch === top).map((a) => a.doc_sha256));
  if (hashes.size !== 1) return "damaged";
  if (x.doc.epoch < top) return "rolled_back";
  if (x.doc.epoch > top || !hashes.has(x.doc.sha256)) return "damaged";
  if (x.log_seq < Math.max(...x.anchors.map((a) => a.rev_seq))) return "rolled_back";
  return "ok";
}


export const GRANT_DOCUMENT_WRITE_ORDER = [
  "write_and_fsync_grants_next_json",
  "raise_every_anchor_to_epoch_and_hash",
  "rename_grants_next_json_to_grants_json",
  "fsync_directory",
] as const;
export const REVOCATION_LOG_WRITE_ORDER = [
  "write_and_fsync_revocations_next_json",
  "raise_every_anchor_rev_seq",
  "rename_revocations_next_json_to_revocations_json",
  "fsync_directory",
] as const;

export interface GrantStoreFiles {
  doc: { epoch: number; sha256: string } | undefined;
  next_doc?: { epoch: number; sha256: string; verified: boolean };
  log_seq: number;
  next_log?: { seq: number; verified: boolean; extends_current: boolean };
  anchors: readonly GrantAnchor[];
}

export interface GrantStoreRecovery {
  finalize_doc: boolean;
  discard_next_doc: boolean;
  finalize_log: boolean;
  discard_next_log: boolean;
  state: GrantStoreState;
  anchor?: GrantAnchor;
}

export function planGrantStoreRecovery(x: GrantStoreFiles): GrantStoreRecovery {
  const topEpoch = x.anchors.length ? Math.max(...x.anchors.map((a) => a.epoch)) : 0;
  const topHashes = new Set(x.anchors.filter((a) => a.epoch === topEpoch).map((a) => a.doc_sha256));
  const topRevSeq = x.anchors.length ? Math.max(...x.anchors.map((a) => a.rev_seq)) : 0;

  const nd = x.next_doc;
  const finalize_doc =
    !!nd &&
    nd.verified &&
    topHashes.size === 1 &&
    nd.epoch === topEpoch &&
    topHashes.has(nd.sha256) &&
    (!x.doc || x.doc.epoch < nd.epoch);
  const doc = finalize_doc ? { epoch: nd.epoch, sha256: nd.sha256 } : x.doc;

  const nl = x.next_log;
  const finalize_log =
    !!nl && nl.verified && nl.extends_current && nl.seq > x.log_seq && nl.seq >= topRevSeq;
  const log_seq = finalize_log ? nl.seq : x.log_seq;
  const anchors = x.anchors.map((a) => ({ ...a, rev_seq: Math.max(a.rev_seq, log_seq) }));
  const state = grantStoreState({ doc, log_seq, anchors: finalize_log ? anchors : x.anchors });
  return {
    finalize_doc,
    discard_next_doc: !!nd && !finalize_doc,
    finalize_log,
    discard_next_log: !!nl && !finalize_log,
    state,
    ...(state === "ok" && doc
      ? {
          anchor: {
            epoch: doc.epoch,
            doc_sha256: doc.sha256,
            rev_seq: Math.max(topRevSeq, log_seq),
          },
        }
      : {}),
  };
}

export type { BudgetPreset, GrantLevel };


export const OWNER_ROW_REFUSALS = [
  "invalid_context",
  "grant_store_unavailable",
  "sharing_stopped",
  "not_the_owner",
  "relayed",
  "no_source",
  "not_the_source",
  "row_off",
] as const;
export type OwnerRowRefusal = (typeof OWNER_ROW_REFUSALS)[number];

function rowsOfDocument(doc: GrantDocument, rows: readonly OwnerRow[]): boolean {
  const signed = new Set((doc.owner_rows ?? []).map((r) => canonicalGrantJson(r)));
  return rows.every((r) => signed.has(canonicalGrantJson(r)));
}

export const OwnerSessionContextSchema = z
  .strictObject({
    document: GrantDocumentSchema,
    owner_rows: z.array(OwnerRowSchema).max(OWNER_ROW_KINDS.length),
    store_state: z.enum(GRANT_STORE_STATES),
    sharing: z.boolean(),
    sender: z.strictObject({ id: IdSchema, type: z.enum(["human", "agent"]) }),
    origin_human_id: IdSchema.optional(),
    target: GrantSourceSchema,
  })
  .refine((x) => rowsOfDocument(x.document, x.owner_rows), "owner_rows not in the signed document");

export function resolveOwnerSessionRow(
  raw: unknown,
): { ok: true; row: OwnerRow } | { ok: false; reason: OwnerRowRefusal } {
  const p = OwnerSessionContextSchema.safeParse(raw);
  if (!p.success) return { ok: false, reason: "invalid_context" };
  const x = p.data;
  if (x.store_state !== "ok") return { ok: false, reason: "grant_store_unavailable" };
  if (!x.sharing) return { ok: false, reason: "sharing_stopped" };
  if (x.sender.type !== "human" || x.sender.id !== x.document.owner_id)
    return { ok: false, reason: "not_the_owner" };
  if (x.origin_human_id !== undefined && x.origin_human_id !== x.sender.id)
    return { ok: false, reason: "relayed" };
  const src = x.document.source;
  if (!src) return { ok: false, reason: "no_source" };
  if (!sameSource(src, x.target)) return { ok: false, reason: "not_the_source" };
  const row = x.owner_rows.find((r) => r.kind === "owner_session");
  if (row?.kind !== "owner_session" || row.project_dir !== src.project_dir)
    return { ok: false, reason: "row_off" };
  return { ok: true, row };
}

export function ownerUnconfinedAllowed(x: {
  store_state: GrantStoreState;
  document: GrantDocument;
  owner_rows: readonly OwnerRow[];
}): boolean {
  return (
    x.store_state === "ok" &&
    rowsOfDocument(x.document, x.owner_rows) &&
    x.owner_rows.some((r) => r.kind === "owner_unconfined")
  );
}
