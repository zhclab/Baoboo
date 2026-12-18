// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GrantDocumentSchema,
  canonicalGrantDocument,
  canonicalGrantJson,
  grantSigningBytes,
  parseSignedGrantDocument,
  selectGrantSigner,
  checkGrantSuccessor,
  grantStoreState,
  describeGrantChanges,
  wideningGrantFields,
} from "../src/session/grant.js";
import { BUDGET_LIMITS, executionAllowed, gateLevel } from "../src/session/levels.js";

const vector = JSON.parse(
  readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8"),
) as {
  document: unknown;
  canonical: string;
  signing_hex: string;
  signature: string;
};
const doc = GrantDocumentSchema.parse(vector.document);
const key = doc.approvers[0]!;
const sig = { key_id: key.key_id, alg: key.alg, sig: vector.signature };
const publicKey = createPublicKey({
  key: Buffer.concat([
    Buffer.from("302a300506032b6570032100", "hex"),
    Buffer.from(key.public_key, "base64url"),
  ]),
  format: "der",
  type: "spki",
});
const stored = (text = vector.canonical) => ({ doc: text, sig });
const hash = "a".repeat(64);

describe("grant bytes", () => {
  it("matches an independent, fixed UTF-8 / Ed25519 vector", () => {
    expect(canonicalGrantDocument(doc)).toBe(vector.canonical);
    expect(Buffer.from(grantSigningBytes(vector.canonical)).toString("hex")).toBe(
      vector.signing_hex,
    );
    expect(
      verify(
        null,
        grantSigningBytes(vector.canonical),
        publicKey,
        Buffer.from(vector.signature, "base64url"),
      ),
    ).toBe(true);
    expect(parseSignedGrantDocument(stored())).toMatchObject({ ok: true, document: doc });
  });
  it("orders object keys and the two set arrays without mutating input", () => {
    const second = { ...doc.grants[0]!, grant_id: doc.device_id, grantee: doc.owner_id };
    const d = { ...doc, grants: [doc.grants[0]!, second] };
    expect(canonicalGrantDocument(d)).toBe(
      canonicalGrantDocument({ ...d, grants: [...d.grants].reverse() }),
    );
    expect(d.grants[0]!.grant_id).toBe(doc.grants[0]!.grant_id);
    expect(canonicalGrantJson({ z: 2, a: 'quote"\\' })).toBe('{"a":"quote\\"\\\\","z":2}');
  });
  it("every signed leaf changes the signature, including identity, display, scope, time and epoch", () => {
    const paths: (string | number)[][] = [];
    function leaves(x: unknown, path: (string | number)[] = []) {
      if (x !== null && typeof x === "object") {
        for (const [k, v] of Object.entries(x))
          leaves(v, [...path, Array.isArray(x) ? Number(k) : k]);
      } else paths.push(path);
    }
    leaves(doc);
    for (const path of paths) {
      const changed: Record<string, unknown> = structuredClone(doc);
      let parent = changed;
      for (const part of path.slice(0, -1)) parent = parent[part] as Record<string, unknown>;
      const last = path.at(-1)!;
      const old = parent[last];
      parent[last] =
        typeof old === "number" ? old + 1 : typeof old === "boolean" ? !old : `${old}x`;
      expect(
        verify(
          null,
          grantSigningBytes(
            canonicalGrantJson(changed as Parameters<typeof canonicalGrantJson>[0]),
          ),
          publicKey,
          Buffer.from(vector.signature, "base64url"),
        ),
        path.join("."),
      ).toBe(false);
    }
    expect(
      verify(
        null,
        Buffer.from("baoboo-roster/v1\n" + vector.canonical),
        publicKey,
        Buffer.from(vector.signature, "base64url"),
      ),
    ).toBe(false);
  });
  it.each(["source", "grants", "approvers", "document"])(
    "rejects unknown fields at %s before signing",
    (where) => {
      const d = structuredClone(doc);
      const target =
        where === "source"
          ? d.source!
          : where === "grants"
            ? d.grants[0]!
            : where === "approvers"
              ? d.approvers[0]!
              : d;
      Object.assign(target, { hidden: true });
      expect(GrantDocumentSchema.safeParse(d).success).toBe(false);
      expect(() => canonicalGrantDocument(d)).toThrow();
      expect(parseSignedGrantDocument(stored(JSON.stringify(d)))).toMatchObject({
        ok: false,
        reason: "invalid",
      });
    },
  );
  it.each([" ", "\n"])("rejects noncanonical JSON whitespace %j", (space) => {
    expect(parseSignedGrantDocument(stored(space + vector.canonical)).ok).toBe(false);
  });
  it("rejects duplicate keys, unsorted arrays, extra signature fields and unsupported versions", () => {
    expect(
      parseSignedGrantDocument(stored(vector.canonical.replace('{"ai_id"', '{"v":1,"ai_id"'))),
    ).toMatchObject({ ok: false, reason: "not_canonical" });
    expect(parseSignedGrantDocument({ ...stored(), extra: true }).ok).toBe(false);
    expect(
      parseSignedGrantDocument({ doc: vector.canonical, sig: { ...sig, extra: true } }).ok,
    ).toBe(false);
    expect(
      parseSignedGrantDocument(stored(vector.canonical.replace('"v":1', '"v":3'))),
    ).toMatchObject({ ok: false, reason: "unsupported_version", version: 3 });
    for (const v of [0, -1, 1.1, "1", null])
      expect(parseSignedGrantDocument(stored(JSON.stringify({ ...doc, v }))).ok).toBe(false);
  });
  it("never normalizes a filesystem path, rejects non-NFKC names and malformed strings", () => {
    const decomposed = "/projects/cafe\u0301";
    const d = {
      ...doc,
      source: { ...doc.source!, project_dir: decomposed },
      grants: doc.grants.map((g) => ({ ...g, project_dir: decomposed })),
    };
    expect(canonicalGrantDocument(d)).toContain(decomposed);
    expect(canonicalGrantDocument(d)).not.toBe(vector.canonical);
    for (const name of ["Zoe\u0308", "Alice\u202e", " Alice", "\ud800", "A\nB"]) {
      expect(
        GrantDocumentSchema.safeParse({
          ...doc,
          grants: [{ ...doc.grants[0], grantee_name: name }],
        }).success,
      ).toBe(false);
    }
    for (const bad of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null])
      expect(() => canonicalGrantJson(bad as number)).toThrow();
  });
  it("does not trust a key merely because the candidate document lists it", () => {
    expect(selectGrantSigner(sig, [])).toEqual({ ok: false, reason: "unknown_signer" });
    expect(selectGrantSigner({ ...sig, alg: "p256" }, [key])).toEqual({
      ok: false,
      reason: "alg_mismatch",
    });
    expect(selectGrantSigner(sig, [key])).toEqual({ ok: true, key });
  });
  it("rejects impossible dates and noncanonical base64url tail bits", () => {
    expect(
      GrantDocumentSchema.safeParse({ ...doc, issued_at: "2026-02-31T12:00:00.000Z" }).success,
    ).toBe(false);
    const d = { ...doc, approvers: [{ ...key, public_key: key.public_key.slice(0, -1) + "B" }] };
    expect(GrantDocumentSchema.safeParse(d).success).toBe(false);
    expect(
      parseSignedGrantDocument({ ...stored(), sig: { ...sig, sig: sig.sig.slice(0, -1) + "B" } })
        .ok,
    ).toBe(false);
  });
});

