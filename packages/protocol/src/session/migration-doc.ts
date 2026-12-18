// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  GrantDocumentSchema,
  canonicalGrantDocument,
  canonicalGrantJson,
  checkGrantSuccessor,
  type ApproverKey,
  type Grant,
  type GrantDocument,
  type OwnerRow,
} from "./grant.js";
import {
  applyGrantRevocations,
  RevocationBodySchema,
  type RevocationBody,
} from "./grant-revocations.js";
import {
  MigrationProposalSchema,
  MigrationTicksSchema,
  type MigrationProposal,
  type MigrationTicks,
} from "./migration.js";

export class MigrationBuildError extends Error {
  constructor(
    readonly code:
      | "invalid_input"
      | "tick_outside_proposal"
      | "tick_not_offerable"
      | "identity_mismatch"
      | "epoch_mismatch"
      | "folded_rev_seq_mismatch"
      | "log_invalid"
      | "keep_not_in_prev"
      | "keep_narrowed"
      | "grant_id_reused"
      | "scope_taken"
      | "approver_epoch"
      | "invalid_document",
    message: string,
  ) {
    super(message);
    this.name = "MigrationBuildError";
  }
}

export type MigrationBase =
  { document: GrantDocument; log: RevocationBody | null } | { approver: ApproverKey };

export interface MigrationBuildResult {
  document: GrantDocument;
  canonical: string;
}

