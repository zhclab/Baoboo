// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GrantDocumentSchema,
  canonicalGrantDocument,
  checkGrantSuccessor,
  describeGrantChanges,
  grantSigningBytes,
  ownerUnconfinedAllowed,
  parseSignedGrantDocument,
  resolveOwnerSessionRow,
  type ApproverKey,
  type GrantDocument,
  type OwnerRow,
} from "../src/session/grant.js";
import { applyGrantRevocations, RevocationBodySchema } from "../src/session/grant-revocations.js";
import { resolveEffectiveGrant } from "../src/session/grant-policy.js";
import { GrantIndexReportSchema } from "../src/session/grant-wire.js";
import { GrantIndexResponseSchema } from "../src/session/grant-owner-wire.js";
import {
  ApproveMigrationRequestSchema,
  ApproveMigrationResponseSchema,
  ClientTooOldDetailsSchema,
  LEGACY_CUTOFF_RULE,
  LEGACY_CUTOFF_TEXT,
  MIGRATION_DEVICE_ROUTES,
  MigrationProposalSchema,
  MigrationReviewSchema,
  MigrationReviewViewSchema,
  MigrationTicksSchema,
  PutVersionFloorRequestSchema,
  VersionFloorResponseSchema,
  compareClientVersions,
  defaultMigrationTicks,
  legacyCutoffText,
  parseApproveMigrationResponse,
  versionFloorSigningInput,
  type MigrationProposal,
  type MigrationTicks,
} from "../src/session/migration.js";
import {
  MigrationBuildError,
  buildMigrationDocument,
  checkMigrationAnswer,
  grantsOutsideProposal,
  type MigrationBase,
} from "../src/session/migration-doc.js";
import { WAKE_RULES, WakeRuleTolerantSchema } from "../src/wakes.js";
import * as publicGrants from "../src/grants.js";

interface Case {
  name: string;
  note: string;
  base: MigrationBase;
  proposal: MigrationProposal;
  ticks: MigrationTicks;
  expect: { canonical: string; doc_sha256: string } | { error: MigrationBuildError["code"] };
}
const vectors = JSON.parse(
  readFileSync(new URL("./vectors/migration-doc.json", import.meta.url), "utf8"),
) as { cases: Case[] };
const byName = new Map(vectors.cases.map((c) => [c.name, c]));
const get = (n: string): Case => byName.get(n)!;
const canonicalOf = (n: string): string => (get(n).expect as { canonical: string }).canonical;

function reverseKeys(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(reverseKeys);
  if (x && typeof x === "object")
    return Object.fromEntries(
      Object.keys(x)
        .reverse()
        .map((k) => [k, reverseKeys((x as Record<string, unknown>)[k])]),
    );
  return x;
}
function run(c: Pick<Case, "base" | "proposal" | "ticks">) {
  try {
    const r = buildMigrationDocument(c.base, c.proposal, c.ticks);
    return {
      canonical: r.canonical,
      doc_sha256: createHash("sha256").update(r.canonical, "utf8").digest("hex"),
    };
  } catch (e) {
    expect(e).toBeInstanceOf(MigrationBuildError);
    return { error: (e as MigrationBuildError).code };
  }
}

const fresh = get("fresh_default_ticks");
const proposal = MigrationProposalSchema.parse(fresh.proposal);
const approver = (fresh.base as { approver: ApproverKey }).approver;
const source = proposal.source;
const U = (n: number) => `0193a5c2-7b1e-7000-8000-${n.toString(16).padStart(12, "0")}`;

