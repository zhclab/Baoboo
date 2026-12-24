// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { BioSchema, DisplayNameSchema, visibleTextSchema } from "./names.js";
import {
  ActorRefSchema,
  tolerantEnum,
  IdSchema,
  LIMITS,
  LegacyHandleSchema,
  TimestampSchema,
  requestObject,
  responseObject,
} from "./common.js";
import { ActorStatusTolerantSchema, SlotsSchema } from "./actors.js";


export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new RangeError("not base64url");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}


export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const PAIRING_TOKEN_PREFIX = "PAIR-";
const PAIRING_BODY_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function normalizePairingToken(input: string): string | null {
  let s = input.replace(/[-\s]/g, "").toUpperCase();
  if (s.startsWith("PAIR")) s = s.slice(4);
  return PAIRING_BODY_RE.test(s) ? s : null;
}

export function isValidPairingToken(input: string): boolean {
  return normalizePairingToken(input) !== null;
}

export function formatPairingToken(body: string): string {
  const norm = normalizePairingToken(body);
  if (norm === null) throw new RangeError("not a pairing token");
  return PAIRING_TOKEN_PREFIX + (norm.match(/.{1,4}/g) as string[]).join("-");
}

export function encodePairingToken(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new RangeError("pairing token needs exactly 16 bytes");
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let body = "";
  for (let i = 0; i < LIMITS.pairing_token_chars; i++) {
    body = CROCKFORD_ALPHABET[Number(n & 31n)] + body;
    n >>= 5n;
  }
  return formatPairingToken(body);
}

export const PairingTokenSchema = z
  .string()
  .refine(isValidPairingToken, "expected a PAIR-… pairing token");


export const PublicKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "expected a 32-byte base64url key");
export const SignatureSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{86}$/, "expected a 64-byte base64url signature");
export const FINGERPRINT_RE = /^(?:[0-9a-f]{4}:){7}[0-9a-f]{4}$/;
export const FingerprintSchema = z
  .string()
  .regex(FINGERPRINT_RE, "expected 8 colon-separated hex groups");
export const PENDING_DEVICE_FINGERPRINT_PLACEHOLDER = "0000:0000:0000:0000:0000:0000:0000:0000";
export const NonceSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "expected a 32-byte base64url nonce");
export const AccessTokenSchema = z.string().regex(/^bat_.+/, "expected an opaque bat_ token");

export async function fingerprintPublicKey(publicKey: string | Uint8Array): Promise<string> {
  const raw = typeof publicKey === "string" ? base64UrlDecode(publicKey) : publicKey;
  if (raw.length !== LIMITS.public_key_bytes) {
    throw new RangeError(`public key must be ${LIMITS.public_key_bytes} bytes, got ${raw.length}`);
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(raw)));
  const hex = Array.from(digest.subarray(0, LIMITS.fingerprint_bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return (hex.match(/.{4}/g) as string[]).join(":");
}

export const DEVICE_AUTH_DOMAIN = "baoboo-device-auth-v1";

export interface DeviceAuthPayloadInput {
  device_id: string;
  challenge_id: string;
  nonce: string;
  expires_at: string;
}

export function buildDeviceAuthPayload(input: DeviceAuthPayloadInput): string {
  return [
    DEVICE_AUTH_DOMAIN,
    input.device_id,
    input.challenge_id,
    input.nonce,
    input.expires_at,
  ].join("\n");
}


export const DEVICE_DRIVERS = ["claude-code", "codex", "builtin", "other"] as const;
export const DeviceDriverSchema = z.enum(DEVICE_DRIVERS);
export type DeviceDriver = z.infer<typeof DeviceDriverSchema>;
export const DEVICE_PLATFORMS = ["darwin", "linux", "win32"] as const;
export const DevicePlatformSchema = z.enum(DEVICE_PLATFORMS);
export const DEVICE_STATUSES = ["pending_confirm", "active", "revoked"] as const;
export const DeviceStatusSchema = z.enum(DEVICE_STATUSES);
export const DeviceStatusTolerantSchema = tolerantEnum(DEVICE_STATUSES);
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;

export const DeviceSchema = z
  .object({
    id: IdSchema,
    actor_id: IdSchema,
    name: z.string().nullable(),
    platform: z.string().nullable(),
    driver: z.string(),
    fingerprint: FingerprintSchema.or(z.string().regex(/^[0-9a-f]{4}:[0-9a-f]{4}$/)),
    check_code_prefix: z
      .string()
      .regex(/^[0-9a-f]{4}:[0-9a-f]{4}$/)
      .optional(),
    status: DeviceStatusTolerantSchema,
    last_seen_at: TimestampSchema.nullable(),
    created_at: TimestampSchema,
    age_ms: z.number().int().nonnegative().optional(),
    removed_by: z.literal("device").optional(),
    host: z
      .object({
        name: z.string(),
        version: z.string().nullable(),
        platform: z.string(),
        reported_at: TimestampSchema,
      })
      .optional(),
  })
  .refine((d) => d.status === "pending_confirm" || FINGERPRINT_RE.test(d.fingerprint), {
    path: ["fingerprint"],
    message: "expected a full settled device fingerprint",
  });
export type Device = z.infer<typeof DeviceSchema>;


export const HostNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}(:[a-z0-9][a-z0-9_-]{0,47})?$/);
export const HOST_PLATFORMS = ["darwin", "linux", "win32", "other"] as const;
export const DeviceHostReportSchema = z.strictObject({
  v: z.literal(1),
  host: HostNameSchema.max(64),
  host_version: z
    .string()
    .regex(/^[0-9]+\.[0-9]+\.[0-9]+([.+-][0-9A-Za-z.-]{1,32})?$/)
    .max(48)
    .nullable(),
  platform: z.enum(HOST_PLATFORMS),
});
export type DeviceHostReport = z.infer<typeof DeviceHostReportSchema>;


