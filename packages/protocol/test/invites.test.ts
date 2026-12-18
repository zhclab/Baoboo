// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  CreateInviteRequestSchema,
  INVITE_LIMITS,
  INVITE_ROUTES,
  InviteTokenSchema,
  WakeOutcomeSchema,
} from "../src/index.js";

describe("invite links", () => {
  it("limits and routes", () => {
    expect(INVITE_LIMITS).toMatchObject({ ttl_days: 14, max_uses_default: 20 });
    expect(INVITE_ROUTES.invites_create.path).toBe("/v1/invites");
    expect(INVITE_ROUTES.invites_redeem.path).toBe("/v1/invites/redeem");
    expect(INVITE_ROUTES.invites_preview.auth).toBe("none");
    expect(INVITE_ROUTES.invites_redemptions.path).toBe("/v1/invites/{id}/redemptions");
    expect(INVITE_ROUTES.invites_redemptions.auth).toBe("owner");
  });
  it("a token is 43 base64url characters; max_uses is bounded", () => {
    expect(InviteTokenSchema.safeParse("A".repeat(43)).success).toBe(true);
    expect(InviteTokenSchema.safeParse("A".repeat(42)).success).toBe(false);
    expect(InviteTokenSchema.safeParse("A".repeat(42) + "+").success).toBe(false);
    expect(CreateInviteRequestSchema.safeParse({ max_uses: 51 }).success).toBe(false);
    expect(CreateInviteRequestSchema.safeParse({}).success).toBe(true);
  });
  it("a wake outcome may carry `next` (older clients ignore it)", () => {
    const base = { actor_id: "01a1cfba-1cfe-745d-a513-7c2cef327243", result: "blocked" };
    expect(
      WakeOutcomeSchema.parse({ ...base, rule: "not_friend", next: "send_friend_request" }).next,
    ).toBe("send_friend_request");
    expect(WakeOutcomeSchema.parse(base).next).toBeUndefined();
  });
});