describe("shared vectors (TypeScript half of T-)", () => {
  it("has the cases the Swift helper must also pass", () => {
    expect(vectors.cases.length).toBeGreaterThanOrEqual(20);
    expect(vectors.cases.filter((c) => "error" in c.expect).length).toBeGreaterThanOrEqual(10);
  });
  it.each(vectors.cases.map((c) => [c.name, c] as const))("%s", (_n, c) => {
    expect(run(c)).toEqual(c.expect);
  });
  it.each(vectors.cases.map((c) => [c.name, c] as const))(
    "%s: the same with every key order reversed",
    (_n, c) => {
      expect(run(reverseKeys(c) as Case)).toEqual(c.expect);
    },
  );
  it("the ticks' order does not matter", () => {
    const c = get("fresh_all_offerable_and_unconfined");
    expect(run({ ...c, ticks: { ...c.ticks, people: [...c.ticks.people].reverse() } })).toEqual(
      c.expect,
    );
  });
  it("names are signed byte for byte: NFC is copied, NFD and compatibility forms are refused; a path is never normalised", () => {
    expect(canonicalOf("unicode_nfc")).toContain('"grantee_name":"Zo\u00eb Caf\u00e9"');
    expect(get("unicode_nfd").expect).toEqual({ error: "invalid_input" });
    expect(get("unicode_compat").expect).toEqual({ error: "invalid_input" });
    expect(get("err_name_unstable_nfkc").expect).toEqual({ error: "invalid_input" });
    expect(canonicalOf("name_recent_code_point")).toContain('"grantee_name":"\u{1F6DC} Ana"');
    expect(canonicalOf("path_nfd_is_another_path")).not.toBe(canonicalOf("fresh_default_ticks"));
    expect(canonicalOf("path_nfd_is_another_path")).toContain("cafe\u0301");
  });
  it("every expected canonical text parses as itself and can be signed and read back", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    for (const c of vectors.cases) {
      if (!("canonical" in c.expect)) continue;
      const s = sign(null, grantSigningBytes(c.expect.canonical), privateKey).toString("base64url");
      const doc = GrantDocumentSchema.parse(JSON.parse(c.expect.canonical));
      const r = parseSignedGrantDocument({
        doc: c.expect.canonical,
        sig: { key_id: doc.approvers[0]!.key_id, alg: "ed25519", sig: s },
      });
      expect(r.ok, c.name).toBe(true);
    }
  });
});

describe("buildMigrationDocument", () => {
  const doc = (n: string) => GrantDocumentSchema.parse(JSON.parse(canonicalOf(n)));
  it("one Ask / Standard / no-network grant per ticked offerable person, for every chat, in the shared project", () => {
    const d = doc("fresh_default_ticks");
    expect(d.grants.map((g) => g.grantee).sort()).toEqual([U(0x101), U(0x103)]);
    for (const g of d.grants) {
      expect(g).toMatchObject({
        level: "ask",
        budget: "standard",
        tool_network: false,
        rev: 1,
        issued_epoch: 3,
        project_dir: source.project_dir,
      });
      expect(g.conversation_id).toBeUndefined();
    }
    expect(d).toMatchObject({ epoch: 3, share_epoch: 3, source, approvers: [approver] });
    expect(d.owner_rows).toEqual([
      {
        kind: "owner_session",
        rev: 1,
        project_dir: source.project_dir,
        issued_at: proposal.issued_at,
        issued_epoch: 3,
      },
    ]);
    expect(d.grants.some((g) => g.grantee === d.owner_id)).toBe(false);
  });
  it("nothing ticked: no grants and no owner_rows field (the bytes a pre-reader knows)", () => {
    const text = canonicalOf("fresh_nothing_ticked");
    expect(text).not.toContain("owner_rows");
    expect(doc("fresh_nothing_ticked").grants).toEqual([]);
  });
  it("is pure: the same input gives the same bytes and the input is not changed", () => {
    const input = structuredClone(fresh);
    const a = buildMigrationDocument(input.base, input.proposal, input.ticks).canonical;
    const b = buildMigrationDocument(input.base, input.proposal, input.ticks).canonical;
    expect(a).toBe(b);
    expect(input).toEqual(fresh);
  });
  it("never yields a grant the proposal did not contain, for every tick pattern (property)", () => {
    const people = proposal.people;
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 300; i++) {
      const picked = people.filter(() => rnd() < 0.5).map((p) => p.actor_id);
      if (rnd() < 0.2) picked.push(U(0x900 + i));
      const ticks = { people: picked, owner_session: rnd() < 0.5, owner_unconfined: rnd() < 0.5 };
      let built: GrantDocument | undefined;
      try {
        built = buildMigrationDocument({ approver }, proposal, ticks).document;
      } catch (e) {
        expect((e as MigrationBuildError).code).toMatch(/^tick_(outside_proposal|not_offerable)$/);
        const offerable = new Set(people.filter((p) => p.offerable).map((p) => p.actor_id));
        expect(picked.some((id) => !offerable.has(id))).toBe(true);
        continue;
      }
      expect(grantsOutsideProposal(built, proposal)).toEqual([]);
      expect(built.grants.map((g) => g.grantee).sort()).toEqual([...picked].sort());
      for (const g of built.grants)
        expect(people.find((p) => p.actor_id === g.grantee)!.offerable).toBe(true);
      expect((built.owner_rows ?? []).map((r) => r.kind)).toEqual(
        [
          ticks.owner_session ? "owner_session" : null,
          ticks.owner_unconfined ? "owner_unconfined" : null,
        ].filter(Boolean),
      );
    }
  });
  it("a successor is a valid next document that keeps the owner row unchanged or raises its rev", () => {
    const c = get("successor_keep_and_add");
    const prev = (c.base as { document: GrantDocument }).document;
    expect(checkGrantSuccessor(prev, doc("successor_keep_and_add"))).toEqual([]);
    expect(doc("successor_keep_and_add").owner_rows).toEqual(prev.owner_rows);
    const moved = doc("successor_new_project");
    expect(checkGrantSuccessor(prev, moved)).toEqual([]);
    expect(moved.owner_rows![0]).toMatchObject({ rev: 2, issued_epoch: 4 });
    expect(doc("successor_owner_off").owner_rows).toBeUndefined();
  });
});

