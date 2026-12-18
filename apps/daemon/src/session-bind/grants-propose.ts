// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  AUDIENCE_LIMITS,
  canonicalGrantJson,
  checkGrantSuccessor,
  GRANT_DOC_VERSION,
  GrantDocumentSchema,
  cutToUnits,
  HANDLE_RE,
  NAME_INPUT_MAX,
  sanitizeGroupName,
  type AudienceRow,
  OWNER_DEVICES_MAX as OWNER_DEVICES_MAX_,
  type BudgetPreset,
  type OwnerDevice,
  type OwnerRow,
  type Grant,
  type GrantDocument,
  type GrantLevel,
  compareLevels,
  type GrantSource,
} from "@baoboo/protocol";
import { v7 as uuidv7 } from "uuid";
import type { GrantStoreView } from "./grants-store.js";
import { levelNotOfferedText, levelOffered } from "../tasks/admission.js";

export interface Installation {
  ai_id: string;
  device_id: string;
  owner_id: string;
  source?: GrantSource | undefined;
  project_dir: string;
}

export interface Person {
  actor_id: string;
  baoboo_id: string;
  name: string;
}

export interface Proposal {
  mode: "successor" | "fresh";
  prev?: { doc: string; sig: { key_id: string; alg: "ed25519" | "p256"; sig: string } };
  next_doc: string;
  next: GrantDocument | Omit<GrantDocument, "approvers">;
}

/* eslint-disable no-control-regex */
const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-control-regex */

export function grantName(s: string): string {
  let t = [...String(s ?? "")]
    .slice(0, NAME_INPUT_MAX)
    .join("")
    .normalize("NFKC")
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 3 && t.length > 64; i++) t = cutToUnits(t, 64).normalize("NFKC").trim();
  return t.length && t.length <= 64 ? t : "Baoboo user";
}

const iso = (ms: number): string => new Date(ms).toISOString();

export class ProposalError extends Error {}

interface Change {
  level?: GrantLevel;
  budget?: BudgetPreset;
  conversation_id?: string | null;
  expires_at?: string | null;
}

function skeleton(view: GrantStoreView, inst: Installation, now: number) {
  const ok = view.state === "ok" && view.document && view.effective;
  if (ok) {
    const prev = view.document!;
    const epoch = prev.epoch + 1;
    const stopped = view.effective!.stopped;
    const raw = new Map(prev.grants.map((g) => [g.grant_id, g]));
    const sourceChanged =
      JSON.stringify(prev.source ?? null) !== JSON.stringify(inst.source ?? null);
    const grants: Grant[] = stopped
      ? []
      : view.effective!.grants.map((g) => {
          const r = raw.get(g.grant_id)!;
          const moved = g.project_dir !== inst.project_dir;
          const differs = JSON.stringify(r) !== JSON.stringify(g) || moved;
          return differs
            ? {
                ...g,
                project_dir: inst.project_dir,
                rev: r.rev + 1,
                issued_epoch: epoch,
                issued_at: iso(now),
              }
            : g;
        });
    const rawRows = new Map((prev.audiences ?? []).map((r) => [r.audience_id, r]));
    const audiences: AudienceRow[] =
      stopped || sourceChanged
        ? []
        : view
            .effective!.audiences.filter((r) => r.excluded.length <= AUDIENCE_LIMITS.excluded_max)
            .map((r) => {
              const was = rawRows.get(r.audience_id)!;
              return JSON.stringify(was.excluded) === JSON.stringify(r.excluded)
                ? r
                : { ...r, rev: was.rev + 1, issued_epoch: epoch, issued_at: iso(now) };
            });
    return {
      mode: "successor" as const,
      audiences,
      prevSigned: view.signed!,
      epoch,
      share_epoch: stopped || sourceChanged ? epoch : prev.share_epoch,
      folded_rev_seq: Math.max(view.log_seq, prev.folded_rev_seq),
      approvers: prev.approvers,
      grants,
      prev,
    };
  }
  const topEpoch = Math.max(view.top?.epoch ?? 0, view.floor?.epoch ?? 0);
  return {
    mode: "fresh" as const,
    audiences: [] as AudienceRow[],
    prevSigned: undefined,
    epoch: topEpoch + 1,
    share_epoch: topEpoch + 1,
    folded_rev_seq: Math.max(view.top?.rev_seq ?? 0, view.floor?.rev_seq ?? 0),
    approvers: undefined,
    grants: [] as Grant[],
    prev: undefined,
  };
}

