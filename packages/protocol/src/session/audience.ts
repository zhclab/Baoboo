// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { HANDLE_RE, IdSchema } from "../common.js";
import { BindingHostSchema } from "./host.js";
import { reachesThisAi } from "./addressing.js";
export * from "./addressing.js";

export const AUDIENCE_CAPABILITY = "grants.audience.v1" as const;

export const AUDIENCE_LIMITS = {
  rows_max: 200,
  excluded_max: 500,
  window_groups_max: 20,
  not_now_ms: 86_400_000,
  held_mentions_max: 20,
  held_mentions_ms: 86_400_000,
} as const;

export const AUDIENCE_KINDS = ["group", "friends"] as const;
export type AudienceKind = (typeof AUDIENCE_KINDS)[number];

export const ExcludedPersonSchema = z.strictObject({
  actor_id: IdSchema,
  baoboo_id: z.string().regex(HANDLE_RE),
});
export type ExcludedPerson = z.infer<typeof ExcludedPersonSchema>;

export function audienceRowSchema<
  N extends z.ZodType<string>,
  P extends z.ZodType<string>,
  S extends z.ZodType<string>,
  T extends z.ZodType<string>,
>(f: { name: N; projectDir: P; sessionId: S; timestamp: T }) {
  const base = {
    audience_id: IdSchema,
    rev: z.int().min(1),
    level: z.literal("ask"),
    host: BindingHostSchema,
    native_session_id: f.sessionId,
    project_dir: f.projectDir,
    excluded: z.array(ExcludedPersonSchema).max(AUDIENCE_LIMITS.excluded_max),
    issued_at: f.timestamp,
    issued_epoch: z.int().min(1),
  };
  return z.discriminatedUnion("kind", [
    z.strictObject({
      ...base,
      kind: z.literal("group"),
      conversation_id: IdSchema,
      shown_name: f.name,
    }),
    z.strictObject({ ...base, kind: z.literal("friends") }),
  ]);
}

export interface AudienceRowView {
  audience_id: string;
  rev: number;
  kind: AudienceKind;
  level: "ask";
  host: string;
  native_session_id: string;
  project_dir: string;
  conversation_id?: string | undefined;
  excluded: ReadonlyArray<{ actor_id: string }>;
}

/* eslint-disable no-control-regex */
const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-control-regex */
const GROUP_NAME_MAX = 64;

export function sanitizeGroupName(raw: unknown): string {
  let t = cutToUnits(
    [...(typeof raw === "string" ? raw : "")].slice(0, NAME_INPUT_MAX).join(""),
    Infinity,
  )
    .replace(/[\ud800-\udfff]/gu, " ")
    .normalize("NFKC")
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 3 && t.length > GROUP_NAME_MAX; i++)
    t = cutToUnits(t, GROUP_NAME_MAX).normalize("NFKC").trim();
  return t.length > 0 && t.length <= GROUP_NAME_MAX ? t : "Unnamed group";
}

export function cutToUnits(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  for (const c of s) {
    if (out.length + c.length > max) break;
    out += c;
  }
  return out.trim();
}
export const NAME_INPUT_MAX = 1024;

export const AudienceAttestationSchema = z.strictObject({
  sender_relation: z.string().min(1).max(40),
  group_ask: z
    .strictObject({
      conversation_id: IdSchema,
      sender_id: IdSchema,
      member_now: z.boolean(),
      origin_human_id: IdSchema.optional(),
      origin_member_now: z.boolean().optional(),
    })
    .optional(),
  origin_relation: z.string().min(1).max(40).optional(),
  local_sibling: z.boolean().optional(),
  origin_is_owner: z.boolean().optional(),
  mentions_this_ai: z.boolean(),
  mention_all: z.boolean().optional(),
  default_responder: z.boolean(),
  group_stopped: z.boolean().optional(),
  link_confirm_each: z.boolean().optional(),
  origin_link_confirm_each: z.boolean().optional(),
  host: z.string().min(1).max(40),
  native_session_id: z.string().min(1).max(200),
});
export type AudienceAttestation = z.infer<typeof AudienceAttestationSchema>;

export function addressedHere(
  a: AudienceAttestation,
  conversationType: "dm" | "group",
  senderType: "human" | "agent",
): boolean {
  return reachesThisAi({
    conversation_type: conversationType,
    sender_is_ai: senderType !== "human",
    names_this_ai: a.mentions_this_ai,
    mention_all: a.mention_all === true,
    default_ai: a.default_responder,
  });
}

export type AudienceDecision =
  | { ok: true; row?: AudienceRowView; via: "row" | "person" | "owner" }
  | { ok: false; reason: "no_row" | "refused" };

