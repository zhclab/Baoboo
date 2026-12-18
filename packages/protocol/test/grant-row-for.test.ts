// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GrantDocumentSchema, type Grant } from "../src/session/grant.js";
import { grantRowFor, resolveEffectiveGrant } from "../src/session/grant-policy.js";
import { chosenGrantRow } from "../src/session/grant-scope.js";

const doc = GrantDocumentSchema.parse(
  JSON.parse(readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8")).document,
);
const g = doc.grants[0]!;
const conv = g.conversation_id!;
const NOW = "2026-11-14T12:00:00.000Z";
const now = Date.parse(NOW);
const levels = {
  ask: { state: "supported" },
  sandbox: { state: "supported" },
  codrive: { state: "supported" },
} as const;
const scoped: Grant = { ...g, level: "ask" };
const wide: Grant = { ...g, grant_id: doc.owner_id, conversation_id: undefined, level: "ask" };
const expired = (x: Grant): Grant => ({ ...x, expires_at: NOW });

const row = (grants: Grant[], conversation_id = conv, project_dir = g.project_dir) =>
  grantRowFor(grants, { grantee: g.grantee, conversation_id, project_dir, now });
const resolver = (grants: Grant[], conversation_id = conv, project_dir = g.project_dir) =>
  resolveEffectiveGrant({
    document: { ...doc, grants },
    store_state: "ok",
    sharing: true,
    sender: { id: g.grantee, type: "human" },
    conversation_id,
    conversation_type: "dm",
    project_dir,
    now: NOW,
    host_levels: levels,
  });

describe("grantRowFor: the resolver's own row choice", () => {
  const cases: Array<[string, Grant[], string, string, string]> = [
    ["this chat's row first", [wide, scoped], conv, g.project_dir, "ok"],
    [
      "an expired chat row refuses beside a live every-chat row",
      [expired(scoped), wide],
      conv,
      g.project_dir,
      "grant_expired",
    ],
    [
      "another chat takes the every-chat row",
      [expired(scoped), wide],
      doc.device_id,
      g.project_dir,
      "ok",
    ],
    ["an expired every-chat row refuses", [expired(wide)], conv, g.project_dir, "grant_expired"],
    ["no row", [], conv, g.project_dir, "no_grant"],
    ["another folder", [scoped], conv, "/elsewhere", "scope_mismatch"],
  ];
  for (const [name, grants, c, dir, want] of cases)
    it(name, () => {
      const r = row(grants, c, dir);
      expect(r.ok ? "ok" : r.reason).toBe(want);
      const e = resolver(grants, c, dir);
      expect(e.ok ? "ok" : e.reason).toBe(want);
    });

  it("chooses the chat's row even when it is listed after the every-chat row", () => {
    const r = row([wide, scoped]);
    expect(r.ok && r.grant.grant_id).toBe(scoped.grant_id);
  });

  it("chosenGrantRow reads only the scope, never expiry", () => {
    const rows = [
      { c: null, n: 1 },
      { c: "x", n: 2 },
    ];
    expect(chosenGrantRow(rows, "x", (r) => r.c)?.n).toBe(2);
    expect(chosenGrantRow(rows, "y", (r) => r.c)?.n).toBe(1);
    expect(chosenGrantRow([{ c: "x", n: 2 }], "y", (r) => r.c)).toBeUndefined();
  });
});