function carriedOwnerRows(
  view: GrantStoreView,
  sk: ReturnType<typeof skeleton>,
  now: number,
): OwnerRow[] {
  if (sk.mode !== "successor" || !sk.prev) return [];
  const inForce = new Set((view.effective?.owner_rows ?? []).map((r) => r.kind));
  const off = new Set(view.effective?.owner_devices_off ?? []);
  const out: OwnerRow[] = [];
  for (const r of sk.prev.owner_rows ?? []) {
    if (!inForce.has(r.kind)) continue;
    if (r.kind !== "owner_devices") {
      out.push(r);
      continue;
    }
    const devices = r.devices.filter((d) => !off.has(d.key_id));
    if (devices.length === 0) continue;
    out.push(
      devices.length === r.devices.length
        ? r
        : { ...r, devices, rev: r.rev + 1, issued_epoch: sk.epoch, issued_at: iso(now) },
    );
  }
  return out.sort((a, b) => (a.kind < b.kind ? -1 : 1));
}

function finish(
  view: GrantStoreView,
  inst: Installation,
  sk: ReturnType<typeof skeleton>,
  grants: Grant[],
  now: number,
  audiences: AudienceRow[] = sk.audiences,
  rows: OwnerRow[] = carriedOwnerRows(view, sk, now),
): Proposal {
  const v2 =
    audiences.length > 0 ||
    rows.some((r) => r.kind === "owner_devices") ||
    sk.prev?.v === GRANT_DOC_VERSION;
  const body = {
    v: v2 ? GRANT_DOC_VERSION : (1 as const),
    ...(rows.length ? { owner_rows: rows } : {}),
    ai_id: inst.ai_id,
    device_id: inst.device_id,
    owner_id: sk.prev?.owner_id ?? inst.owner_id,
    epoch: sk.epoch,
    share_epoch: sk.share_epoch,
    folded_rev_seq: sk.folded_rev_seq,
    issued_at: iso(now),
    ...(inst.source ? { source: inst.source } : {}),
    grants: [...grants].sort((a, b) => (a.grant_id < b.grant_id ? -1 : 1)),
    ...(audiences.length > 0
      ? { audiences: [...audiences].sort((a, b) => (a.audience_id < b.audience_id ? -1 : 1)) }
      : {}),
  };
  if (sk.mode === "successor") {
    const next = GrantDocumentSchema.parse({ ...body, approvers: sk.approvers });
    const v = checkGrantSuccessor(sk.prev, next);
    if (v.length)
      throw new ProposalError(
        `This change couldn't be prepared, so nothing was changed. Try again in a moment; if it keeps happening, run \`baoboo access\` to see who has access now and tell us what you tried.\n(Details for a bug report: ${v.join(", ")})`,
      );
    const canonical = canonicalGrantJson({
      ...next,
      approvers: [...next.approvers].sort((a, b) => (a.key_id < b.key_id ? -1 : 1)),
    });
    return { mode: "successor", prev: sk.prevSigned!, next_doc: canonical, next };
  }
  GrantDocumentSchema.parse({
    ...body,
    approvers: [
      {
        key_id: "0".repeat(32),
        alg: "ed25519",
        public_key: "A".repeat(43),
        kind: "local_file",
        added_epoch: sk.epoch,
      },
    ],
  });
  void view;
  return { mode: "fresh", next_doc: canonicalGrantJson(body), next: body };
}

function newGrant(
  inst: Installation,
  p: Person,
  epoch: number,
  now: number,
  o: Change = {},
): Grant {
  if (!HANDLE_RE.test(p.baoboo_id))
    throw new ProposalError(
      "That is not a Baoboo ID, so nobody was added. A Baoboo ID is the number on the person's profile in the Baoboo app.",
    );
  return {
    grant_id: uuidv7(),
    rev: 1,
    grantee: p.actor_id.toLowerCase(),
    grantee_baoboo_id: p.baoboo_id,
    grantee_name: grantName(p.name),
    ...(o.conversation_id ? { conversation_id: o.conversation_id.toLowerCase() } : {}),
    project_dir: inst.project_dir,
    level: o.level ?? "ask",
    tool_network: false,
    budget: o.budget ?? "standard",
    issued_at: iso(now),
    ...(o.expires_at ? { expires_at: o.expires_at } : {}),
    issued_epoch: epoch,
  };
}

