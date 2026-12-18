// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GRANT_DOCUMENT_WRITE_ORDER,
  GrantDocumentSchema,
  REVOCATION_LOG_WRITE_ORDER,
  planGrantStoreRecovery,
  wideningGrantFields,
  type GrantAnchor,
  type GrantStoreFiles,
} from "../src/session/grant.js";
import {
  BUDGET_ORDER,
  BUDGET_PRESETS,
  GRANT_LEVELS,
  LEVEL_ORDER,
  compareBudgets,
  compareLevels,
  lowerBudget,
  lowerLevel,
  type BudgetPreset,
  type GrantLevel,
} from "../src/session/levels.js";
import { applyGrantRevocations } from "../src/session/grant-revocations.js";
import { groupContextVisible, resolveEffectiveGrant } from "../src/session/grant-policy.js";

const doc = GrantDocumentSchema.parse(
  JSON.parse(readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8")).document,
);
const g = doc.grants[0]!;

describe("normative order: ask < sandbox < codrive, light < standard < heavy", () => {
  it("pins the ranks", () => {
    expect(LEVEL_ORDER).toEqual({ ask: 0, sandbox: 1, codrive: 2 });
    expect(BUDGET_ORDER).toEqual({ light: 0, standard: 1, heavy: 2 });
    expect(Object.isFrozen(LEVEL_ORDER) && Object.isFrozen(BUDGET_ORDER)).toBe(true);
    expect([...GRANT_LEVELS].sort()).toEqual(["ask", "codrive", "sandbox"]);
    expect([...BUDGET_PRESETS].sort()).toEqual(["heavy", "light", "standard"]);
  });
  const levelVectors: [GrantLevel, GrantLevel, GrantLevel][] = [
    ["codrive", "sandbox", "sandbox"],
    ["sandbox", "codrive", "sandbox"],
    ["ask", "codrive", "ask"],
    ["codrive", "ask", "ask"],
    ["sandbox", "ask", "ask"],
    ["codrive", "codrive", "codrive"],
  ];
  it.each(levelVectors)("lowerLevel(%s, %s) = %s", (a, b, want) => {
    expect(lowerLevel(a, b)).toBe(want);
  });
  const budgetVectors: [BudgetPreset, BudgetPreset, BudgetPreset][] = [
    ["heavy", "light", "light"],
    ["light", "heavy", "light"],
    ["standard", "heavy", "standard"],
    ["heavy", "standard", "standard"],
    ["light", "standard", "light"],
    ["heavy", "heavy", "heavy"],
  ];
  it.each(budgetVectors)("lowerBudget(%s, %s) = %s", (a, b, want) => {
    expect(lowerBudget(a, b)).toBe(want);
  });
  it("compare functions follow the table and reject non-members", () => {
    expect(compareLevels("sandbox", "codrive")).toBeLessThan(0);
    expect(compareBudgets("heavy", "standard")).toBeGreaterThan(0);
    for (const bad of ["constructor", "toString", "Ask", "future"]) {
      expect(() => compareLevels(bad as GrantLevel, "ask")).toThrow();
      expect(() => compareBudgets(bad as BudgetPreset, "light")).toThrow();
    }
  });
  it("revocation lowering uses the normative order", () => {
    const body = (fields: Record<string, string>) => ({
      v: 1,
      ai_id: doc.ai_id,
      device_id: doc.device_id,
      seq: 1,
      entries: [{ seq: 1, at: doc.issued_at, kind: "lower", grant_id: g.grant_id, ...fields }],
    });
    expect(applyGrantRevocations(doc, body({ level: "codrive" }))).toEqual({
      ok: false,
      reason: "revocation_widening",
    });
    expect(applyGrantRevocations(doc, body({ budget: "heavy" }))).toEqual({
      ok: false,
      reason: "revocation_widening",
    });
    const coDoc = {
      ...doc,
      grants: [{ ...g, level: "codrive" as const, budget: "heavy" as const }],
    };
    expect(applyGrantRevocations(coDoc, body({ level: "sandbox", budget: "light" }))).toMatchObject(
      {
        ok: true,
        grants: [{ level: "sandbox", budget: "light" }],
      },
    );
  });
  it("the signer's widening diff uses the normative order", () => {
    expect(wideningGrantFields(g, { ...g, level: "codrive" })).toContain("level");
    expect(wideningGrantFields(g, { ...g, level: "ask" })).not.toContain("level");
    expect(wideningGrantFields(g, { ...g, budget: "heavy" })).toContain("budget");
    expect(wideningGrantFields(g, { ...g, budget: "light" })).not.toContain("budget");
  });
  it("relay intersection takes the normative lower of sender and origin", () => {
    const origin = doc.owner_id;
    const ctx = {
      document: {
        ...doc,
        grants: [
          { ...g, grantee: doc.ai_id, level: "codrive" as const, budget: "heavy" as const },
          {
            ...g,
            grant_id: "0193a5c2-7b1e-7000-8000-000000000007",
            grantee: origin,
            level: "sandbox" as const,
            budget: "standard" as const,
          },
        ],
      },
      store_state: "ok",
      sharing: true,
      sender: { id: doc.ai_id, type: "agent" },
      origin_human_id: origin,
      conversation_id: g.conversation_id,
      conversation_type: "dm",
      project_dir: g.project_dir,
      now: "2026-11-14T12:00:00.000Z",
      host_levels: {
        ask: { state: "supported" },
        sandbox: { state: "supported" },
        codrive: { state: "supported" },
      },
    };
    expect(resolveEffectiveGrant(ctx)).toMatchObject({
      ok: true,
      level: "sandbox",
      budget: "standard",
    });
  });
});

describe("group context visibility is not execution authority", () => {
  it("keeps the owner's lines and granted senders' lines, nothing else", () => {
    const owner = doc.owner_id;
    expect(
      groupContextVisible({
        sender_id: owner,
        owner_id: owner,
        sender_has_applicable_grant: false,
      }),
    ).toBe(true);
    expect(
      groupContextVisible({
        sender_id: g.grantee,
        owner_id: owner,
        sender_has_applicable_grant: true,
      }),
    ).toBe(true);
    expect(
      groupContextVisible({
        sender_id: g.grantee,
        owner_id: owner,
        sender_has_applicable_grant: false,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveGrant({
        document: doc,
        store_state: "ok",
        sharing: true,
        sender: { id: owner, type: "human" },
        conversation_id: g.conversation_id,
        conversation_type: "group",
        project_dir: g.project_dir,
        now: "2026-11-14T12:00:00.000Z",
        host_levels: {
          ask: { state: "supported" },
          sandbox: { state: "supported" },
          codrive: { state: "supported" },
        },
      }),
    ).toMatchObject({ ok: false, reason: "no_grant" });
  });
});

interface Disk {
  doc: { epoch: number; sha256: string } | undefined;
  next_doc?: { epoch: number; sha256: string; verified: boolean };
  log_seq: number;
  next_log?: { seq: number; verified: boolean; extends_current: boolean };
  anchors: GrantAnchor[];
}
const files = (d: Disk): GrantStoreFiles => ({ ...d, anchors: d.anchors.map((a) => ({ ...a })) });
const sha = (n: number) => n.toString(16).padStart(64, "0");
const start = (): Disk => ({
  doc: { epoch: 3, sha256: sha(3) },
  log_seq: 5,
  anchors: [
    { epoch: 3, doc_sha256: sha(3), rev_seq: 5 },
    { epoch: 3, doc_sha256: sha(3), rev_seq: 5 },
  ],
});
const docSteps: ((d: Disk) => void)[] = [
  (d) => (d.next_doc = { epoch: 4, sha256: sha(4), verified: true }),
  (d) => {
    for (const a of d.anchors) Object.assign(a, { epoch: 4, doc_sha256: sha(4) });
  },
  (d) => {
    d.doc = { epoch: 4, sha256: sha(4) };
    delete d.next_doc;
  },
  () => {},
];
const logSteps: ((d: Disk) => void)[] = [
  (d) => (d.next_log = { seq: 6, verified: true, extends_current: true }),
  (d) => {
    for (const a of d.anchors) a.rev_seq = 6;
  },
  (d) => {
    d.log_seq = 6;
    delete d.next_log;
  },
  () => {},
];

describe("crash-safe writes: recovery after a crash at every step", () => {
  it("names the normative step order", () => {
    expect(GRANT_DOCUMENT_WRITE_ORDER).toHaveLength(4);
    expect(REVOCATION_LOG_WRITE_ORDER).toEqual([
      "write_and_fsync_revocations_next_json",
      "raise_every_anchor_rev_seq",
      "rename_revocations_next_json_to_revocations_json",
      "fsync_directory",
    ]);
  });
  it.each([0, 1, 2, 3, 4])(
    "document write interrupted after %i steps ends ok at the old or new epoch",
    (k) => {
      const d = start();
      for (const step of docSteps.slice(0, k)) step(d);
      const r = planGrantStoreRecovery(files(d));
      expect(r.state).toBe("ok");
      expect(r.anchor?.epoch).toBe(k >= 2 ? 4 : 3);
      expect(r.finalize_doc).toBe(k === 2);
      expect(r.discard_next_doc).toBe(k === 1);
    },
  );
  it.each([0, 1, 2, 3, 4])(
    "revocation write interrupted after %i steps never rolls back or loses a narrowing",
    (k) => {
      const d = start();
      for (const step of logSteps.slice(0, k)) step(d);
      const r = planGrantStoreRecovery(files(d));
      expect(r.state).toBe("ok");
      expect(r.anchor?.rev_seq).toBe(k === 0 ? 5 : 6);
      expect(r.finalize_log).toBe(k === 1 || k === 2);
    },
  );
  it("a crash with only one anchor raised still recovers and repairs the other anchor", () => {
    const d = start();
    docSteps[0]!(d);
    Object.assign(d.anchors[0]!, { epoch: 4, doc_sha256: sha(4) });
    const r = planGrantStoreRecovery(files(d));
    expect(r).toMatchObject({
      state: "ok",
      finalize_doc: true,
      anchor: { epoch: 4, doc_sha256: sha(4) },
    });
  });
  it("discards next files that do not verify, do not extend, or are stale", () => {
    const base = start();
    for (const next_log of [
      { seq: 6, verified: false, extends_current: true },
      { seq: 6, verified: true, extends_current: false },
      { seq: 5, verified: true, extends_current: true },
    ]) {
      const r = planGrantStoreRecovery(files({ ...base, next_log }));
      expect(r).toMatchObject({ finalize_log: false, discard_next_log: true, state: "ok" });
    }
    const unverifiedDoc = planGrantStoreRecovery(
      files({ ...base, next_doc: { epoch: 3, sha256: sha(9), verified: false } }),
    );
    expect(unverifiedDoc).toMatchObject({
      finalize_doc: false,
      discard_next_doc: true,
      state: "ok",
    });
  });
  it("an older log with no usable next file is rolled back, and a next file older than the anchor does not rescue it", () => {
    const d = start();
    for (const a of d.anchors) a.rev_seq = 7;
    expect(planGrantStoreRecovery(files(d)).state).toBe("rolled_back");
    const r = planGrantStoreRecovery(
      files({ ...d, next_log: { seq: 6, verified: true, extends_current: true } }),
    );
    expect(r).toMatchObject({ finalize_log: false, state: "rolled_back" });
    expect(r.anchor).toBeUndefined();
  });
  it("a restored old document stays rolled back even with a next file of the old epoch", () => {
    const d = start();
    d.doc = { epoch: 2, sha256: sha(2) };
    d.next_doc = { epoch: 2, sha256: sha(2), verified: true };
    expect(planGrantStoreRecovery(files(d))).toMatchObject({
      finalize_doc: false,
      state: "rolled_back",
    });
  });
});
