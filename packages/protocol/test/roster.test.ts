// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  PutRosterRequestSchema,
  ROSTER_VERSION,
  SESSION_LIMITS,
  SESSION_ROUTES,
  SessionClaimFieldsSchema,
  SignedRosterSchema,
  rosterSigningInput,
  sessionRequiredCapability,
  FRIEND_REQUEST_STATUSES,
} from "../src/index.js";

const ai = "0193a5c2-7b1e-7000-8000-000000000001";
const x = "0193a5c2-7b1e-7000-8000-0000000000aa";
const y = "0193a5c2-7b1e-7000-8000-0000000000bb";
const KEY = "A".repeat(43);
const SIG = "B".repeat(86);

describe("rosterSigningInput", () => {
  it("is versioned, domain-separated and canonical (sorted, unique, lowercase)", () => {
    expect(ROSTER_VERSION).toBe(1);
    expect(rosterSigningInput({ ai_id: ai, counter: 3, roster: [y, x, y] })).toBe(
      `baoboo-roster/v1\nai=${ai}\ncounter=3\nroster=${x},${y}`,
    );
    expect(
      rosterSigningInput({ ai_id: ai.toUpperCase(), counter: 3, roster: [y.toUpperCase(), x] }),
    ).toBe(rosterSigningInput({ ai_id: ai, counter: 3, roster: [x, y] }));
    expect(rosterSigningInput({ ai_id: ai, counter: 1, roster: [] })).toBe(
      `baoboo-roster/v1\nai=${ai}\ncounter=1\nroster=`,
    );
  });
  it("changes with every field", () => {
    const base = rosterSigningInput({ ai_id: ai, counter: 1, roster: [x] });
    expect(rosterSigningInput({ ai_id: ai, counter: 2, roster: [x] })).not.toBe(base);
    expect(rosterSigningInput({ ai_id: ai, counter: 1, roster: [y] })).not.toBe(base);
    expect(rosterSigningInput({ ai_id: y, counter: 1, roster: [x] })).not.toBe(base);
  });
});

describe("wire shapes", () => {
  it("a signed roster and a put request validate; bad keys, counters and ids do not", () => {
    const ok = { v: 1, ai_id: ai, counter: 1, roster: [x], signer_public_key: KEY, signature: SIG };
    expect(SignedRosterSchema.safeParse(ok).success).toBe(true);
    expect(
      PutRosterRequestSchema.safeParse({
        v: 1,
        counter: 1,
        roster: [x],
        signer_public_key: KEY,
        signature: SIG,
      }).success,
    ).toBe(true);
    expect(SignedRosterSchema.safeParse({ ...ok, counter: 0 }).success).toBe(false);
    expect(SignedRosterSchema.safeParse({ ...ok, roster: ["nope"] }).success).toBe(false);
    expect(SignedRosterSchema.safeParse({ ...ok, signer_public_key: "short" }).success).toBe(false);
    expect(SignedRosterSchema.safeParse({ ...ok, signature: "short" }).success).toBe(false);
    expect(
      SignedRosterSchema.safeParse({
        ...ok,
        roster: Array.from({ length: SESSION_LIMITS.roster_max_actors + 1 }, () => x),
      }).success,
    ).toBe(false);
  });
  it("the claim fields are additive and partial: `attempt` and `roster` exist, nothing is required", () => {
    expect(Object.keys(SessionClaimFieldsSchema.shape)).toEqual(
      expect.arrayContaining(["nonce", "attempt", "roster"]),
    );
    expect(SessionClaimFieldsSchema.partial().safeParse({}).success).toBe(true);
  });
  it("routes, event capability, status and constants", () => {
    expect(SESSION_ROUTES.roster_put.path).toBe("/v1/agents/{id}/roster");
    expect(SESSION_ROUTES.roster_get.path).toBe("/v1/agents/{id}/roster");
    expect(sessionRequiredCapability("agent.roster.updated")).toBe("session.v1");
    expect(FRIEND_REQUEST_STATUSES).toContain("awaiting_requester_owner");
    expect(SESSION_LIMITS).not.toHaveProperty("rate_per_ai_per_day");
    expect(SESSION_LIMITS.context_max_codepoints).toBe(16_384);
    expect(SESSION_LIMITS.bound_wake_max_attempts).toBe(2);
  });
});