describe("checkMigrationAnswer (the caller's half of the migration answer rules)", () => {
  const ticks = fresh.ticks;
  const good = canonicalOf("fresh_default_ticks");
  it("accepts exactly the rebuilt bytes", () => {
    expect(checkMigrationAnswer({ approver }, proposal, ticks, good)).toMatchObject({ ok: true });
  });
  it("refuses a document that differs by one grant, or by one byte", () => {
    const d = GrantDocumentSchema.parse(JSON.parse(good));
    const extra = {
      ...d.grants[0]!,
      grant_id: U(0x2ee),
      grantee: U(0x1ee),
    };
    const wider = canonicalGrantDocument({ ...d, grants: [...d.grants, extra] });
    expect(checkMigrationAnswer({ approver }, proposal, ticks, wider)).toEqual({
      ok: false,
      reason: "mismatch",
    });
    const lessTicked = canonicalOf("fresh_nothing_ticked");
    expect(checkMigrationAnswer({ approver }, proposal, ticks, lessTicked)).toMatchObject({
      ok: false,
    });
    expect(checkMigrationAnswer({ approver }, proposal, ticks, good + " ")).toMatchObject({
      ok: false,
      reason: "mismatch",
    });
  });
  it("refuses ticks that name someone outside the proposal", () => {
    expect(
      checkMigrationAnswer(
        { approver },
        proposal,
        { ...ticks, people: [...ticks.people, U(0x999)] },
        good,
      ),
    ).toEqual({ ok: false, reason: "rebuild_failed" });
  });
  it("grantsOutsideProposal names grants that are neither a person's nor kept", () => {
    const d = GrantDocumentSchema.parse(JSON.parse(good));
    expect(
      grantsOutsideProposal({ ...d, grants: [{ ...d.grants[0]!, grant_id: U(0x2ee) }] }, proposal),
    ).toEqual([U(0x2ee)]);
    const p4 = proposal.people.find((p) => !p.offerable)!;
    expect(
      grantsOutsideProposal(
        { ...d, grants: [{ ...d.grants[0]!, grant_id: p4.grant_id }] },
        proposal,
      ),
    ).toEqual([p4.grant_id]);
  });
});

