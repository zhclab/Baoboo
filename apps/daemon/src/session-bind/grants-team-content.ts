// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { canonicalGrantJson, formatBaobooId } from "@baoboo/protocol";
import {
  cleanHint,
  localDate,
  NOTE_NARROW,
  shownName,
  type ApprovalCard,
} from "./grants-content.js";

export interface TeamCardHints {
  ai_names?: Record<string, string>;
  ai_baoboo_ids?: Record<string, string>;
}
export type TeamCardKind = "team_first" | "team_widen" | "team_narrow" | "team_reconfirm";
export interface TeamCard extends Omit<ApprovalCard, "kind"> {
  kind: TeamCardKind;
}
export type TeamCardResult = { ok: true; card: TeamCard } | { ok: false; reason: string };

export const TEAM_TITLE = "My team";
export const TEAM_ROWS_SHOWN_MAX = 40;
export const TEAM_MODE_LABEL: Record<string, string> = {
  plan: "read only",
  default: "read and answer only",
  acceptEdits: "may edit files in its own folder, no commands",
};
const MODE_RANK: Record<string, number> = { plan: 0, default: 1, acceptEdits: 2 };
export const NOTE_RECONFIRM =
  "Nothing is added or widened: this confirms the same team again, so all its AIs carry the same list.";
export const NOTE_TEAM =
  "Each line lets the first AI hand work to the second. Anything one of these AIs reads can make it hand work to the others. They work in a copy of their own conversation, confined to their own folder, and only for work you start in a conversation on this computer. Your friends and your posts from your phone or the web never start team work.";

const DOC_REQ = [
  "v",
  "ai_id",
  "device_id",
  "owner_id",
  "computer_id",
  "epoch",
  "folded_rev_seq",
  "issued_at",
  "approvers",
  "team",
  "team_set",
];
const DOC_OPT: string[] = [];
const ROW_REQ = [
  "grant_id",
  "rev",
  "kind",
  "origin",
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
  "issued_at",
  "issued_epoch",
  "permission_mode",
];
const ROW_OPT = ["expires_at"];
const ROW_IDENTITY = [
  "kind",
  "origin",
  "team_id",
  "grantee",
  "grantee_baoboo_id",
  "grantee_name",
  "grantee_owner_id",
  "grantee_device_id",
  "computer_id",
] as const;

class Bad extends Error {}
type O = Record<string, unknown>;
const fail = (why: string): never => {
  throw new Bad(why);
};
function obj(j: unknown, req: string[], opt: string[] = []): O {
  if (!j || typeof j !== "object" || Array.isArray(j)) fail("object");
  const m = j as O;
  for (const k of Object.keys(m)) if (!req.includes(k) && !opt.includes(k)) fail("unknown_field");
  for (const k of req) if (!(k in m)) fail("missing_field");
  return m;
}
const str = (v: unknown): string => (typeof v === "string" ? v : fail("string"));
const int = (v: unknown): number =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : fail("int");

export interface TeamRowView {
  raw: O;
  canonical: string;
  grant_id: string;
  grantee: string;
  digits: string;
  name: string;
  team_id: string;
  max_hops: number;
  per_day: number;
  extra_reads: string[];
  expires?: string;
  mode?: string;
}
export interface TeamDocView {
  raw: O;
  ai: string;
  device: string;
  owner: string;
  computer: string;
  epoch: number;
  rows: TeamRowView[];
  approvers: Array<{ key_id: string; public_key: string }>;
  approversCanonical: string;
  teamSet?: { canonical: string; digest: string; members: Array<{ ai: string; device: string }> };
}

