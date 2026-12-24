// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import {
  canonicalGrantJson,
  canonicalTeamDocument,
  parseSignedTeamDocument,
  TEAM_LIMITS,
  teamSetCanonical,
  teamSigningBytes,
  type TeamPermissionMode,
  type ApproverKey,
  type SignedGrantDocument,
  type TeamDocument,
  type TeamGrant,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import {
  APPROVAL_TIMEOUT_S,
  CALLER_REFUSED_REASON,
  helperExchange,
  loadApprovalKey,
  localApprovalKey,
  type ApprovalControl,
  type HelperOptions,
} from "./grants-approve.js";
import { approverKeyId, verifyTeamSignature } from "./grants-crypto.js";
import type { GrantStore } from "./grants-store.js";
import {
  describeTeam,
  parseTeamDocText,
  TeamCardRefusal,
  type TeamCard,
  type TeamCardHints,
  type TeamDocView,
} from "./grants-team-content.js";
import {
  encodeHelperRequest,
  readStrictJson,
  TeamAllowAnswerSchema,
  ApprovalRefusedAnswerSchema,
  TeamRequestSchema,
} from "./helper-protocol.js";
import { approverStatus } from "./approver-pin.js";

export interface TeamApprovalRequest {
  v: 2;
  op: "team";
  nonce: string;
  members: Array<{ key_dir: string; prev: SignedGrantDocument | null; next_doc: string }>;
  hints: TeamCardHints;
  timeout_s: number;
}
export type TeamApprovalResponse =
  | { decision: "allow"; docs: SignedGrantDocument[]; dwell_ms?: number }
  | { decision: "deny" }
  | { decision: "refused"; reason: string };

export interface TeamApprovalChannel {
  readonly kind: "helper-window" | "test";
  requestTeam(req: TeamApprovalRequest, ctl?: ApprovalControl): Promise<TeamApprovalResponse>;
}

export function parseTeamApprovalResponse(
  stdout: string,
  nonce: string,
  members: number,
): TeamApprovalResponse {
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  if (lines.length !== 1) return { decision: "deny" };
  const j = readStrictJson(lines[0]!);
  if (!j.ok) return { decision: "deny" };
  const a = TeamAllowAnswerSchema.safeParse(j.value);
  if (!a.success) {
    const rf = ApprovalRefusedAnswerSchema.safeParse(j.value);
    if (rf.success && rf.data.nonce === nonce)
      return { decision: "refused", reason: rf.data.reason };
  }
  if (!a.success || a.data.nonce !== nonce || a.data.docs.length !== members)
    return { decision: "deny" };
  return {
    decision: "allow",
    docs: a.data.docs.map((d) => ({
      doc: d.doc,
      sig: { key_id: d.sig.key_id, alg: "ed25519", sig: d.sig.sig },
    })),
    ...(a.data.dwell_ms !== undefined ? { dwell_ms: a.data.dwell_ms } : {}),
  };
}

export function helperTeamChannel(o: HelperOptions = {}): TeamApprovalChannel | undefined {
  const h = helperExchange(o);
  if (!h) return undefined;
  return {
    kind: "helper-window",
    async requestTeam(req, ctl) {
      const out = await h.exchange(
        { nonce: req.nonce, timeout_s: req.timeout_s, key_dirs: req.members.map((m) => m.key_dir) },
        TeamRequestSchema.safeParse(req).success ? encodeHelperRequest(req) : undefined,
        ctl,
      );
      return parseTeamApprovalResponse(out, req.nonce, req.members.length);
    },
  };
}