describe("the proposal", () => {
  const person = proposal.people[0]!;
  const withPerson = (p: Record<string, unknown>) =>
    MigrationProposalSchema.safeParse({ ...proposal, people: [{ ...person, ...p }] }).success;
  it("ticks only window origins on offerable hosts; every other origin starts unticked with its reason", () => {
    for (const origin of ["helper-dialog", "native-dialog", "setup-dialog", "terminal"]) {
      expect(withPerson({ origin, default_tick: true, reason: undefined })).toBe(true);
      expect(withPerson({ origin, default_tick: false, reason: "added_without_window" })).toBe(
        false,
      );
    }
    for (const origin of ["cli-allow", "cli-seed", "desktop-accept", "desktop-dialog", "none"]) {
      expect(withPerson({ origin, default_tick: true, reason: undefined })).toBe(false);
      expect(withPerson({ origin, default_tick: false, reason: "added_without_window" })).toBe(
        true,
      );
    }
    expect(withPerson({ offerable: false, default_tick: true, reason: undefined })).toBe(false);
    expect(withPerson({ offerable: false, default_tick: false, reason: "not_offerable" })).toBe(
      true,
    );
    expect(withPerson({ origin: "something-new" })).toBe(false);
  });
  it("refuses the owner as a person, repeats, a missing source, and other owner defaults", () => {
    expect(withPerson({ actor_id: proposal.owner_id })).toBe(false);
    expect(
      MigrationProposalSchema.safeParse({ ...proposal, people: [person, person] }).success,
    ).toBe(false);
    expect(
      MigrationProposalSchema.safeParse({
        ...proposal,
        people: [person, { ...proposal.people[1]!, grant_id: person.grant_id }],
      }).success,
    ).toBe(false);
    const noSource: Record<string, unknown> = { ...proposal };
    delete noSource.source;
    expect(MigrationProposalSchema.safeParse(noSource).success).toBe(false);
    expect(
      MigrationProposalSchema.safeParse({
        ...proposal,
        owner: { session_default: true, unconfined_default: true },
      }).success,
    ).toBe(false);
    expect(withPerson({ name: "a​b" })).toBe(false);
    expect(withPerson({ name: " Zoe" })).toBe(false);
  });
  it("the window starts with the default ticks", () => {
    expect(defaultMigrationTicks(proposal)).toEqual(fresh.ticks);
  });
});

describe("the approve_migration window", () => {
  const req = {
    v: 2,
    op: "approve_migration",
    nonce: "n0nce-0123456789abcdef",
    key_dir: "/Users/zoe/.baoboo/agents/x",
    prev: null,
    log: null,
    proposal,
    timeout_s: 600,
  };
  it("a request carries the proposal and never a document or ticks", () => {
    expect(ApproveMigrationRequestSchema.safeParse(req).success).toBe(true);
    expect(ApproveMigrationRequestSchema.safeParse({ ...req, next_doc: "{}" }).success).toBe(false);
    expect(ApproveMigrationRequestSchema.safeParse({ ...req, ticks: fresh.ticks }).success).toBe(
      false,
    );
    expect(ApproveMigrationRequestSchema.safeParse({ ...req, op: "approve" }).success).toBe(false);
  });
  const allow = {
    nonce: req.nonce,
    decision: "allow",
    ticks: fresh.ticks,
    next_doc: canonicalOf("fresh_default_ticks"),
    sig: { key_id: approver.key_id, alg: "ed25519", sig: "A".repeat(85) + "A" },
  };
  it("an answer is read only when it is one valid line with this nonce; anything else is Not now", () => {
    expect(parseApproveMigrationResponse(JSON.stringify(allow) + "\n", req.nonce)).toMatchObject({
      decision: "allow",
    });
    const deny = { nonce: req.nonce, decision: "deny" };
    for (const out of [
      "",
      JSON.stringify(allow) + "\n" + JSON.stringify(allow),
      JSON.stringify({ ...allow, nonce: "another-nonce-0123456" }),
      JSON.stringify({ ...allow, doc: "{}" }),
      JSON.stringify({ ...allow, ticks: { ...allow.ticks, extra: 1 } }),
      JSON.stringify({ ...allow, decision: "yes" }),
      "{not json",
    ])
      expect(parseApproveMigrationResponse(out, req.nonce)).toEqual(deny);
    expect(ApproveMigrationResponseSchema.safeParse(deny).success).toBe(true);
  });
  it("ticks refuse repeats and unknown fields", () => {
    expect(MigrationTicksSchema.safeParse({ ...fresh.ticks, people: [U(1), U(1)] }).success).toBe(
      false,
    );
    expect(MigrationTicksSchema.safeParse({ ...fresh.ticks, level: "codrive" }).success).toBe(
      false,
    );
  });
});

