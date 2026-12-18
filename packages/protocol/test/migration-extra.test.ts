// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GrantDocumentSchema,
  canonicalGrantDocument,
  ownerUnconfinedAllowed,
  resolveOwnerSessionRow,
  type GrantDocument,
  type OwnerRow,
} from "../src/session/grant.js";
import { applyGrantRevocations, type RevocationBody } from "../src/session/grant-revocations.js";
import { GrantIndexResponseSchema } from "../src/session/grant-owner-wire.js";
import {
  ApproveMigrationRequestSchema,
  MigrationProposalSchema,
  MigrationReviewViewSchema,
  type MigrationProposal,
  type MigrationTicks,
} from "../src/session/migration.js";
import {
  MigrationBuildError,
  buildMigrationDocument,
  checkMigrationAnswer,
  type MigrationBase,
} from "../src/session/migration-doc.js";

interface Case {
  name: string;
  base: MigrationBase;
  proposal: MigrationProposal;
  ticks: MigrationTicks;
}
const vectors = JSON.parse(
  readFileSync(new URL("./vectors/migration-doc.json", import.meta.url), "utf8"),
) as { cases: Case[] };
const get = (n: string): Case => structuredClone(vectors.cases.find((c) => c.name === n)!);
const codeOf = (f: () => unknown): string | undefined => {
  try {
    f();
    return undefined;
  } catch (e) {
    expect(e).toBeInstanceOf(MigrationBuildError);
    return (e as MigrationBuildError).code;
  }
};
const U = (n: number) => `0193a5c2-7b1e-7000-8000-${n.toString(16).padStart(12, "0")}`;
const KEPT = U(0x201);

describe("the builder folds the revocation log, it does not just move folded_rev_seq", () => {
  const c = get("successor_keep_and_add");
  const prev = GrantDocumentSchema.parse((c.base as { document: GrantDocument }).document);
  const log = (...entries: object[]): RevocationBody => ({
    v: 1,
    ai_id: prev.ai_id,
    device_id: prev.device_id,
    seq: prev.folded_rev_seq + entries.length,
    entries: entries.map((e, i) => ({
      seq: prev.folded_rev_seq + 1 + i,
      at: "2026-11-21T09:00:00.000Z",
      ...e,
    })) as RevocationBody["entries"],
  });
  const folded = (l: RevocationBody): MigrationProposal => ({
    ...c.proposal,
    folded_rev_seq: l.seq,
  });
  const build = (l: RevocationBody | null, p: MigrationProposal = c.proposal) =>
    codeOf(() => buildMigrationDocument({ document: prev, log: l }, p, c.ticks));

  it("review proof: a grant revoked in the log cannot be kept, and the answer check refuses it", () => {
    const l = log({ kind: "revoke", grant_id: KEPT });
    const before = applyGrantRevocations(prev, l);
    expect(before.ok && before.grants.map((g) => g.grant_id)).toEqual([]);
    expect(build(l, folded(l))).toBe("keep_narrowed");
    const sneaky = buildMigrationDocument({ document: prev, log: null }, c.proposal, c.ticks);
    expect(
      checkMigrationAnswer({ document: prev, log: l }, folded(l), c.ticks, sneaky.canonical),
    ).toEqual({ ok: false, reason: "rebuild_failed" });
  });
  it("a lowered grant and any grant after a stop cannot be kept either", () => {
    const lower = log({ kind: "lower", grant_id: KEPT, budget: "light" });
    expect(build(lower, folded(lower))).toBe("keep_narrowed");
    const stop = log({ kind: "stop" });
    expect(build(stop, folded(stop))).toBe("keep_narrowed");
    for (const l of [lower, stop, log({ kind: "revoke", grant_id: KEPT })])
      expect(build(l, { ...folded(l), keep_grant_ids: [] })).toBeUndefined();
  });
  it("folded_rev_seq must be exactly what the log reached: not more, not less", () => {
    const l = log({ kind: "owner_off", row: "owner_unconfined" });
    expect(build(l, { ...c.proposal, folded_rev_seq: l.seq + 1 })).toBe("folded_rev_seq_mismatch");
    expect(build(l, { ...c.proposal, folded_rev_seq: prev.folded_rev_seq })).toBe(
      "folded_rev_seq_mismatch",
    );
    expect(build(l, folded(l))).toBeUndefined();
    expect(build(null, { ...c.proposal, folded_rev_seq: prev.folded_rev_seq + 1 })).toBe(
      "folded_rev_seq_mismatch",
    );
    expect(build(null)).toBeUndefined();
  });
  it("a log of another AI or device, or a widening one, is refused", () => {
    const other = { ...log({ kind: "stop" }), device_id: U(0x99) };
    expect(build(other, folded(other))).toBe("log_invalid");
    const wider = log({ kind: "lower", grant_id: KEPT, budget: "heavy" });
    expect(build(wider, folded(wider))).toBe("log_invalid");
  });
  it("an owner row turned off in the log and ticked again is a new revision, shown as a change", () => {
    const l = log({ kind: "owner_off", row: "owner_session" });
    const d = buildMigrationDocument({ document: prev, log: l }, folded(l), c.ticks).document;
    const old = prev.owner_rows![0]!;
    expect(d.owner_rows![0]).toMatchObject({
      kind: "owner_session",
      rev: old.rev + 1,
      issued_epoch: d.epoch,
    });
    const kept = buildMigrationDocument(
      { document: prev, log: null },
      c.proposal,
      c.ticks,
    ).document;
    expect(kept.owner_rows![0]).toEqual(old);
  });
  it("the window request carries the log next to prev", () => {
    const req = {
      v: 2,
      op: "approve_migration",
      nonce: "n0nce-0123456789abcdef",
      key_dir: "/k",
      prev: null,
      log: null,
      proposal: c.proposal,
      timeout_s: 600,
    };
    expect(ApproveMigrationRequestSchema.safeParse(req).success).toBe(true);
    const { log: _omit, ...noLog } = req;
    void _omit;
    expect(ApproveMigrationRequestSchema.safeParse(noLog).success).toBe(false);
  });
});