export function parseTeamDocText(text: string): TeamDocView {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return fail("json");
  }
  let canon: string;
  try {
    canon = canonicalGrantJson(j as never);
  } catch {
    return fail("not_canonical");
  }
  if (canon !== text) fail("not_canonical");
  const m = obj(j, DOC_REQ, DOC_OPT);
  if (int(m.v) !== 1) fail("version");
  const owner = str(m.owner_id);
  const computer = str(m.computer_id);
  const ai = str(m.ai_id);
  if (!Array.isArray(m.team)) fail("team");
  const rows: TeamRowView[] = [];
  for (const r of m.team as unknown[]) {
    const o = obj(r, ROW_REQ, ROW_OPT);
    if (str(o.kind) !== "team" || str(o.origin) !== "local_owner") fail("row_kind");
    if (str(o.grantee_owner_id) !== owner) fail("row_owner");
    if (str(o.computer_id) !== computer) fail("row_computer");
    if (str(o.grantee) === ai) fail("row_self");
    const hops = int(o.max_hops);
    const perDay = int(o.handovers_per_day);
    if (hops < 1 || hops > 3 || perDay < 1 || perDay > 100) fail("row_limits");
    if (!Array.isArray(o.extra_reads) || o.extra_reads.length > 16) fail("row_reads");
    const reads = (o.extra_reads as unknown[]).map(str);
    let mode: string | undefined;
    if ("permission_mode" in o) {
      mode = str(o.permission_mode);
      if (!(mode in MODE_RANK)) fail("row_mode");
    }
    int(o.rev);
    int(o.issued_epoch);
    str(o.issued_at);
    rows.push({
      raw: o,
      canonical: canonicalGrantJson(o as never),
      grant_id: str(o.grant_id),
      grantee: str(o.grantee),
      digits: str(o.grantee_baoboo_id),
      name: str(o.grantee_name),
      team_id: str(o.team_id),
      max_hops: hops,
      per_day: perDay,
      extra_reads: reads,
      ...("expires_at" in o ? { expires: str(o.expires_at) } : {}),
      ...(mode !== undefined ? { mode } : {}),
    });
  }
  if (!Array.isArray(m.approvers) || m.approvers.length === 0) fail("approvers");
  const approvers = (m.approvers as unknown[]).map((a) => {
    const o = obj(a, ["key_id", "alg", "public_key", "kind", "added_epoch"]);
    str(o.alg);
    str(o.kind);
    int(o.added_epoch);
    return { key_id: str(o.key_id), public_key: str(o.public_key) };
  });
  let teamSet: TeamDocView["teamSet"];
  if ("team_set" in m) {
    const s = obj(m.team_set, ["digest", "members"]);
    if (!Array.isArray(s.members)) fail("team_set");
    teamSet = {
      canonical: canonicalGrantJson(s as never),
      digest: str(s.digest),
      members: (s.members as unknown[]).map((x) => {
        const o = obj(x, ["ai_id", "device_id"]);
        return { ai: str(o.ai_id), device: str(o.device_id) };
      }),
    };
  }
  int(m.folded_rev_seq);
  str(m.issued_at);
  return {
    raw: m,
    ai,
    device: str(m.device_id),
    owner,
    computer,
    epoch: int(m.epoch),
    rows,
    approvers,
    approversCanonical: canonicalGrantJson(m.approvers as never),
    ...(teamSet ? { teamSet } : {}),
  };
}

export function teamSetDigest(docs: readonly TeamDocView[]): string {
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const text = canonicalGrantJson({
    v: 1,
    members: [...docs]
      .sort((a, b) => cmp(a.ai, b.ai))
      .map((d) => ({
        ai_id: d.ai,
        device_id: d.device,
        team: [...d.rows].sort((a, b) => cmp(a.grant_id, b.grant_id)).map((r) => r.raw),
      })),
  } as never);
  return crypto.createHash("sha256").update(text).digest("hex");
}

export interface TeamMemberDocs {
  prev: TeamDocView | null;
  next: TeamDocView;
}