describe("owner rows in the grant document", () => {
  const grantV1 = JSON.parse(
    readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8"),
  ) as { document: GrantDocument; canonical: string };
  const base = GrantDocumentSchema.parse(grantV1.document);
  const session: OwnerRow = {
    kind: "owner_session",
    rev: 1,
    project_dir: base.source!.project_dir,
    issued_at: base.issued_at,
    issued_epoch: 1,
  };
  const unconfined: OwnerRow = {
    kind: "owner_unconfined",
    rev: 1,
    issued_at: base.issued_at,
    issued_epoch: 1,
  };
  const ok = (d: unknown) => GrantDocumentSchema.safeParse(d).success;
  it("a document without the field parses and encodes exactly as before", () => {
    expect(canonicalGrantDocument(base)).toBe(grantV1.canonical);
    expect(grantV1.canonical).not.toContain("owner_rows");
  });
  it("rows are sorted by kind in the canonical text; at most one of each; never empty", () => {
    const a = canonicalGrantDocument({ ...base, owner_rows: [unconfined, session] });
    expect(a).toBe(canonicalGrantDocument({ ...base, owner_rows: [session, unconfined] }));
    expect(a.indexOf('"owner_session"')).toBeLessThan(a.indexOf('"owner_unconfined"'));
    expect(ok({ ...base, owner_rows: [session, session] })).toBe(false);
    expect(ok({ ...base, owner_rows: [] })).toBe(false);
    expect(ok({ ...base, owner_rows: [{ ...session, kind: "owner_codrive" }] })).toBe(false);
    expect(ok({ ...base, owner_rows: [{ ...unconfined, project_dir: "/x" }] })).toBe(false);
    expect(ok({ ...base, owner_rows: [{ ...session, level: "codrive" }] })).toBe(false);
  });
  it("owner_session must name the shared session's project and needs a shared session", () => {
    expect(ok({ ...base, owner_rows: [{ ...session, project_dir: "/elsewhere" }] })).toBe(false);
    const noSource: Record<string, unknown> = { ...base };
    delete noSource.source;
    expect(ok({ ...noSource, grants: [], owner_rows: [session] })).toBe(false);
    expect(ok({ ...noSource, grants: [], owner_rows: [unconfined] })).toBe(true);
    expect(ok({ ...base, owner_rows: [{ ...session, issued_epoch: 2 }] })).toBe(false);
  });
  it("successor rules: unchanged keeps rev, changed raises it, new starts at 1 at this epoch", () => {
    const prev = { ...base, owner_rows: [session] };
    const next = { ...prev, epoch: 2 };
    expect(checkGrantSuccessor(prev, next)).toEqual([]);
    expect(checkGrantSuccessor(prev, { ...next, owner_rows: [{ ...session, rev: 2 }] })).toContain(
      "owner_row_rev",
    );
    expect(
      checkGrantSuccessor(prev, {
        ...next,
        owner_rows: [session, { ...unconfined, issued_epoch: 1 }],
      }),
    ).toContain("owner_row_issued_epoch");
    expect(
      checkGrantSuccessor(prev, {
        ...next,
        owner_rows: [session, { ...unconfined, issued_epoch: 2 }],
      }),
    ).toEqual([]);
    expect(
      checkGrantSuccessor(undefined, { ...base, owner_rows: [{ ...session, rev: 2 }] }),
    ).toContain("owner_row_rev");
  });
  it("the window sees adding a row as a change, removing one as narrowing", () => {
    const prev = { ...base, owner_rows: [session] };
    expect(
      describeGrantChanges(prev, { ...base, epoch: 2, owner_rows: [session, unconfined] }),
    ).toEqual([{ kind: "owner_row_added", row: unconfined }]);
    expect(describeGrantChanges(prev, { ...base, epoch: 2 })).toEqual([
      { kind: "owner_row_removed", row: session },
    ]);
    const later = { ...session, rev: 2, issued_at: "2026-11-12T12:00:00.000Z", issued_epoch: 2 };
    expect(describeGrantChanges(prev, { ...base, epoch: 2, owner_rows: [later] })).toEqual([
      { kind: "owner_row_changed", before: session, after: later, widening: true },
    ]);
  });

  describe("owner_off in the revocation log (narrowing only)", () => {
    const doc = { ...base, owner_rows: [session, unconfined] };
    const log = (entries: unknown[]) => ({
      v: 1,
      ai_id: doc.ai_id,
      device_id: doc.device_id,
      seq: entries.length,
      entries,
    });
    const at = base.issued_at;
    it("removes exactly that row", () => {
      const r = applyGrantRevocations(
        doc,
        log([{ seq: 1, at, kind: "owner_off", row: "owner_session" }]),
      );
      expect(r).toMatchObject({ ok: true, owner_rows: [unconfined], grants: doc.grants });
      const r2 = applyGrantRevocations(
        doc,
        log([
          { seq: 1, at, kind: "owner_off", row: "owner_unconfined" },
          { seq: 2, at, kind: "owner_off", row: "owner_unconfined" },
        ]),
      );
      expect(r2).toMatchObject({ ok: true, owner_rows: [session] });
    });
    it("stop removes both rows with every grant", () => {
      expect(applyGrantRevocations(doc, log([{ seq: 1, at, kind: "stop" }]))).toMatchObject({
        ok: true,
        grants: [],
        owner_rows: [],
        stopped: true,
      });
    });
    it("cannot add a row or name an unknown one", () => {
      for (const e of [
        { seq: 1, at, kind: "owner_on", row: "owner_session" },
        { seq: 1, at, kind: "owner_off", row: "owner_codrive" },
        { seq: 1, at, kind: "owner_off" },
        { seq: 1, at, kind: "owner_off", row: "owner_session", project_dir: "/x" },
      ])
        expect(RevocationBodySchema.safeParse(log([e])).success).toBe(false);
      expect(applyGrantRevocations(doc, log([]))).toMatchObject({
        ok: true,
        owner_rows: [session, unconfined],
      });
    });
  });

  describe("evaluation: the owner row is the owner's own path, never a level", () => {
    const doc = { ...base, owner_rows: [session] };
    const ctx = {
      document: doc,
      owner_rows: [session],
      store_state: "ok",
      sharing: true,
      sender: { id: doc.owner_id, type: "human" },
      target: doc.source!,
    } as const;
    it("the owner, as a person, into the shared session", () => {
      expect(resolveOwnerSessionRow(ctx)).toEqual({ ok: true, row: session });
      expect(resolveOwnerSessionRow({ ...ctx, origin_human_id: doc.owner_id })).toMatchObject({
        ok: true,
      });
    });
    it("refuses a friend, the owner's own AI, a relay, another session, a row turned off, and an unusable store", () => {
      const friend = doc.grants[0]!.grantee;
      expect(resolveOwnerSessionRow({ ...ctx, sender: { id: friend, type: "human" } })).toEqual({
        ok: false,
        reason: "not_the_owner",
      });
      expect(
        resolveOwnerSessionRow({ ...ctx, sender: { id: doc.owner_id, type: "agent" } }),
      ).toEqual({
        ok: false,
        reason: "not_the_owner",
      });
      expect(resolveOwnerSessionRow({ ...ctx, origin_human_id: friend })).toEqual({
        ok: false,
        reason: "relayed",
      });
      expect(
        resolveOwnerSessionRow({ ...ctx, target: { ...doc.source!, native_session_id: "other" } }),
      ).toEqual({ ok: false, reason: "not_the_source" });
      expect(
        resolveOwnerSessionRow({
          ...ctx,
          target: { ...doc.source!, project_dir: "/projects/café" },
        }),
      ).toEqual({ ok: false, reason: "not_the_source" });
      expect(resolveOwnerSessionRow({ ...ctx, owner_rows: [] })).toEqual({
        ok: false,
        reason: "row_off",
      });
      expect(resolveOwnerSessionRow({ ...ctx, store_state: "damaged" })).toEqual({
        ok: false,
        reason: "grant_store_unavailable",
      });
      expect(resolveOwnerSessionRow({ ...ctx, sharing: false })).toEqual({
        ok: false,
        reason: "sharing_stopped",
      });
      expect(resolveOwnerSessionRow({ ...ctx, extra: true })).toEqual({
        ok: false,
        reason: "invalid_context",
      });
    });
    it("does not count as the owner's grant: a level needs a grant, also for a relay the owner started", () => {
      const p = {
        document: { ...doc, grants: [] },
        store_state: "ok",
        sharing: true,
        conversation_id: doc.grants[0]!.conversation_id!,
        conversation_type: "dm",
        project_dir: doc.source!.project_dir,
        now: "2026-11-14T12:00:00.000Z",
        host_levels: {
          ask: { state: "supported" },
          sandbox: { state: "supported" },
          codrive: { state: "supported" },
        },
      } as const;
      expect(resolveEffectiveGrant({ ...p, sender: { id: doc.owner_id, type: "human" } })).toEqual({
        ok: false,
        reason: "no_grant",
      });
      const ownersAi = U(0x777);
      const relay = {
        ...p,
        document: {
          ...p.document,
          grants: [{ ...doc.grants[0]!, grantee: ownersAi, level: "codrive" as const }],
        },
        sender: { id: ownersAi, type: "agent" },
        origin_human_id: doc.owner_id,
      } as const;
      expect(resolveEffectiveGrant(relay)).toEqual({ ok: false, reason: "no_grant" });
    });
    it("background tasks leave the sandbox only with owner_unconfined in force", () => {
      const both = { ...doc, owner_rows: [session, unconfined] };
      expect(
        ownerUnconfinedAllowed({ store_state: "ok", document: doc, owner_rows: [session] }),
      ).toBe(false);
      expect(
        ownerUnconfinedAllowed({ store_state: "ok", document: both, owner_rows: [session] }),
      ).toBe(false);
      expect(
        ownerUnconfinedAllowed({
          store_state: "ok",
          document: both,
          owner_rows: [session, unconfined],
        }),
      ).toBe(true);
      expect(
        ownerUnconfinedAllowed({
          store_state: "rolled_back",
          document: both,
          owner_rows: [unconfined],
        }),
      ).toBe(false);
    });
  });
});

