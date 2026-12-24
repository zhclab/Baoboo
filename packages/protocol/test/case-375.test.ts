// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  DeliveryRestrictionStateSchema,
  PAIR_OWNER_ROUTES,
  PairingOwnerRequestSchema,
  PairingOwnerResponseSchema,
  RestrictionStateSchema,
  SessionClaimFieldsSchema,
} from "../src/index.js";

describe("restriction state", () => {
  it("is exactly set (with restrictions that can only narrow) or none", () => {
    expect(RestrictionStateSchema.safeParse({ state: "none" }).success).toBe(true);
    expect(
      RestrictionStateSchema.safeParse({ state: "set", restrictions: { allowed: false } }).success,
    ).toBe(true);
    expect(
      RestrictionStateSchema.safeParse({
        state: "set",
        restrictions: { level: "ask", budget: "light", tool_network: false },
      }).success,
    ).toBe(true);
    for (const bad of [
      {},
      { state: "unknown" },
      { state: "none", restrictions: { allowed: false } },
      { state: "set" },
      { state: "set", restrictions: { level: "root" } },
      { state: "set", restrictions: { allowed: false, grant: "codrive" } },
    ])
      expect(RestrictionStateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it("names the sender and, for a relay, the origin human", () => {
    expect(
      DeliveryRestrictionStateSchema.safeParse({ sender: { state: "none" }, origin_human: null })
        .success,
    ).toBe(true);
    expect(DeliveryRestrictionStateSchema.safeParse({ sender: { state: "none" } }).success).toBe(
      false,
    );
  });
  it("is optional on the claim fields: absence is no information", () => {
    expect("restriction_state" in SessionClaimFieldsSchema.shape).toBe(true);
    expect(SessionClaimFieldsSchema.shape.restriction_state.safeParse(undefined).success).toBe(
      true,
    );
  });
});

describe("pairing-token owner lookup", () => {
  it("takes only a full pairing token and answers only a display name and Baoboo ID", () => {
    const token = "PAIR-ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-23";
    expect(PairingOwnerRequestSchema.safeParse({ v: 1, pairing_token: token }).success).toBe(true);
    expect(PairingOwnerRequestSchema.safeParse({ v: 1, pairing_token: "ABC-123" }).success).toBe(
      false,
    );
    const r = PairingOwnerResponseSchema.parse({
      v: 1,
      owner: { display_name: "A", handle: "12345678", email: "x@example.test" },
    });
    expect(Object.keys(r.owner).sort()).toEqual(["display_name", "handle"]);
    expect(PAIR_OWNER_ROUTES.agents_pair_owner).toMatchObject({
      method: "POST",
      auth: "owner",
      path: "/v1/agents/pair/owner",
    });
  });
});