export function checkTeamSet(members: readonly TeamMemberDocs[]): void {
  const first = members[0]!.next;
  const ais = new Set<string>();
  const teams = new Set<string>();
  for (const { prev, next } of members) {
    if (next.owner !== first.owner) fail("owner_mixed");
    if (next.computer !== first.computer) fail("computer_mixed");
    if (ais.has(next.ai)) fail("ai_twice");
    ais.add(next.ai);
    for (const r of next.rows) teams.add(r.team_id);
    if (prev) {
      if (
        prev.ai !== next.ai ||
        prev.device !== next.device ||
        prev.owner !== next.owner ||
        prev.computer !== next.computer
      )
        fail("identity");
      if (next.epoch !== prev.epoch + 1) fail("epoch");
      if (prev.approversCanonical !== next.approversCanonical) fail("approvers_changed");
      const before = new Map(prev.rows.map((r) => [r.grant_id, r]));
      for (const r of next.rows) {
        const b = before.get(r.grant_id);
        if (b && ROW_IDENTITY.some((f) => b.raw[f] !== r.raw[f])) fail("grantee_changed");
      }
    }
  }
  if (teams.size > 1) fail("team_mixed");
  const sets = members.map((m) => m.next.teamSet);
  if (sets.some((s) => s !== undefined)) {
    const s0 = sets[0];
    if (!s0 || sets.some((s) => !s || s.canonical !== s0.canonical)) fail("team_set_mixed");
    const listed = new Set(s0!.members.map((x) => `${x.ai}|${x.device}`));
    const have = new Set(members.map((m) => `${m.next.ai}|${m.next.device}`));
    if (listed.size !== s0!.members.length || listed.size !== have.size) fail("team_set_members");
    for (const k of have) if (!listed.has(k)) fail("team_set_members");
    if (teamSetDigest(members.map((m) => m.next)) !== s0!.digest) fail("team_set_digest");
  }
}

export function describeTeam(
  members: readonly TeamMemberDocs[],
  hints: TeamCardHints = {},
): TeamCardResult {
  try {
    if (members.length === 0) fail("empty");
    checkTeamSet(members);
    return { ok: true, card: teamCard(members, hints) };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, reason: e.message };
    throw e;
  }
}