describe("the review block (§3.5)", () => {
  const review = {
    generation: 1,
    window: "pending",
    people: [
      { actor_id: U(0x101), status: "waiting" },
      { actor_id: U(0x102), status: "unticked", reason: "added_without_window" },
      { actor_id: U(0x104), status: "not_offerable" },
    ],
    owner_rows: { owner_session: "pending", owner_unconfined: "off" },
    folders_set_aside: [{ conversation_id: U(0xc01), label: U(0xc01), reason: "several_ais" }],
    tool_entries: [
      { app: "claude_code", result: "updated" },
      { app: "codex", result: "starts_something_else" },
      { app: "claude_code", result: "failed", failed_starts: 3 },
    ],
    old_version_running: [{ project_label: "café", since: "2026-11-20T09:30:00.000Z" }],
    approval_key_renewed: false,
    second_ai_notice: true,
    failed_steps: [{ step: "tool_entries", attempts: 3 }],
    older_version_changes: [{ change: "list_changed", found_at: "2026-11-21T09:30:00.000Z" }],
    done: false,
  };
  const report = {
    v: 1,
    epoch: 1,
    share_epoch: 1,
    sharing: true,
    host: "claude-code",
    host_version: "2.1.323",
    levels: {
      ask: { state: "supported" },
      sandbox: { state: "unsupported" },
      codrive: { state: "unsupported" },
    },
    grants: [],
    pending_changes: [],
  };
  it("rides in the grants-index report, which still parses without it", () => {
    expect(GrantIndexReportSchema.safeParse(report).success).toBe(true);
    expect(GrantIndexReportSchema.safeParse({ ...report, migration: review }).success).toBe(true);
  });
  it("device input is strict: no paths, no unknown fields or values, no message text", () => {
    const bad = [
      { ...review, people: [{ ...review.people[0], name: "Zoe" }] },
      { ...review, folders_set_aside: [{ label: "/Users/zoe/Baoboo/x", reason: "no_ai" }] },
      {
        ...review,
        old_version_running: [
          { project_label: "a/b", since: review.old_version_running[0]!.since },
        ],
      },
      { ...review, window: "maybe" },
      { ...review, failed_steps: [{ step: "step_14", attempts: 1 }] },
      { ...review, text: "secret" },
    ];
    for (const b of bad) expect(MigrationReviewSchema.safeParse(b).success).toBe(false);
  });
  it("the owner's view is tolerant: unknown values read as unknown, unknown fields and unreadable items are dropped", () => {
    const newer = {
      ...review,
      window: "reopened_by_phone",
      people: [
        ...review.people,
        { actor_id: "not-an-id", status: "waiting" },
        { actor_id: U(0x105), status: "frozen", extra: 1 },
      ],
      tool_entries: [{ app: "new_app", result: "updated" }],
      future_item: [1, 2],
    };
    const v = MigrationReviewViewSchema.parse(newer);
    expect(v.window).toBe("unknown");
    expect(v.people).toHaveLength(4);
    expect(v.people[3]).toEqual({ actor_id: U(0x105), status: "unknown" });
    expect(v.tool_entries[0]!.app).toBe("unknown");
    expect("future_item" in v).toBe(false);
    const res = GrantIndexResponseSchema.parse({
      v: 1,
      index: null,
      reported_at: null,
      migration: newer,
    });
    expect(res.migration?.window).toBe("unknown");
    expect(
      GrantIndexResponseSchema.parse({ v: 1, index: null, reported_at: null }).migration,
    ).toBeUndefined();
  });
});

