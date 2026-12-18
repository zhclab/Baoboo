// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IdentityReportSchema } from "@baoboo/protocol";
import type { GrantEvaluation } from "../src/session-bind/grants-eval.js";
import { IdGate, NO_BAOBOO_ID_OWNER_LINE, identityReport } from "../src/session-bind/id-gate.js";
import { ID_PINS_FILE, IdPins } from "../src/session-bind/id-pins.js";

const DAVE = "0193a5c2-7b1e-7000-8000-00000000b009";
const SIB = "0193a5c2-7b1e-7000-8000-00000000b00a";
const G1 = "0193a5c2-7b1e-7000-8000-0000000000a1";
const WHERE = { conversation_id: G1, project_dir: "/tmp/x", now: Date.now() };
const ALLOWED: GrantEvaluation = {
  ok: true,
  level: "ask",
  budget: "standard",
  tool_network: false,
  grants: [],
  charged_actors: [DAVE],
  epoch: 1,
  share_epoch: 1,
  rev_seq: 1,
  store_state: "ok",
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "permission-id-gate-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function gate() {
  const warns: string[] = [];
  const told: string[] = [];
  const g = new IdGate(new IdPins(dir), {
    warn: (m) => warns.push(m),
    tellOwner: (l) => told.push(l),
  });
  return { g, warns, told };
}

describe("and a person without a Baoboo ID", () => {
  it("is refused as no_baoboo_id (not permission_changed), the owner is told once, the log names the reason", () => {
    const { g, warns, told } = gate();
    const w = { sender: { id: SIB, handle: "1111" }, carried: { id: DAVE, handle: undefined } };
    expect(g.before(w)).toBeUndefined();
    const r1 = g.after(w as never, WHERE, ALLOWED, undefined);
    const r2 = g.after(w as never, WHERE, ALLOWED, undefined);
    expect(r1).toEqual({ ok: false, reason: "no_baoboo_id", store_state: "ok" });
    expect(r2).toEqual(r1);
    expect(told).toEqual([NO_BAOBOO_ID_OWNER_LINE]);
    expect(warns).toHaveLength(2);
    expect(warns[0]).toMatch(/^Baoboo ID check \(no_baoboo_id\): /);
    expect(fs.existsSync(path.join(dir, ID_PINS_FILE))).toBe(false);
  });

  it("a pin that disagrees stays permission_changed, its log line names its own reason, and the owner is not told", () => {
    const { g, warns, told } = gate();
    fs.writeFileSync(
      path.join(dir, ID_PINS_FILE),
      JSON.stringify({ v: 1, ids: { [DAVE]: "99999999" } }),
    );
    const r = g.before({ sender: { id: DAVE, handle: "12345678" } });
    expect(r).toEqual({ ok: false, reason: "permission_changed", store_state: "ok" });
    expect(warns).toEqual([expect.stringMatching(/^Baoboo ID check \(account_has_other_id\): /)]);
    expect(told).toEqual([]);
  });

  it("an unreadable pin record names pins_unreadable in the log", () => {
    const { g, warns, told } = gate();
    fs.writeFileSync(path.join(dir, ID_PINS_FILE), "not json");
    expect(g.before({ sender: { id: DAVE, handle: "12345678" } })).toMatchObject({
      ok: false,
      reason: "permission_changed",
    });
    expect(warns[0]).toMatch(/^Baoboo ID check \(pins_unreadable\): /);
    expect(told).toHaveLength(1);
    expect(told[0]).not.toBe(NO_BAOBOO_ID_OWNER_LINE);
  });

  it("the owner line says what is going on and who acts, with no word of the old reason", () => {
    expect(NO_BAOBOO_ID_OWNER_LINE).toMatch(/Email info@heybaoboo\.com so the team can check/);
    expect(NO_BAOBOO_ID_OWNER_LINE).not.toMatch(/permission|changed/i);
  });
});