export function proposeAddAtAsk(
  view: GrantStoreView,
  inst: Installation,
  people: Person[],
  o: { conversation_id?: string; budget?: BudgetPreset; expires_at?: string; now?: number } = {},
): Proposal | undefined {
  const now = o.now ?? Date.now();
  const sk = skeleton(view, inst, now);
  const have = new Set(sk.grants.map((g) => `${g.grantee}|${g.conversation_id ?? ""}`));
  const fresh = people.filter(
    (p) => !have.has(`${p.actor_id.toLowerCase()}|${o.conversation_id?.toLowerCase() ?? ""}`),
  );
  const seen = new Set<string>();
  const add = fresh
    .filter((p) => !seen.has(p.actor_id.toLowerCase()) && seen.add(p.actor_id.toLowerCase()))
    .slice(0, 20);
  if (add.length === 0) return undefined;
  const grants = [
    ...sk.grants,
    ...add.map((p) =>
      newGrant(inst, p, sk.epoch, now, {
        ...(o.conversation_id ? { conversation_id: o.conversation_id } : {}),
        ...(o.budget ? { budget: o.budget } : {}),
        ...(o.expires_at ? { expires_at: o.expires_at } : {}),
      }),
    ),
  ];
  return finish(view, inst, sk, grants, now);
}

export function proposeAudiences(
  view: GrantStoreView,
  inst: Installation,
  add: { friends?: boolean; groups?: ReadonlyArray<{ conversation_id: string; name: string }> },
  o: { now?: number } = {},
): Proposal | undefined {
  if (!inst.source)
    throw new ProposalError(
      "This AI has no shared conversation on this computer, so nobody can be added yet. To share one, run this inside the conversation:\n  baoboo share",
    );
  if (inst.source.host === "codex")
    throw new ProposalError(
      "Friends and groups can't be added to a conversation shared from Codex yet. To add them, share a conversation from Claude Code instead.",
    );
  const now = o.now ?? Date.now();
  const sk = skeleton(view, inst, now);
  const session = {
    rev: 1,
    level: "ask" as const,
    host: inst.source.host,
    native_session_id: inst.source.native_session_id,
    project_dir: inst.source.project_dir,
    excluded: [],
    issued_at: iso(now),
    issued_epoch: sk.epoch,
  };
  const open = new Set(sk.audiences.map((r) => (r.kind === "group" ? r.conversation_id : "")));
  const rows: AudienceRow[] = [];
  if (add.friends && !sk.audiences.some((r) => r.kind === "friends"))
    rows.push({ ...session, audience_id: uuidv7(), kind: "friends" });
  for (const g of (add.groups ?? []).slice(0, AUDIENCE_LIMITS.window_groups_max)) {
    const id = g.conversation_id.toLowerCase();
    if (open.has(id)) continue;
    open.add(id);
    rows.push({
      ...session,
      audience_id: uuidv7(),
      kind: "group",
      conversation_id: id,
      shown_name: sanitizeGroupName(g.name),
    });
  }
  if (rows.length === 0) return undefined;
  return finish(view, inst, sk, sk.grants, now, [...sk.audiences, ...rows]);
}

