// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { PairingTokenSchema } from "./auth.js";
import { requestObject, responseObject } from "./common.js";
import type { RouteDef } from "./http.js";

export const PairingOwnerRequestSchema = requestObject({ pairing_token: PairingTokenSchema });
export const PairingOwnerResponseSchema = responseObject({
  owner: z.object({ display_name: z.string(), handle: z.string() }),
});
export type PairingOwnerResponse = z.infer<typeof PairingOwnerResponseSchema>;

export const PairingWhoseResponseSchema = responseObject({
  owner: z.object({ id: z.string(), display_name: z.string(), handle: z.string() }),
});
export type PairingWhoseResponse = z.infer<typeof PairingWhoseResponseSchema>;

export const PAIR_OWNER_ROUTES = {
  agents_pair_owner: {
    method: "POST",
    path: "/v1/agents/pair/owner",
    auth: "owner",
    idempotent: "natural",
    section: "pair-owner",
    note: "Whose account a pairing token would join (display name and Baoboo ID only). An unknown, used, expired or foreign-flow token is not_found. 10 per 10 min per account, 20 per 10 min per IP.",
    body: PairingOwnerRequestSchema,
    responses: { 200: PairingOwnerResponseSchema },
    errors: ["not_found", "rate_limited", "validation_failed"],
  },
  agents_pair_whose: {
    method: "POST",
    path: "/v1/agents/pair/whose",
    auth: "none",
    idempotent: "natural",
    section: "pair-owner",
    note: "Whose account a pairing token would join, asked by the computer before it pairs (owner id, display name, Baoboo ID). An unknown, used, expired or foreign-flow token is not_found. Charged to the per-IP pairing token check.",
    body: PairingOwnerRequestSchema,
    responses: { 200: PairingWhoseResponseSchema },
    errors: ["not_found", "rate_limited", "validation_failed"],
  },
  webtab_pair_whose: {
    method: "POST",
    path: "/v1/webtab/pair/whose",
    auth: "none",
    idempotent: "natural",
    section: "pair-owner",
    note: "Whose account a browser-chat pairing token would join, asked by the extension before it pairs (owner id, display name, Baoboo ID). An unknown, used, expired or computer-flow token is not_found. Behind the web_tab flag; charged to the per-IP pairing token check.",
    body: PairingOwnerRequestSchema,
    responses: { 200: PairingWhoseResponseSchema },
    errors: ["not_found", "rate_limited", "validation_failed", "unavailable"],
  },
} as const satisfies Record<string, RouteDef>;