describe("an entry the server would refuse makes the report 'not said'never a cleaner one", () => {
  const ERIN = "0193a5c2-7b1e-7000-8000-00000000b00e";

  it("a pin the schema refuses still refuses in the gate, so the report is not said, not a clean 'ok'", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-f3-"));
    try {
      fs.writeFileSync(
        path.join(dir, ID_PINS_FILE),
        JSON.stringify({ v: 1, ids: { [DAVE.toUpperCase()]: "55556666", [ERIN]: "1".repeat(33) } }),
      );
      const pins = new IdPins(dir);
      const g = new IdGate(pins);
      const a = g.before({
        sender: { id: "0193a5c2-7b1e-7000-8000-00000000b0ff", handle: "5555-6666" },
      });
      const b = g.before({ sender: { id: ERIN, handle: "1234-5678" } });
      const warns: Array<[string, Record<string, unknown>]> = [];
      const rep = identityReport(pins, [], (m, d) => warns.push([m, d]));
      expect(a).toMatchObject({ ok: false });
      expect(b).toMatchObject({ ok: false });
      expect(rep).not.toEqual({ pins: "ok", pinned: [], signed: [] });
      expect(rep).toBeUndefined();
      expect(warns).toEqual([[expect.stringMatching(/not said/), { dropped: 2 }]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a pin key that is no lower-case id, a 33-digit Baoboo ID, or a signed row the schema refuses: not said, one log line", () => {
    const warns: Array<[string, Record<string, unknown>]> = [];
    const out = identityReport(
      {
        all: () => ({
          [DAVE]: "11112222",
          "not-an-id": "33334444",
          [DAVE.toUpperCase()]: "55556666",
          [SIB]: "1".repeat(33),
        }),
      },
      [
        { grant_id: G1, grantee_baoboo_id: "1234 5678" },
        { grant_id: "bad", grantee_baoboo_id: "8765" },
      ],
      (m, d) => warns.push([m, d]),
    );
    expect(out).toBeUndefined();
    expect(warns).toEqual([[expect.stringMatching(/not said/), { dropped: 4 }]]);
  });

  it("only a signed row the schema refuses: not said too (the gate still checks that grant's Baoboo ID)", () => {
    const warns: string[] = [];
    const out = identityReport(
      { all: () => ({ [DAVE]: "11112222" }) },
      [{ grant_id: G1, grantee_baoboo_id: "1".repeat(33) }],
      (m) => warns.push(m),
    );
    expect(out).toBeUndefined();
    expect(warns).toHaveLength(1);
  });

  it("an unreadable pin record stays visible as unreadable (the server counts everyone refused), whatever else is odd", () => {
    const warns: string[] = [];
    const out = identityReport(
      { all: () => "unreadable" },
      [
        { grant_id: G1, grantee_baoboo_id: "1234 5678" },
        { grant_id: "bad", grantee_baoboo_id: "8765" },
      ],
      (m) => warns.push(m),
    );
    expect(out).toEqual({
      pins: "unreadable",
      pinned: [],
      signed: [{ grant_id: G1, baoboo_id: "12345678" }],
    });
    expect(IdentityReportSchema.safeParse(out).success).toBe(true);
    expect(warns).toHaveLength(1);
  });

  it("nothing odd: the whole report, schema-valid", () => {
    const out = identityReport({ all: () => ({ [DAVE]: "11112222" }) }, [
      { grant_id: G1, grantee_baoboo_id: "1234 5678" },
    ]);
    expect(out).toEqual({
      pins: "ok",
      pinned: [{ actor_id: DAVE, baoboo_id: "11112222" }],
      signed: [{ grant_id: G1, baoboo_id: "12345678" }],
    });
    expect(IdentityReportSchema.safeParse(out).success).toBe(true);
  });

  it("nothing dropped: no log line", () => {
    const warns: string[] = [];
    identityReport({ all: () => ({ [DAVE]: "1" }) }, [], (m) => warns.push(m));
    expect(warns).toEqual([]);
  });

  it("more signed rows than the report holds: undefined (counted as not said), never a report the server refuses", () => {
    const many = Array.from({ length: 501 }, (_, i) => ({
      grant_id: `0193a5c2-7b1e-7000-8000-${i.toString(16).padStart(12, "0")}`,
      grantee_baoboo_id: "1234",
    }));
    expect(identityReport({ all: () => ({}) }, many)).toBeUndefined();
    expect(identityReport({ all: () => "unreadable" }, many)).toBeUndefined();
  });
});
