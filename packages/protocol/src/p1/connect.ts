// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { BioSchema, DisplayNameSchema, visibleTextSchema } from "../names.js";
import {
  CROCKFORD_ALPHABET,
  FingerprintSchema,
  DevicePlatformSchema,
  DeviceSchema,
  PublicKeySchema,
} from "../auth.js";
import { SlotsSchema } from "../actors.js";
import { toAsciiDigits } from "../text.js";
import {
  ActorRefSchema,
  IdSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import { P1_LIMITS } from "./limits.js";
import { USAGE_DRIVERS } from "./usage.js";


export function parseUserCode(input: string): string | null {
  const s = toAsciiDigits(input.normalize("NFKC"))
    .replace(/[\s\u00a0\u202f-]+/g, "")
    .toUpperCase()
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  if (s.length !== P1_LIMITS.pair_user_code_chars) return null;
  for (const ch of s) if (!CROCKFORD_ALPHABET.includes(ch)) return null;
  return s;
}

export function formatUserCode(canonical: string): string {
  return `${canonical.slice(0, 4)}-${canonical.slice(4)}`;
}

export const UserCodeSchema = z
  .string()
  .refine((s) => parseUserCode(s) !== null, "expected a code like BKQT-7M4X");
export const PollSecretSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "expected a 256-bit base64url secret");

export const PAIR_REQUEST_STATUSES = [
  "pending",
  "approved",
  "denied",
  "expired",
  "refused",
] as const;
export const PAIR_REFUSAL_REASONS = ["no_free_slot"] as const;
export type PairRefusalReason = (typeof PAIR_REFUSAL_REASONS)[number];
export const PairRequestStatusTolerantSchema = tolerantEnum(PAIR_REQUEST_STATUSES);

export const PairStartRequestSchema = requestObject({
  public_key: PublicKeySchema,
  device_name: visibleTextSchema({ max: 64 }).optional(),
  platform: DevicePlatformSchema.optional(),
  driver: z.enum(USAGE_DRIVERS),
  client_version: z.string().optional(),
  requested_name: visibleTextSchema({
    max: P1_LIMITS.pair_requested_name_max_codepoints,
  }).optional(),
});
export const PairStartResponseSchema = responseObject({
  pair_request_id: IdSchema,
  user_code: UserCodeSchema,
  poll_secret: PollSecretSchema,
  fingerprint: FingerprintSchema,
  verification_uri: z.string().min(1),
  interval_ms: z.int().min(1),
  expires_at: TimestampSchema,
});

export const PairPollRequestSchema = requestObject({
  pair_request_id: IdSchema,
  poll_secret: PollSecretSchema,
});
export const PairOwnerSchema = z.object({ display_name: z.string(), handle: z.string() });
export const PairPollResponseSchema = responseObject({
  status: PairRequestStatusTolerantSchema,
  device_id: IdSchema.optional(),
  actor_id: IdSchema.optional(),
  owner: PairOwnerSchema.optional(),
  reason: tolerantEnum(PAIR_REFUSAL_REASONS).optional(),
});

export const PairUndoRequestSchema = PairPollRequestSchema;
export const PairUndoResponseSchema = responseObject({
  undone: z.enum(["removed", "disconnected", "nothing"]),
});

export const PairLookupQuerySchema = z.object({ user_code: UserCodeSchema });
export const PAIR_CHECK_CODE_SHOWN_GROUPS = 2;
export const shownCheckCode = (fingerprint: string): string =>
  fingerprint.trim().toLowerCase().split(":").slice(0, PAIR_CHECK_CODE_SHOWN_GROUPS).join(":");
export const PairCheckCodeSchema = z
  .string()
  .regex(
    /^[0-9a-f]{4}(?::[0-9a-f]{4}){1,7}$/,
    "expected colon-separated groups of 4 hex characters",
  );
export const PairRequestInfoSchema = z.object({
  id: IdSchema,
  device_name: z.string().nullable(),
  platform: z.string().nullable(),
  driver: z.string(),
  requested_name: z.string().nullable(),
  fingerprint: PairCheckCodeSchema,
  country: z.string().nullable(),
  created_at: TimestampSchema,
  expires_at: TimestampSchema,
  owner: PairOwnerSchema.optional(),
});
export const PairLookupResponseSchema = responseObject({ pair_request: PairRequestInfoSchema });

export const PairConfirmAgentSchema = z.union([
  z.object({ agent_id: IdSchema }),
  z.object({
    display_name: DisplayNameSchema,
    bio: BioSchema.optional(),
    base_model: z.string().optional(),
    avatar_file_id: IdSchema.nullable().optional(),
  }),
]);
export const PairConfirmRequestSchema = requestObject({
  pair_request_id: IdSchema,
  fingerprint: PairCheckCodeSchema.optional(),
  agent: PairConfirmAgentSchema,
});
export const PairConfirmResponseSchema = responseObject({
  agent: ActorRefSchema,
  device: DeviceSchema,
  slots: SlotsSchema,
});
export const PairDenyRequestSchema = requestObject({
  reason: z.enum(PAIR_REFUSAL_REASONS).optional(),
});


export const CONNECTOR_SCOPES = ["chat", "moments", "wallet", "schedule", "usage"] as const;
export const ConnectorScopeSchema = z.enum(CONNECTOR_SCOPES);
export const ConnectorScopeTolerantSchema = tolerantEnum(CONNECTOR_SCOPES);
export type ConnectorScope = z.infer<typeof ConnectorScopeSchema>;

export const CONNECTOR_TOKEN_RE = /^bmc_[A-Za-z0-9_-]{43}$/;
export const ConnectorTokenSchema = z
  .string()
  .regex(CONNECTOR_TOKEN_RE, "expected a bmc_ connector token");

export const ConnectorSchema = z.object({
  id: IdSchema,
  agent_id: IdSchema,
  name: z.string(),
  scopes: z.array(ConnectorScopeTolerantSchema),
  token_prefix: z.string().length(8),
  created_at: TimestampSchema,
  expires_at: TimestampSchema,
  last_used_at: TimestampSchema.nullable(),
  revoked_at: TimestampSchema.nullable(),
});
export type Connector = z.infer<typeof ConnectorSchema>;

export const CreateConnectorRequestSchema = requestObject({
  name: visibleTextSchema({ min: 1, max: 64 }),
  scopes: z.array(ConnectorScopeSchema).min(1).default(["chat"]),
  expires_in_days: z.int().min(1).max(P1_LIMITS.connector_token_max_days).optional(),
});
export const CreateConnectorResponseSchema = responseObject({
  connector: ConnectorSchema,
  token: ConnectorTokenSchema,
});
export const ConnectorListResponseSchema = responseObject({ connectors: z.array(ConnectorSchema) });

export function connectorAllowsScope(
  scopes: readonly string[],
  toolScope: ConnectorScope,
): boolean {
  return scopes.includes(toolScope);
}