describe("epochs and local anchors", () => {
  it("requires contiguous epochs, stable installation identity and per-grant revisions", () => {
    expect(checkGrantSuccessor(undefined, doc)).toEqual([]);
    const next = { ...doc, epoch: 2 };
    expect(checkGrantSuccessor(doc, next)).toEqual([]);
    expect(checkGrantSuccessor(doc, { ...next, epoch: 3 })).toContain("epoch_not_next");
    for (const field of ["ai_id", "device_id", "owner_id"] as const)
      expect(checkGrantSuccessor(doc, { ...next, [field]: doc.grants[0]!.grantee })).toContain(
        "identity_changed",
      );
    expect(
      checkGrantSuccessor(doc, { ...next, grants: [{ ...doc.grants[0]!, level: "ask" }] }),
    ).toContain("grant_rev");
    expect(
      checkGrantSuccessor(doc, {
        ...next,
        grants: [{ ...doc.grants[0]!, level: "ask", rev: 2, issued_epoch: 2 }],
      }),
    ).toEqual([]);
  });
  it("a changed or restarted source must invalidate old tasks with a new share epoch", () => {
    expect(
      checkGrantSuccessor(doc, {
        ...doc,
        epoch: 2,
        source: { ...doc.source!, native_session_id: "different" },
      }),
    ).toContain("share_epoch");
    expect(checkGrantSuccessor({ ...doc, source: undefined }, { ...doc, epoch: 2 })).toContain(
      "share_epoch",
    );
    expect(
      checkGrantSuccessor({ ...doc, source: undefined }, { ...doc, epoch: 2, share_epoch: 2 }),
    ).toEqual([]);
  });
  it.each([
    [undefined, [], 0, "missing"],
    [undefined, [{ epoch: 2, doc_sha256: hash, rev_seq: 3 }], 3, "rolled_back"],
    [{ epoch: 1, sha256: hash }, [], 0, "damaged"],
    [{ epoch: 1, sha256: hash }, [{ epoch: 2, doc_sha256: hash, rev_seq: 0 }], 0, "rolled_back"],
    [{ epoch: 3, sha256: hash }, [{ epoch: 2, doc_sha256: hash, rev_seq: 0 }], 0, "damaged"],
    [
      { epoch: 2, sha256: "b".repeat(64) },
      [{ epoch: 2, doc_sha256: hash, rev_seq: 0 }],
      0,
      "damaged",
    ],
    [{ epoch: 2, sha256: hash }, [{ epoch: 2, doc_sha256: hash, rev_seq: 3 }], 2, "rolled_back"],
    [
      { epoch: 2, sha256: hash },
      [
        { epoch: 1, doc_sha256: "b".repeat(64), rev_seq: 2 },
        { epoch: 2, doc_sha256: hash, rev_seq: 3 },
      ],
      3,
      "ok",
    ],
    [
      { epoch: 2, sha256: hash },
      [
        { epoch: 2, doc_sha256: hash, rev_seq: 3 },
        { epoch: 2, doc_sha256: "b".repeat(64), rev_seq: 3 },
      ],
      3,
      "damaged",
    ],
  ] as const)("judges epoch/hash/revocation high water %#", (d, anchors, seq, state) => {
    expect(grantStoreState({ doc: d, anchors, log_seq: seq })).toBe(state);
  });
  it("shows every changed permission field in the confirmation diff", () => {
    const before = doc.grants[0]!;
    const after = {
      ...before,
      level: "codrive" as const,
      budget: "heavy" as const,
      conversation_id: undefined,
      expires_at: undefined,
    };
    expect(wideningGrantFields(before, after)).toEqual([
      "conversation_id",
      "level",
      "budget",
      "expires_at",
    ]);
    expect(describeGrantChanges(doc, { ...doc, epoch: 2, grants: [after] })).toMatchObject([
      { kind: "grant_changed", fields: ["conversation_id", "level", "budget", "expires_at"] },
    ]);
  });
});

describe("levels", () => {
  it("pins budgets and keeps fork distinct from live and resume", () => {
    for (const x of Object.values(BUDGET_LIMITS)) {
      expect(x.requests_per_person_per_day).toBeNull();
      expect(x.fresh_tokens_per_person_per_day).toBeNull();
      expect(x.ask_runtime_ms).toBe(28 * 60 * 60_000);
      expect(x.concurrent_per_ai).toBe(3);
    }
    for (const level of ["ask", "sandbox"] as const) {
      expect(executionAllowed(level, "fork")).toBe(true);
      expect(executionAllowed(level, "live")).toBe(false);
      expect(executionAllowed(level, "resume")).toBe(false);
    }
    expect(executionAllowed("codrive", "live")).toBe(true);
  });
  it("refuses unsupported and unverified levels rather than choosing another path", () => {
    expect(
      gateLevel("sandbox", {
        ask: { state: "supported" },
        sandbox: { state: "unverified" },
        codrive: { state: "supported" },
      }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
  });
});