export function proposeChange(
  view: GrantStoreView,
  inst: Installation,
  grantee: string,
  change: Change & { scope_conversation_id?: string },
  o: { now?: number } = {},
): Proposal {
  const now = o.now ?? Date.now();
  if (view.state !== "ok" || view.effective?.stopped)
    throw new ProposalError(
      "Nobody has access to this AI yet, so there is nothing to change. To let people ask first, run:\n  baoboo allow",
    );
  const sk = skeleton(view, inst, now);
  const id = grantee.toLowerCase();
  const scope = change.scope_conversation_id?.toLowerCase();
  const cur = sk.grants.find((g) => g.grantee === id && g.conversation_id === scope);
  if (!cur)
    throw new ProposalError(
      "That person has no access yet, so there is nothing to change. To let them ask first, run:\n  baoboo allow <Baoboo ID>",
    );
  if (change.level && compareLevels(change.level, cur.level) > 0 && !levelOffered(change.level))
    throw new ProposalError(levelNotOfferedText(change.level));
  const touched = (view.log?.body.entries ?? []).some(
    (e) => e.seq > view.document!.folded_rev_seq && "grant_id" in e && e.grant_id === cur.grant_id,
  );
  const next: Grant = { ...cur };
  if (change.level) next.level = change.level;
  if (change.budget) next.budget = change.budget;
  if (change.conversation_id === null) delete next.conversation_id;
  else if (change.conversation_id) next.conversation_id = change.conversation_id.toLowerCase();
  if (change.expires_at === null) delete next.expires_at;
  else if (change.expires_at) next.expires_at = change.expires_at;
  if (next.level !== "sandbox") next.tool_network = false;
  const prevRaw = view.document!.grants.find((g) => g.grant_id === cur.grant_id);
  const changed =
    JSON.stringify({ ...next, rev: 0, issued_epoch: 0, issued_at: "" }) !==
    JSON.stringify({ ...cur, rev: 0, issued_epoch: 0, issued_at: "" });
  if (!changed) throw new ProposalError("That is already their access, so nothing was changed.");
  const updated: Grant = touched
    ? { ...next, grant_id: uuidv7(), rev: 1, issued_epoch: sk.epoch, issued_at: iso(now) }
    : { ...next, rev: (prevRaw?.rev ?? cur.rev) + 1, issued_epoch: sk.epoch, issued_at: iso(now) };
  const grants = sk.grants.filter((g) => g.grant_id !== cur.grant_id).concat(updated);
  return finish(view, inst, sk, grants, now);
}

export function proposeOwnerDevice(
  view: GrantStoreView,
  inst: Installation,
  device: Omit<OwnerDevice, "added_epoch">,
  o: { now?: number } = {},
): Proposal | undefined {
  const now = o.now ?? Date.now();
  if (view.state === "missing" && !inst.source)
    throw new ProposalError(
      "This AI has no shared conversation on this computer, so this app can't be allowed yet. To share one, run this inside the conversation:\n  baoboo share",
    );
  if (view.state === "missing" ? !!view.document : view.state !== "ok" || !view.document)
    throw new ProposalError(
      "The list of who can use this AI on this computer needs fixing first, so this app was not added. To see what to do, run:\n  baoboo access",
    );
  const sk = skeleton(view, inst, now);
  const rows = carriedOwnerRows(view, sk, now);
  const cur = rows.find((r) => r.kind === "owner_devices");
  const have = cur?.kind === "owner_devices" ? cur.devices : [];
  if (have.some((d) => d.key_id === device.key_id)) return undefined;
  if (have.length >= OWNER_DEVICES_MAX_)
    throw new ProposalError(
      "This AI already has 8 of your devices, the most it can have, so this one was not added.",
    );
  const devices = [
    ...have,
    { ...device, name: grantName(device.name), added_epoch: sk.epoch },
  ].sort((a, b) => (a.key_id < b.key_id ? -1 : 1));
  const row: OwnerRow =
    cur?.kind === "owner_devices"
      ? {
          ...cur,
          devices,
          rev: (sk.prev?.owner_rows?.find((r) => r.kind === "owner_devices")?.rev ?? cur.rev) + 1,
          issued_epoch: sk.epoch,
          issued_at: iso(now),
        }
      : {
          kind: "owner_devices",
          devices,
          rev: (sk.prev?.owner_rows?.find((r) => r.kind === "owner_devices")?.rev ?? 0) + 1,
          issued_epoch: sk.epoch,
          issued_at: iso(now),
        };
  const next: OwnerRow[] = [...rows.filter((r) => r.kind !== "owner_devices"), row].sort((a, b) =>
    a.kind < b.kind ? -1 : 1,
  );
  return finish(view, inst, sk, sk.grants, now, sk.audiences, next);
}
