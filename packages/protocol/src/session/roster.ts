// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, TimestampSchema, requestObject, responseObject } from "../common.js";
import { SESSION_LIMITS } from "./constants.js";

export const ROSTER_VERSION = 1 as const;
export const ROSTER_DOMAIN = "baoboo-roster" as const;

const B64URL_ED25519_PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const B64URL_ED25519_SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

export function rosterSigningInput(p: {
  ai_id: string;
  counter: number;
  roster: readonly string[];
}): string {
  const ids = [...new Set(p.roster.map((x) => x.toLowerCase()))].sort();
  return `${ROSTER_DOMAIN}/v${ROSTER_VERSION}\nai=${p.ai_id.toLowerCase()}\ncounter=${p.counter}\nroster=${ids.join(",")}`;
}

export const SignedRosterSchema = z.object({
  v: z.literal(ROSTER_VERSION),
  ai_id: IdSchema,
  counter: z.int().min(1),
  roster: z.array(IdSchema).max(SESSION_LIMITS.roster_max_actors),
  signer_public_key: z.string().regex(B64URL_ED25519_PUBLIC_KEY),
  signature: z.string().regex(B64URL_ED25519_SIGNATURE),
  stored_at: TimestampSchema.optional(),
});
export type SignedRoster = z.infer<typeof SignedRosterSchema>;

export const PutRosterRequestSchema = requestObject({
  counter: z.int().min(1),
  roster: z.array(IdSchema).max(SESSION_LIMITS.roster_max_actors),
  signer_public_key: z.string().regex(B64URL_ED25519_PUBLIC_KEY),
  signature: z.string().regex(B64URL_ED25519_SIGNATURE),
});
export type PutRosterRequest = z.infer<typeof PutRosterRequestSchema>;

export const RosterResponseSchema = responseObject({ roster: SignedRosterSchema.nullable() });
