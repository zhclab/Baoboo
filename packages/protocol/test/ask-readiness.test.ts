// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { friendAskReadiness, GetAiLinkResponseSchema, isAskSignInReason } from "../src/index.js";

describe("friendAskReadiness", () => {
  it("no report is not a yes (null), and only supported is ready", () => {
    expect(friendAskReadiness(null)).toBeNull();
    expect(friendAskReadiness({})).toBeNull();
    expect(friendAskReadiness({ ask: { state: "supported" } })).toEqual({ state: "ready" });
  });
  it("keeps the computer's reason: unverified is checking, anything else cannot", () => {
    expect(
      friendAskReadiness({ ask: { state: "unverified", reason: "preflight_running" } }),
    ).toEqual({
      state: "checking",
      reason: "preflight_running",
    });
    expect(
      friendAskReadiness({ ask: { state: "unsupported", reason: "no_stored_login" } }),
    ).toEqual({
      state: "cannot",
      reason: "no_stored_login",
    });
    expect(friendAskReadiness({ ask: { state: "unsupported" } })).toEqual({
      state: "cannot",
      reason: null,
    });
  });
  it("names the two sign-in reasons", () => {
    expect(isAskSignInReason("no_stored_login")).toBe(true);
    expect(isAskSignInReason("env_credential")).toBe(true);
    expect(isAskSignInReason("host_path_off")).toBe(false);
    expect(isAskSignInReason(null)).toBe(false);
  });
});

describe("the owner's link card carries ask_reason", () => {
  it("a plain reason passes; anything else is dropped, never a refusal of the card", () => {
    const shape = GetAiLinkResponseSchema.shape.ask_reason;
    expect(shape.parse("no_stored_login")).toBe("no_stored_login");
    expect(shape.parse("Bad Reason <x>")).toBeUndefined();
  });
});