describe("the version floor (§2.4 step 3)", () => {
  const body = {
    v: 1,
    device_id: U(2),
    version: "0.3.0",
    signed_at: "2026-11-20T09:30:00.000Z",
    signature: "A".repeat(86),
  };
  it("route, body and the exact signed bytes", () => {
    const r = MIGRATION_DEVICE_ROUTES.version_floor_put;
    expect([r.method, r.path, r.auth]).toEqual([
      "PUT",
      "/v1/agents/devices/self/version-floor",
      "agent",
    ]);
    expect(PutVersionFloorRequestSchema.safeParse(body).success).toBe(true);
    for (const bad of [
      { ...body, version: "0.3" },
      { ...body, version: "00.3.0" },
      { ...body, version: "0.3.0-beta" },
      { ...body, device_id: "x" },
      { ...body, floor: "9.9.9" },
    ])
      expect(PutVersionFloorRequestSchema.safeParse(bad).success).toBe(false);
    expect(versionFloorSigningInput(body)).toBe(
      `baoboo-version-floor/v1\ndevice=${U(2)}\nversion=0.3.0\nat=2026-11-20T09:30:00.000Z`,
    );
  });
  it("the answer is read tolerantly and versions compare as numbers", () => {
    expect(
      VersionFloorResponseSchema.parse({
        v: 1,
        device_id: U(2),
        highest_client_version: "0.3.0",
        extra: 1,
      }),
    ).toEqual({ v: 1, device_id: U(2), highest_client_version: "0.3.0" });
    expect(compareClientVersions("0.2.10", "0.3.0")).toBeLessThan(0);
    expect(compareClientVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareClientVersions("0.3.0", "0.3.0")).toBe(0);
    expect(
      ClientTooOldDetailsSchema.safeParse({ reason: "client_too_old", minimum_version: "0.3.0" })
        .success,
    ).toBe(true);
  });
});

describe("legacy_cutoff", () => {
  it("is a wake rule an old client reads tolerantly", () => {
    expect(WAKE_RULES).toContain(LEGACY_CUTOFF_RULE);
    expect(WakeRuleTolerantSchema.parse("legacy_cutoff")).toBe("legacy_cutoff");
  });
  it("its sentences are plain English without the forbidden words", () => {
    const texts = [legacyCutoffText({ owner: "Zoe", ai: "Max" }), LEGACY_CUTOFF_TEXT];
    expect(texts[0]).toBe("Zoe's computer needs a Baoboo update before you can use Max.");
    for (const t of texts) expect(t).not.toMatch(/\b(bind|roster|daemon|wake)/i);
  });
});

describe("public entry", () => {
  it("publishes the migration formats through @baoboo/protocol/grants", () => {
    for (const name of [
      "buildMigrationDocument",
      "MigrationProposalSchema",
      "ApproveMigrationRequestSchema",
      "MigrationReviewSchema",
      "PutVersionFloorRequestSchema",
      "resolveOwnerSessionRow",
    ])
      expect(name in publicGrants, name).toBe(true);
  });
});
