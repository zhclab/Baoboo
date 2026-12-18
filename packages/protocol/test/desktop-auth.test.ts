// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  DesktopAuthStartQuerySchema,
  DesktopAuthTokenRequestSchema,
  DESKTOP_AUTH_ROUTES,
} from "../src/index.js";

const ok = {
  provider: "google",
  state: "a".repeat(43),
  code_challenge: "b".repeat(43),
  code_challenge_method: "S256",
};

describe("desktop auth schemas", () => {
  it("accepts the shell's start query", () => {
    expect(DesktopAuthStartQuerySchema.safeParse(ok).success).toBe(true);
  });
  it("refuses other methods, other providers, short values and extra or repeated parameters", () => {
    const bad = [
      { ...ok, code_challenge_method: "plain" },
      { ...ok, provider: "facebook" },
      { ...ok, state: "short" },
      { ...ok, code_challenge: "b".repeat(44) },
      { ...ok, redirect_uri: "https://evil.example" },
      { ...ok, state: ["a".repeat(43), "c".repeat(43)] },
      { ...ok, state: "a".repeat(42) + "+" },
    ];
    for (const b of bad) expect(DesktopAuthStartQuerySchema.safeParse(b).success).toBe(false);
  });
  it("token request is strict and bounded", () => {
    const body = { code: "c".repeat(43), code_verifier: "v".repeat(43) };
    expect(DesktopAuthTokenRequestSchema.safeParse(body).success).toBe(true);
    expect(DesktopAuthTokenRequestSchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(DesktopAuthTokenRequestSchema.safeParse({ ...body, code_verifier: "v" }).success).toBe(
      false,
    );
  });
  it("routes live outside /v1 and /api/auth", () => {
    for (const r of Object.values(DESKTOP_AUTH_ROUTES))
      expect(r.path.startsWith("/desktop/auth/")).toBe(true);
  });
});