export function buildMigrationDocument(
  base: MigrationBase,
  proposalRaw: MigrationProposal,
  ticksRaw: MigrationTicks,
): MigrationBuildResult {
  const fail = (code: MigrationBuildError["code"], m: string): never => {
    throw new MigrationBuildError(code, m);
  };
  const pr = MigrationProposalSchema.safeParse(proposalRaw);
  const tr = MigrationTicksSchema.safeParse(ticksRaw);
  if (!pr.success || !tr.success) return fail("invalid_input", "proposal or ticks not valid");
  const proposal = pr.data;
  const ticks = tr.data;
  const prev = "document" in base ? GrantDocumentSchema.parse(base.document) : undefined;
  const log = "document" in base ? base.log : null;

  const people = new Map(proposal.people.map((p) => [p.actor_id, p]));
  for (const id of ticks.people) {
    const p = people.get(id);
    if (!p) fail("tick_outside_proposal", `ticked ${id}, who is not in the proposal`);
    else if (!p.offerable) fail("tick_not_offerable", `ticked ${id}, who cannot be offered`);
  }

  const epoch = proposal.epoch;
  if (prev) {
    if (
      prev.ai_id !== proposal.ai_id ||
      prev.device_id !== proposal.device_id ||
      prev.owner_id !== proposal.owner_id
    )
      fail("identity_mismatch", "the proposal is for another AI, device or owner");
    if (epoch !== prev.epoch + 1) fail("epoch_mismatch", "epoch is not the last epoch + 1");
  } else if (proposal.keep_grant_ids?.length) {
    fail("keep_not_in_prev", "grants kept without a last document");
  }

  let inForce: { grants: Set<string>; rows: Map<string, OwnerRow> } | undefined;
  if (prev) {
    let seq = prev.folded_rev_seq;
    let grantsNow: Grant[] = prev.grants;
    let rowsNow: OwnerRow[] = prev.owner_rows ?? [];
    if (log !== null) {
      const body = RevocationBodySchema.safeParse(log);
      const applied = body.success ? applyGrantRevocations(prev, body.data) : undefined;
      if (!applied?.ok)
        return fail("log_invalid", "the revocation log does not apply to the last document");
      seq = Math.max(seq, applied.seq);
      grantsNow = applied.grants;
      rowsNow = applied.owner_rows;
    }
    if (proposal.folded_rev_seq !== seq)
      fail("folded_rev_seq_mismatch", `folded_rev_seq must be ${seq}, the log's sequence`);
    const sameAsSigned = new Map(prev.grants.map((g) => [g.grant_id, canonicalGrantJson(g)]));
    inForce = {
      grants: new Set(
        grantsNow
          .filter((g) => sameAsSigned.get(g.grant_id) === canonicalGrantJson(g))
          .map((g) => g.grant_id),
      ),
      rows: new Map(rowsNow.map((r) => [r.kind, r])),
    };
  }

  const prevGrants = new Map((prev?.grants ?? []).map((g) => [g.grant_id, g]));
  const grants: Grant[] = [];
  for (const id of proposal.keep_grant_ids ?? []) {
    const g = prevGrants.get(id);
    if (!g) fail("keep_not_in_prev", `kept grant ${id} is not in the last document`);
    else if (!inForce!.grants.has(id))
      fail("keep_narrowed", `kept grant ${id} was revoked, lowered or stopped in the log`);
    else grants.push(g);
  }
  const scopes = new Set(grants.filter((g) => !g.conversation_id).map((g) => g.grantee));
  const ticked = new Set(ticks.people);
  for (const p of proposal.people) {
    if (!ticked.has(p.actor_id)) continue;
    if (prevGrants.has(p.grant_id))
      fail("grant_id_reused", `grant id ${p.grant_id} was used before`);
    if (scopes.has(p.actor_id)) fail("scope_taken", `${p.actor_id} already has a kept grant`);
    grants.push({
      grant_id: p.grant_id,
      rev: 1,
      grantee: p.actor_id,
      grantee_baoboo_id: p.baoboo_id,
      grantee_name: p.name,
      project_dir: proposal.source.project_dir,
      level: "ask",
      tool_network: false,
      budget: "standard",
      issued_at: proposal.issued_at,
      issued_epoch: epoch,
    });
  }

  const prevRows = new Map((prev?.owner_rows ?? []).map((r) => [r.kind, r]));
  const live = (k: OwnerRow["kind"]): boolean => inForce?.rows.has(k) ?? false;
  const rows: OwnerRow[] = [];
  if (ticks.owner_session) {
    const old = prevRows.get("owner_session");
    const dir = proposal.source.project_dir;
    if (old?.kind === "owner_session" && old.project_dir === dir && live("owner_session"))
      rows.push(old);
    else
      rows.push({
        kind: "owner_session",
        rev: old ? old.rev + 1 : 1,
        project_dir: dir,
        issued_at: proposal.issued_at,
        issued_epoch: epoch,
      });
  }
  if (ticks.owner_unconfined) {
    const old = prevRows.get("owner_unconfined");
    rows.push(
      old && live("owner_unconfined")
        ? old
        : {
            kind: "owner_unconfined",
            rev: old ? old.rev + 1 : 1,
            issued_at: proposal.issued_at,
            issued_epoch: epoch,
          },
    );
  }

  let approvers: ApproverKey[];
  if (prev) approvers = prev.approvers;
  else {
    const k = (base as { approver: ApproverKey }).approver;
    if (k.added_epoch !== epoch)
      fail("approver_epoch", "the first key must be added at this epoch");
    approvers = [k];
  }

  const parsed = GrantDocumentSchema.safeParse({
    v: 1,
    ai_id: proposal.ai_id,
    device_id: proposal.device_id,
    owner_id: proposal.owner_id,
    epoch,
    share_epoch: epoch,
    folded_rev_seq: proposal.folded_rev_seq,
    issued_at: proposal.issued_at,
    source: proposal.source,
    approvers,
    grants,
    ...(rows.length ? { owner_rows: rows } : {}),
  });
  if (!parsed.success)
    return fail(
      "invalid_document",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    );
  const document = parsed.data;
  if (prev) {
    const v = checkGrantSuccessor(prev, document);
    if (v.length) fail("invalid_document", `not a valid next document (${v.join(", ")})`);
  }
  return { document, canonical: canonicalGrantDocument(document) };
}

export function grantsOutsideProposal(doc: GrantDocument, proposal: MigrationProposal): string[] {
  const allowed = new Set([
    ...proposal.people.filter((p) => p.offerable).map((p) => p.grant_id),
    ...(proposal.keep_grant_ids ?? []),
  ]);
  return doc.grants.map((g) => g.grant_id).filter((id) => !allowed.has(id));
}

export function checkMigrationAnswer(
  base: MigrationBase,
  proposal: MigrationProposal,
  ticks: MigrationTicks,
  next_doc: string,
):
  | { ok: true; document: GrantDocument }
  | { ok: false; reason: "rebuild_failed" | "mismatch" | "outside_proposal" } {
  let built: MigrationBuildResult;
  try {
    built = buildMigrationDocument(base, proposal, ticks);
  } catch {
    return { ok: false, reason: "rebuild_failed" };
  }
  if (built.canonical !== next_doc) return { ok: false, reason: "mismatch" };
  if (grantsOutsideProposal(built.document, proposal).length)
    return { ok: false, reason: "outside_proposal" };
  return { ok: true, document: built.document };
}