function resolveCarried(x: {
  rows: readonly AudienceRowView[];
  sender: { id: string; type: "human" | "agent" };
  origin_human_id?: string | undefined;
  origin_person?: "admitted" | "refused" | "none" | undefined;
  conversation_id: string;
  conversation_type: "dm" | "group";
  project_dir: string;
  attestation: AudienceAttestation;
}): AudienceDecision {
  const refused: AudienceDecision = { ok: false, reason: "refused" };
  const a = x.attestation;
  const origin = x.origin_human_id;
  const group = x.conversation_type === "group";
  if (!origin || origin === x.sender.id) return refused;
  if (!addressedHere(a, x.conversation_type, "agent")) return refused;
  const stated =
    group &&
    a.group_ask?.conversation_id === x.conversation_id &&
    a.group_ask.sender_id === x.sender.id
      ? a.group_ask
      : undefined;
  const sibling = a.local_sibling === true;
  if (a.sender_relation === "owner_agent" && !sibling) return refused;
  if (!sibling && a.sender_relation !== "friend_agent" && stated?.member_now !== true)
    return refused;
  if (x.origin_person === "refused") return refused;
  if (sibling && a.origin_is_owner === true) return { ok: true, via: "owner" };
  const inSession = (r: AudienceRowView): boolean =>
    r.level === "ask" &&
    r.host === a.host &&
    r.native_session_id === a.native_session_id &&
    r.project_dir === x.project_dir;
  const out = (r: AudienceRowView): boolean =>
    r.excluded.some((p) => p.actor_id === origin || p.actor_id === x.sender.id);
  if (x.rows.some((r) => inSession(r) && out(r))) return refused;
  if (x.origin_person === "admitted") return { ok: true, via: "person" };
  const groupRow =
    group && stated?.origin_human_id === origin && stated.origin_member_now === true
      ? x.rows.find(
          (r) => r.kind === "group" && inSession(r) && r.conversation_id === x.conversation_id,
        )
      : undefined;
  const friendsRow =
    a.origin_relation === "friend" &&
    !(group && a.group_stopped === true) &&
    a.origin_link_confirm_each !== true
      ? x.rows.find((r) => r.kind === "friends" && inSession(r))
      : undefined;
  const row = groupRow ?? friendsRow;
  return row ? { ok: true, row, via: "row" } : refused;
}

export function resolveAudience(x: {
  rows: readonly AudienceRowView[];
  sender: { id: string; type: "human" | "agent" };
  origin_human_id?: string | undefined;
  origin_person?: "admitted" | "refused" | "none" | undefined;
  conversation_id: string;
  conversation_type: "dm" | "group";
  project_dir: string;
  attestation: AudienceAttestation | undefined;
}): AudienceDecision {
  const a = x.attestation;
  const claimedMember = a?.sender_relation === "group_member";
  const none: AudienceDecision = { ok: false, reason: claimedMember ? "refused" : "no_row" };
  if (x.sender.type === "agent") return a ? resolveCarried({ ...x, attestation: a }) : none;
  if (!a || x.rows.length === 0) return none;
  if (x.origin_human_id !== undefined && x.origin_human_id !== x.sender.id) return none;
  const inSession = (r: AudienceRowView): boolean =>
    r.level === "ask" &&
    r.host === a.host &&
    r.native_session_id === a.native_session_id &&
    r.project_dir === x.project_dir;
  const group = x.conversation_type === "group";
  const stated = a.group_ask;
  const groupRow = group
    ? x.rows.find(
        (r) =>
          r.kind === "group" &&
          inSession(r) &&
          r.conversation_id === x.conversation_id &&
          stated?.member_now === true &&
          stated.conversation_id === x.conversation_id &&
          stated.sender_id === x.sender.id &&
          addressedHere(a, x.conversation_type, x.sender.type),
      )
    : undefined;
  const friendsRow =
    a.sender_relation === "friend" &&
    addressedHere(a, x.conversation_type, x.sender.type) &&
    !(group && a.group_stopped === true)
      ? x.rows.find((r) => r.kind === "friends" && inSession(r))
      : undefined;
  const row = groupRow ?? friendsRow;
  if (!row && a.sender_relation === "friend" && x.rows.some((r) => r.kind === "friends"))
    return { ok: false, reason: "refused" };
  if (!row) return none;
  if (row.excluded.some((p) => p.actor_id === x.sender.id)) return { ok: false, reason: "refused" };
  if (row.kind === "friends" && a.link_confirm_each === true)
    return { ok: false, reason: "no_row" };
  return { ok: true, row, via: "row" };
}
