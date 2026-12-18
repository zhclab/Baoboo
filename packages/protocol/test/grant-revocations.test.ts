// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GrantDocumentSchema } from "../src/session/grant.js";
import {
  RevocationBodySchema,
  revocationSigningBytes,
  applyGrantRevocations,
} from "../src/session/grant-revocations.js";

const doc = GrantDocumentSchema.parse(
  JSON.parse(readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8")).document,
);
const g = doc.grants[0]!;
const entry = { seq: 1, at: doc.issued_at, kind: "lower", grant_id: g.grant_id, level: "ask" };
const body = { v: 1, ai_id: doc.ai_id, device_id: doc.device_id, seq: 1, entries: [entry] };

describe("revocations only narrow", () => {
  it("has its own canonical signing domain and validates every entry", () => {
    const parsed = RevocationBodySchema.parse(body);
    expect(new TextDecoder().decode(revocationSigningBytes(parsed))).toBe(
      'baoboo-revocations/v1\n{"ai_id":"' +
        doc.ai_id +
        '","device_id":"' +
        doc.device_id +
        '","entries":[{"at":"2026-11-13T12:00:00.000Z","grant_id":"' +
        g.grant_id +
        '","kind":"lower","level":"ask","seq":1}],"seq":1,"v":1}',
    );
    expect(
      RevocationBodySchema.safeParse({ ...body, entries: [{ ...entry, hidden: true }] }).success,
    ).toBe(false);
    expect(
      RevocationBodySchema.safeParse({ ...body, entries: [{ ...entry, tool_network: true }] })
        .success,
    ).toBe(false);
  });
  it("applies lower, revoke and stop without any path to create or widen", () => {
    expect(applyGrantRevocations(doc, body)).toMatchObject({
      ok: true,
      stopped: false,
      grants: [{ ...g, level: "ask" }],
    });
    expect(
      applyGrantRevocations(doc, {
        ...body,
        entries: [{ seq: 1, at: doc.issued_at, kind: "revoke", grant_id: g.grant_id }],
      }),
    ).toMatchObject({ ok: true, grants: [] });
    expect(
      applyGrantRevocations(doc, {
        ...body,
        entries: [{ seq: 1, at: doc.issued_at, kind: "stop" }],
      }),
    ).toMatchObject({ ok: true, stopped: true, grants: [] });
  });
  it.each([{ level: "codrive" }, { budget: "heavy" }, { expires_at: "2027-01-01T00:00:00.000Z" }])(
    "rejects widening %j",
    (change) => {
      expect(
        applyGrantRevocations(doc, {
          ...body,
          entries: [{ ...entry, level: undefined, ...change }],
        }),
      ).toMatchObject({ ok: false, reason: "revocation_widening" });
    },
  );
  it("rejects a raise back to the signed level after a prior lowering", () => {
    expect(
      applyGrantRevocations(doc, {
        ...body,
        seq: 2,
        entries: [entry, { ...entry, seq: 2, level: "sandbox" }],
      }),
    ).toMatchObject({ ok: false, reason: "revocation_widening" });
  });
  it("rejects another installation, gaps, duplicate sequences, rollback and empty lowering", () => {
    for (const bad of [
      { ...body, ai_id: doc.owner_id },
      { ...body, device_id: doc.owner_id },
      { ...body, seq: 2 },
      { ...body, seq: 2, entries: [entry, entry] },
      { ...body, entries: [{ ...entry, level: undefined }] },
    ])
      expect(applyGrantRevocations(doc, bad).ok).toBe(false);
    expect(applyGrantRevocations({ ...doc, folded_rev_seq: 2 }, body).ok).toBe(false);
  });
  it("folding the log retains its sequence high water and does not replay old entries", () => {
    const folded = { ...doc, folded_rev_seq: 1, grants: [{ ...g, level: "ask" as const }] };
    expect(applyGrantRevocations(folded, body)).toMatchObject({ ok: true, grants: folded.grants });
    expect(applyGrantRevocations(folded, { ...body, entries: [], seq: 1 })).toMatchObject({
      ok: true,
    });
  });
  it("an expiry before grant issuance removes that grant without invalidating other grants", () => {
    expect(
      applyGrantRevocations(doc, {
        ...body,
        entries: [{ ...entry, level: undefined, expires_at: "2026-11-12T00:00:00.000Z" }],
      }),
    ).toMatchObject({ ok: true, grants: [] });
  });
});