function teamCard(members: readonly TeamMemberDocs[], h: TeamCardHints): TeamCard {
  const signed = new Map<string, TeamRowView>();
  for (const m of members)
    for (const r of m.next.rows) if (!signed.has(r.grantee)) signed.set(r.grantee, r);
  for (const m of members)
    for (const r of m.prev?.rows ?? []) if (!signed.has(r.grantee)) signed.set(r.grantee, r);
  const label = (ai: string): string => {
    const r = signed.get(ai);
    if (r) return `${shownName(r.name)} (${formatBaobooId(r.digits)})`;
    const n = cleanHint(h.ai_names?.[ai] ?? "");
    const i = cleanHint(h.ai_baoboo_ids?.[ai] ?? "");
    if (n && i) return `${n} (${formatBaobooId(i)})`;
    if (n) return n;
    if (i) return `your AI ${formatBaobooId(i)}`;
    return "your AI";
  };
  const expiry = (e: string | undefined): string =>
    e === undefined ? "until you remove it" : `until ${localDate(new Date(e))}`;
  const fields = (r: TeamRowView): string =>
    `up to ${r.max_hops} ${r.max_hops === 1 ? "step" : "steps"} in a chain, up to ${r.per_day} hand-${r.per_day === 1 ? "over" : "overs"} a day, ${expiry(r.expires)}` +
    (r.mode !== undefined ? `, ${TEAM_MODE_LABEL[r.mode]}` : "") +
    (r.extra_reads.length ? `, may also read ${r.extra_reads.join(", ")}` : "");
  const pair = (r: TeamRowView, d: TeamDocView): string => `${label(r.grantee)} → ${label(d.ai)}`;
  const widens = (b: TeamRowView, a: TeamRowView): boolean =>
    a.max_hops > b.max_hops ||
    a.per_day > b.per_day ||
    a.extra_reads.some((p) => !b.extra_reads.includes(p)) ||
    (b.expires !== undefined && (a.expires === undefined || a.expires > b.expires)) ||
    MODE_RANK[a.mode ?? "acceptEdits"]! > MODE_RANK[b.mode ?? "acceptEdits"]!;

  const names: string[] = [];
  const seen = new Set<string>();
  const see = (ai: string): void => {
    if (!seen.has(ai)) {
      seen.add(ai);
      names.push(label(ai));
    }
  };
  for (const m of members) {
    see(m.next.ai);
    for (const r of m.next.rows) see(r.grantee);
  }

  const rows: string[] = [];
  let first = true;
  let wider = false;
  let changes = 0;
  let unchanged = 0;
  let firstAdded: [string, string] | undefined;
  for (const { prev, next } of members) {
    if (prev) first = false;
    const before = new Map((prev?.rows ?? []).map((r) => [r.grant_id, r]));
    const after = new Set(next.rows.map((r) => r.grant_id));
    for (const r of next.rows) {
      const b = before.get(r.grant_id);
      if (!b) {
        firstAdded ??= [label(r.grantee), label(next.ai)];
        rows.push(`${pair(r, next)}: ${fields(r)}`);
        wider = true;
        changes++;
      } else if (fields(b) !== fields(r)) {
        rows.push(`${pair(r, next)}: ${fields(b)} → ${fields(r)}`);
        if (widens(b, r)) wider = true;
        changes++;
      } else unchanged++;
    }
    for (const b of prev?.rows ?? [])
      if (!after.has(b.grant_id)) {
        rows.push(`${pair(b, next)}: no longer allowed`);
        changes++;
      }
  }
  if (first && changes === 0) fail("empty");
  const setChanged = members.some(
    (m) => m.prev && m.prev.teamSet?.canonical !== m.next.teamSet?.canonical,
  );
  if (changes === 0 && setChanged)
    return {
      kind: "team_reconfirm",
      title: TEAM_TITLE,
      question: "Confirm your team again?",
      rows: [
        `Team: ${names.join(", ")}`,
        ...(unchanged
          ? [`${unchanged} ${unchanged === 1 ? "line stays" : "lines stay"} as before`]
          : []),
      ],
      note: NOTE_RECONFIRM,
      allow: "Save",
    };
  if (changes === 0) fail("no_change");
  if (changes > TEAM_ROWS_SHOWN_MAX) fail("too_many");
  const head = [`Team: ${names.join(", ")}`];
  const tail = unchanged
    ? [`${unchanged} other ${unchanged === 1 ? "line stays" : "lines stay"} as before`]
    : [];
  if (first)
    return {
      kind: "team_first",
      title: TEAM_TITLE,
      question:
        changes === 1 && firstAdded
          ? `Let ${firstAdded[0]} hand work to ${firstAdded[1]} on this computer?`
          : "Let these AIs hand work to each other on this computer?",
      rows: [...head, ...rows],
      note: NOTE_TEAM,
      allow: "Allow team",
    };
  if (wider)
    return {
      kind: "team_widen",
      title: TEAM_TITLE,
      question: "Change what your AIs can hand to each other?",
      rows: [...head, ...rows, ...tail],
      note: NOTE_TEAM,
      allow: "Allow change",
    };
  return {
    kind: "team_narrow",
    title: TEAM_TITLE,
    question: "Save these changes to your team?",
    rows: [...head, ...rows, ...tail],
    note: NOTE_NARROW,
    allow: "Save",
  };
}

export function describeTeamTexts(
  members: ReadonlyArray<{ prev_doc?: string | undefined; next_doc: string }>,
  hints: TeamCardHints = {},
): TeamCardResult {
  try {
    const docs = members.map((m) => ({
      prev: m.prev_doc !== undefined ? parseTeamDocText(m.prev_doc) : null,
      next: parseTeamDocText(m.next_doc),
    }));
    return describeTeam(docs, hints);
  } catch (e) {
    if (e instanceof Bad) return { ok: false, reason: e.message };
    throw e;
  }
}
export { Bad as TeamCardRefusal };