export function folderIdentity(dir: string): string | undefined {
  try {
    const st = fs.statSync(dir, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch {
    return undefined;
  }
}

function sameFolderAmong(dirs: readonly string[]): boolean {
  const ids = dirs.map(folderIdentity);
  return ids.some((x) => !x) || new Set(ids).size !== ids.length;
}

export function prepareTeamWindow(
  req: TeamApprovalRequest,
  publicKeyOf: (dir: string) => string | undefined,
): { ok: true; card: TeamCard } | { ok: false; reason: string } {
  if (!TeamRequestSchema.safeParse(req).success) return { ok: false, reason: "envelope" };
  try {
    const dirs = new Set<string>();
    const docs: Array<{ prev: TeamDocView | null; next: TeamDocView }> = [];
    for (const m of req.members) {
      const ident = folderIdentity(m.key_dir);
      if (!ident) return { ok: false, reason: "no_key" };
      if (dirs.has(ident)) return { ok: false, reason: "same_folder" };
      dirs.add(ident);
      const pub = publicKeyOf(m.key_dir);
      if (!pub) return { ok: false, reason: "no_key" };
      const kid = approverKeyId(pub);
      let prev: TeamDocView | null = null;
      if (m.prev) {
        const p = parseTeamDocText(m.prev.doc);
        const listed = p.approvers.some((a) => a.key_id === kid && a.public_key === pub);
        if (
          m.prev.sig.alg !== "ed25519" ||
          m.prev.sig.key_id !== kid ||
          !listed ||
          !verifyTeamSignature(
            { key_id: kid, alg: "ed25519", public_key: pub, kind: "local_file", added_epoch: 1 },
            m.prev.doc,
            m.prev.sig.sig,
          )
        )
          return { ok: false, reason: "prev_not_signed_by_this_key" };
        prev = p;
      }
      const next = parseTeamDocText(m.next_doc);
      if (!next.approvers.some((a) => a.key_id === kid && a.public_key === pub))
        return { ok: false, reason: "key_not_an_approver" };
      docs.push({ prev, next });
    }
    return describeTeam(docs, req.hints);
  } catch (e) {
    if (e instanceof TeamCardRefusal) return { ok: false, reason: e.message };
    throw e;
  }
}

export function scriptedTeamChannel(o: {
  answer: (card: TeamCard, req: TeamApprovalRequest) => boolean;
  shown?: TeamCard[];
}): TeamApprovalChannel {
  const pubOf = (dir: string): string | undefined => {
    const k = loadApprovalKey(dir);
    return k ? String(crypto.createPublicKey(k).export({ format: "jwk" }).x) : undefined;
  };
  return {
    kind: "test",
    async requestTeam(req, ctl) {
      if (ctl?.signal?.aborted) return { decision: "deny" };
      const prep = prepareTeamWindow(req, pubOf);
      if (!prep.ok) return { decision: "deny" };
      o.shown?.push(prep.card);
      if (!o.answer(prep.card, req)) return { decision: "deny" };
      const docs: SignedGrantDocument[] = [];
      for (const m of req.members) {
        const k = loadApprovalKey(m.key_dir);
        if (!k) return { decision: "deny" };
        const pub = String(crypto.createPublicKey(k).export({ format: "jwk" }).x);
        const sig = crypto.sign(null, Buffer.from(teamSigningBytes(m.next_doc)), k);
        docs.push({
          doc: m.next_doc,
          sig: { key_id: approverKeyId(pub), alg: "ed25519", sig: sig.toString("base64url") },
        });
      }
      return { decision: "allow", docs };
    },
  };
}

export interface TeamMemberInput {
  store: GrantStore;
  keyDir: string;
  deviceKey: DeviceKey;
  ai: { ai_id: string; device_id: string; baoboo_id: string; name: string };
}
export interface TeamProposalMember {
  input: TeamMemberInput;
  mode: "fresh" | "successor";
  prev: SignedGrantDocument | null;
  next_doc: string;
}
export class TeamProposalError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

function uuidv7(now: number): string {
  const b = crypto.randomBytes(16);
  const ms = BigInt(now);
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function proposeTeam(
  members: readonly TeamMemberInput[],
  o: {
    now?: number;
    permissionMode?: TeamPermissionMode;
  } = {},
): TeamProposalMember[] {
  const permissionMode: TeamPermissionMode = o.permissionMode ?? "plan";
  const now = o.now ?? Date.now();
  const at = new Date(now).toISOString();
  if (members.length < 2)
    throw new TeamProposalError(
      "too_few",
      "A team needs at least two of your AIs on this computer.",
    );
  if (members.length > 8) throw new TeamProposalError("too_many", "A team can have at most 8 AIs.");
  if (new Set(members.map((m) => m.ai.ai_id)).size !== members.length)
    throw new TeamProposalError("twice", "The same AI is listed twice.");
  if (sameFolderAmong(members.map((m) => m.keyDir)))
    throw new TeamProposalError(
      "same_folder",
      "Two of these AIs use the same folder on this computer, so they can't be one team. To see each AI's folder, run:\n  baoboo ai list",
    );
  const reads = members.map((m) => {
    const f = m.store.read();
    if (f.state !== "ok" || !f.document)
      throw new TeamProposalError(
        `friend_store_${f.state}`,
        `${m.ai.name} isn't set up for you on this computer yet. First run:\n  baoboo allow --me --agent ${m.ai.baoboo_id}`,
      );
    if (f.reason === "stop_pending")
      throw new TeamProposalError(
        "stop_pending",
        `Baoboo is still saving a change for ${m.ai.name}. Wait a moment, then try again.`,
      );
    const key = localApprovalKey(m.keyDir);
    const st = approverStatus(m.keyDir);
    if (!key || key === "unknown" || (st !== "ok" && st !== "unpinned"))
      throw new TeamProposalError(
        "approver_key",
        `Baoboo can't use the approval key for ${m.ai.name} on this computer. To see what is wrong, run:\n  baoboo doctor --ai ${m.ai.baoboo_id}`,
      );
    if (!f.document.approvers.some((a) => a.public_key === key))
      throw new TeamProposalError(
        "approver_key",
        `Baoboo can't use the approval key for ${m.ai.name} on this computer. To see what is wrong, run:\n  baoboo doctor --ai ${m.ai.baoboo_id}`,
      );
    const t = m.store.readTeam();
    const computer = m.store.team.computerId();
    if (!computer)
      throw new TeamProposalError(
        "no_computer_id",
        "Baoboo can't read this computer's own ID. To see what is wrong, run:\n  baoboo doctor",
      );
    return { m, friend: f.document, team: t, computer };
  });
  const owner = reads[0]!.friend.owner_id;
  if (reads.some((r) => r.friend.owner_id !== owner))
    throw new TeamProposalError("owner_mixed", "These AIs do not all belong to you.");
  const computer = reads[0]!.computer;
  const ids = new Set<string>();
  for (const r of reads)
    if (r.team.state === "ok") for (const g of r.team.effective?.rows ?? []) ids.add(g.team_id);
  if (ids.size > 1)
    throw new TeamProposalError(
      "team_mixed",
      "These AIs are in different teams. Take one of them out, then try again. To take one out, run:\n  baoboo team remove <Baoboo ID>",
    );
  const teamId = [...ids][0] ?? uuidv7(now);
  const asked = new Set(members.map((m) => m.ai.ai_id));
  for (const r of reads) {
    if (r.team.state !== "ok" || !r.team.document) continue;
    const others = (r.team.effective?.stopped ? [] : (r.team.effective?.rows ?? []))
      .map((g) => g.grantee)
      .filter((x) => !asked.has(x));
    if (others.length)
      throw new TeamProposalError(
        "members_missing",
        `${r.m.ai.name} is in a team with AIs not listed here. List every AI of the team, or remove one first. To see them, run:\n  baoboo team\nTo remove one, run:\n  baoboo team remove <Baoboo ID>`,
      );
  }

  const drafts: Array<{
    r: (typeof reads)[number];
    added: number;
    ok: boolean;
    doc: Omit<TeamDocument, "team_set">;
  }> = [];
  for (const r of reads) {
    const t = r.team;
    const ok = t.state === "ok" && t.document && t.signed;
    const epoch = ok ? t.document!.epoch + 1 : (t.floor?.epoch ?? 0) + 1;
    const folded = ok ? Math.max(t.log_seq, t.document!.folded_rev_seq) : (t.floor?.rev_seq ?? 0);
    const keep: TeamGrant[] = ok && !t.effective!.stopped ? [...t.effective!.rows] : [];
    const have = new Set(keep.filter((g) => g.team_id === teamId).map((g) => g.grantee));
    const add: TeamGrant[] = [];
    for (const s of members) {
      if (s.ai.ai_id === r.m.ai.ai_id || have.has(s.ai.ai_id)) continue;
      add.push({
        grant_id: uuidv7(now),
        rev: 1,
        kind: "team",
        origin: "local_owner",
        team_id: teamId,
        grantee: s.ai.ai_id,
        grantee_baoboo_id: s.ai.baoboo_id,
        grantee_name: s.ai.name,
        grantee_owner_id: owner,
        grantee_device_id: s.ai.device_id,
        computer_id: computer,
        max_hops: TEAM_LIMITS.max_hops,
        handovers_per_day: TEAM_LIMITS.handovers_per_day,
        extra_reads: [],
        permission_mode: permissionMode,
        issued_at: at,
        issued_epoch: epoch,
      });
    }
    const approvers: ApproverKey[] = ok
      ? t.document!.approvers
      : r.friend.approvers.map((a) => ({ ...a, added_epoch: epoch }));
    drafts.push({
      r,
      added: add.length,
      ok: !!ok,
      doc: {
        v: 1,
        ai_id: r.m.ai.ai_id,
        device_id: r.m.ai.device_id,
        owner_id: owner,
        computer_id: computer,
        epoch,
        folded_rev_seq: folded,
        issued_at: at,
        approvers,
        team: [...keep, ...add],
      },
    });
  }
  const team_set = {
    digest: crypto
      .createHash("sha256")
      .update(
        teamSetCanonical(
          drafts.map((d) => ({ ai_id: d.doc.ai_id, device_id: d.doc.device_id, team: d.doc.team })),
        ),
      )
      .digest("hex"),
    members: drafts.map((d) => ({ ai_id: d.doc.ai_id, device_id: d.doc.device_id })),
  };
  const first = drafts[0]!.r.team.document?.team_set;
  if (
    first &&
    drafts.every(
      (d) =>
        d.ok &&
        d.added === 0 &&
        canonicalGrantJson(d.r.team.document!.team_set as never) ===
          canonicalGrantJson(first as never),
    ) &&
    first.members.length === drafts.length &&
    drafts.every((d) =>
      first.members.some((m) => m.ai_id === d.doc.ai_id && m.device_id === d.doc.device_id),
    )
  )
    throw new TeamProposalError("no_change", "These AIs are already a team on this computer.");
  return drafts.map((d) => ({
    input: d.r.m,
    mode: d.ok ? "successor" : "fresh",
    prev: d.ok ? d.r.team.signed! : null,
    next_doc: canonicalTeamDocument({ ...d.doc, team_set }),
  }));
}

export type TeamApproveResult =
  | { result: "allowed"; epochs: number[] }
  | { result: "declined" }
  | { result: "failed"; reason: string; committed: number };

export async function approveTeam(o: {
  proposal: readonly TeamProposalMember[];
  channel: TeamApprovalChannel;
  hints?: TeamCardHints;
  meta?: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<TeamApproveResult> {
  for (const p of o.proposal) {
    const st = approverStatus(p.input.keyDir);
    if (st !== "ok" && st !== "unpinned")
      return { result: "failed", reason: `approver_${st}`, committed: 0 };
  }
  if (sameFolderAmong(o.proposal.map((p) => p.input.keyDir)))
    return { result: "failed", reason: "same_folder", committed: 0 };
  const req: TeamApprovalRequest = {
    v: 2,
    op: "team",
    nonce: crypto.randomBytes(16).toString("hex"),
    members: o.proposal.map((p) => ({
      key_dir: p.input.keyDir,
      prev: p.prev,
      next_doc: p.next_doc,
    })),
    hints: o.hints ?? {},
    timeout_s: APPROVAL_TIMEOUT_S,
  };
  const started = Date.now();
  const r = await o.channel.requestTeam(req, { signal: o.signal });
  if (r.decision === "refused")
    return { result: "failed", reason: CALLER_REFUSED_REASON, committed: 0 };
  if (r.decision !== "allow") return { result: "declined" };
  if (r.docs.length !== o.proposal.length)
    return { result: "failed", reason: "signed_another_document", committed: 0 };
  for (let i = 0; i < o.proposal.length; i++) {
    const p = o.proposal[i]!;
    const s = r.docs[i]!;
    if (s.doc !== p.next_doc)
      return { result: "failed", reason: "signed_another_document", committed: 0 };
    const parsed = parseSignedTeamDocument(s);
    if (!parsed.ok) return { result: "failed", reason: `signed_${parsed.reason}`, committed: 0 };
    const own = localApprovalKey(p.input.keyDir);
    const key = parsed.document.approvers.find((k) => k.key_id === s.sig.key_id);
    if (!key || key.public_key !== own || !verifyTeamSignature(key, parsed.canonical, s.sig.sig))
      return { result: "failed", reason: "bad_signature", committed: 0 };
  }
  const epochs: number[] = [];
  for (let i = 0; i < o.proposal.length; i++) {
    const p = o.proposal[i]!;
    const c = p.input.store.commitTeamDocument(r.docs[i]!, p.mode, {
      deviceKey: p.input.deviceKey,
      meta: {
        ...(o.meta ?? {}),
        surface: o.channel.kind,
        dwell_ms: r.dwell_ms ?? Date.now() - started,
        team_window_members: o.proposal.length,
      },
    });
    if (!c.ok) return { result: "failed", reason: c.reason, committed: i };
    epochs.push(c.epoch);
  }
  return { result: "allowed", epochs };
}
