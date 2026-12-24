// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import type { RouteDef } from "./http.js";

export const DESKTOP_AUTH_PROVIDERS = ["google", "github"] as const;
export const DesktopAuthProviderSchema = z.enum(DESKTOP_AUTH_PROVIDERS);

export const DESKTOP_DEEP_LINK = "baoboo://auth/callback";
export const DESKTOP_ORIGIN = "tauri://localhost";

export const DESKTOP_AUTH_LIMITS = {
  attempt_ttl_s: 600,
  code_ttl_s: 60,
  start_per_ip_per_minute: 30,
  finish_per_ip_per_minute: 30,
  token_per_ip_per_minute: 10,
} as const;

const B64URL = /^[A-Za-z0-9_-]+$/;

export const DesktopAuthStateSchema = z.string().min(43).max(128).regex(B64URL);
export const DesktopCodeChallengeSchema = z.string().length(43).regex(B64URL);
export const DesktopCodeVerifierSchema = z.string().min(43).max(128).regex(B64URL);
export const DesktopOneTimeCodeSchema = z.string().min(32).max(128).regex(B64URL);

export const DesktopAuthStartQuerySchema = z.strictObject({
  provider: DesktopAuthProviderSchema,
  state: DesktopAuthStateSchema,
  code_challenge: DesktopCodeChallengeSchema,
  code_challenge_method: z.literal("S256"),
});
export type DesktopAuthStartQuery = z.infer<typeof DesktopAuthStartQuerySchema>;

export const DesktopAuthTokenRequestSchema = z.strictObject({
  code: DesktopOneTimeCodeSchema,
  code_verifier: DesktopCodeVerifierSchema,
});
export type DesktopAuthTokenRequest = z.infer<typeof DesktopAuthTokenRequestSchema>;

export const DesktopAuthTokenResponseSchema = z.object({
  token: z.string().min(1),
  token_type: z.literal("bearer"),
  expires_at: z.string(),
});
export type DesktopAuthTokenResponse = z.infer<typeof DesktopAuthTokenResponseSchema>;

export const DESKTOP_AUTH_ROUTES = {
  desktop_auth_start: {
    method: "GET",
    path: "/desktop/auth/start",
    auth: "none",
    idempotent: "natural",
    section: "desktop-auth",
    note: "302 to the provider's sign-in page; sets the `bb_attempt` cookie.",
    query: DesktopAuthStartQuerySchema,
    responses: { 302: null },
    errors: ["validation_failed", "rate_limited"],
  },
  desktop_auth_finish: {
    method: "GET",
    path: "/desktop/auth/finish",
    auth: "none",
    idempotent: false,
    section: "desktop-auth",
    note: "Where Better Auth sends the browser after OAuth. Needs the `bb_attempt` cookie; answers an HTML page that opens baoboo://auth/callback.",
    responses: { 200: null },
    errors: ["rate_limited"],
  },
  desktop_auth_token: {
    method: "POST",
    path: "/desktop/auth/token",
    auth: "none",
    idempotent: "natural",
    section: "desktop-auth",
    note: "Only from Origin tauri://localhost, never with cookies. One session per code: the same code and verifier get the same session again for a short while; a wrong verifier ends the code.",
    body: DesktopAuthTokenRequestSchema,
    responses: { 200: DesktopAuthTokenResponseSchema },
    errors: ["unauthenticated", "forbidden", "rate_limited", "validation_failed", "unavailable"],
  },
} as const satisfies Record<string, RouteDef>;