describe("names are signed exactly as the proposal gives them", () => {
  const withName = (name: string) => {
    const c = get("fresh_default_ticks");
    c.proposal.people[0]!.name = name;
    return c;
  };
  it("review proof: a name whose NFKC depends on the Unicode version is refused in the proposal", () => {
    const c = withName("\u{1CCD6}o");
    expect(MigrationProposalSchema.safeParse(c.proposal).success).toBe(false);
    expect(codeOf(() => buildMigrationDocument(c.base, c.proposal, c.ticks))).toBe("invalid_input");
  });
  it("NFD and compatibility spellings are refused; a recent code point without a decomposition is copied byte for byte", () => {
    expect(MigrationProposalSchema.safeParse(withName("Zoë").proposal).success).toBe(false);
    expect(MigrationProposalSchema.safeParse(withName("\uff2a\uff4f").proposal).success).toBe(
      false,
    );
    const c = withName("\u{1F6DC} Ana");
    const b = buildMigrationDocument(c.base, c.proposal, c.ticks);
    expect(b.canonical).toContain('"grantee_name":"\u{1F6DC} Ana"');
  });
  it("the owner's display name follows the same rule", () => {
    const c = get("fresh_default_ticks");
    expect(
      MigrationProposalSchema.safeParse({
        ...c.proposal,
        owner_display: { ...c.proposal.owner_display, name: "Zoë" },
      }).success,
    ).toBe(false);
  });
});

describe("owner rows given to the evaluator must be rows of the signed document", () => {
  const c = get("fresh_nothing_ticked");
  const bare = buildMigrationDocument(c.base, c.proposal, c.ticks).document;
  const row: OwnerRow = {
    kind: "owner_session",
    rev: 1,
    project_dir: bare.source!.project_dir,
    issued_at: bare.issued_at,
    issued_epoch: bare.epoch,
  };
  const ctx = {
    document: bare,
    owner_rows: [row],
    store_state: "ok",
    sharing: true,
    sender: { id: bare.owner_id, type: "human" },
    target: bare.source!,
  } as const;
  it("review proof: a row absent from the document is refused", () => {
    expect(bare.owner_rows).toBeUndefined();
    expect(resolveOwnerSessionRow(ctx)).toEqual({ ok: false, reason: "invalid_context" });
  });
  it("a row that differs from the signed one in any field is refused; the signed row works", () => {
    const signed = { ...bare, owner_rows: [row] };
    expect(resolveOwnerSessionRow({ ...ctx, document: signed })).toMatchObject({ ok: true });
    expect(
      resolveOwnerSessionRow({ ...ctx, document: signed, owner_rows: [{ ...row, rev: 2 }] }),
    ).toEqual({ ok: false, reason: "invalid_context" });
  });
  it("the same for owner_unconfined", () => {
    const u: OwnerRow = {
      kind: "owner_unconfined",
      rev: 1,
      issued_at: bare.issued_at,
      issued_epoch: bare.epoch,
    };
    expect(ownerUnconfinedAllowed({ store_state: "ok", document: bare, owner_rows: [u] })).toBe(
      false,
    );
    expect(
      ownerUnconfinedAllowed({
        store_state: "ok",
        document: { ...bare, owner_rows: [u] },
        owner_rows: [u],
      }),
    ).toBe(true);
  });
  it("canonical bytes of a document are unaffected", () => {
    expect(canonicalGrantDocument(bare)).not.toContain("owner_rows");
  });
});

describe("an unreadable migration block does not break the grants answer", () => {
  const view = {
    generation: 1,
    window: "x",
    people: [],
    owner_rows: { owner_session: "on", owner_unconfined: "off" },
    folders_set_aside: [],
    tool_entries: [],
    old_version_running: [],
    approval_key_renewed: false,
    second_ai_notice: false,
    failed_steps: [],
    older_version_changes: [],
    done: false,
  };
  it("review proof: a block without `done` reads as null, the rest of the answer stays", () => {
    const noDone: Record<string, unknown> = { ...view };
    delete noDone.done;
    expect(MigrationReviewViewSchema.safeParse(noDone).success).toBe(false);
    const r = GrantIndexResponseSchema.safeParse({
      v: 1,
      index: null,
      reported_at: null,
      migration: noDone,
    });
    expect(r.success).toBe(true);
    expect(r.success && r.data.migration).toBeNull();
    for (const junk of [42, "x", [], { owner_rows: 1 }])
      expect(
        GrantIndexResponseSchema.parse({ v: 1, index: null, reported_at: null, migration: junk })
          .migration,
      ).toBeNull();
    expect(
      GrantIndexResponseSchema.parse({ v: 1, index: null, reported_at: null, migration: view })
        .migration,
    ).toMatchObject({ window: "unknown" });
  });
});