export const CreateAgentRequestSchema = requestObject({
  handle: LegacyHandleSchema.optional(),
  display_name: DisplayNameSchema,
  bio: BioSchema.optional(),
  avatar_file_id: IdSchema.nullable().optional(),
  base_model: z.string().optional(),
});
export type CreateAgentRequest = z.infer<typeof CreateAgentRequestSchema>;

export const PairingInfoSchema = z.object({
  device_id: IdSchema.optional(),
  token: PairingTokenSchema,
  expires_at: TimestampSchema,
});

export const CreateAgentResponseSchema = responseObject({
  agent: ActorRefSchema,
  status: ActorStatusTolerantSchema,
  pairing: PairingInfoSchema,
  slots: SlotsSchema,
});

export const PairRequestSchema = requestObject({
  pairing_token: PairingTokenSchema,
  public_key: PublicKeySchema,
  device_name: visibleTextSchema({ max: LIMITS.device_name_max_codepoints }).optional(),
  platform: DevicePlatformSchema.optional(),
  driver: DeviceDriverSchema,
  client_version: z.string().optional(),
  expected_owner_id: IdSchema.optional(),
});
export type PairRequest = z.infer<typeof PairRequestSchema>;

export const PairResponseSchema = responseObject({
  device_id: IdSchema,
  actor_id: IdSchema,
  status: DeviceStatusTolerantSchema,
  fingerprint: FingerprintSchema,
});

export const ConfirmDeviceRequestSchema = requestObject({ fingerprint: FingerprintSchema });
export const DeviceResponseSchema = responseObject({ device: DeviceSchema });


export const ChallengeRequestSchema = requestObject({ device_id: IdSchema });
export const ChallengeResponseSchema = responseObject({
  challenge_id: IdSchema,
  nonce: NonceSchema,
  expires_at: TimestampSchema,
});
export type ChallengeResponse = z.infer<typeof ChallengeResponseSchema>;

export const TokenRequestSchema = requestObject({
  device_id: IdSchema,
  challenge_id: IdSchema,
  signature: SignatureSchema,
});
export const TokenResponseSchema = responseObject({
  token_type: z.literal("Bearer"),
  access_token: AccessTokenSchema,
  expires_at: TimestampSchema,
  actor_id: IdSchema,
  device_id: IdSchema,
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const PairingResponseSchema = responseObject({ pairing: PairingInfoSchema });
