// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, LIMITS } from "../common.js";
import {
  GRANT_LIMITS,
  GrantNameSchema,
  GrantTimestampSchema,
  canonicalGrantJson,
} from "./grant.js";

export const OWNER_TURN_DOMAIN = "baoboo-owner-turn" as const;
export const OWNER_TURN_SIGNING_PREFIX = `${OWNER_TURN_DOMAIN}/v1\n`;
export const OWNER_TURN_SCHEMA = "baoboo/owner-turn@1" as const;
export const OWNER_DEVICE_SCHEMA = "baoboo/owner-device@1" as const;
export const OWNER_DEVICE_OFF_SCHEMA = "baoboo/owner-device-off@1" as const;

export const OWNER_TURN_LIMITS = {
  deadline_ms: 24 * 60 * 60 * 1000,
  future_skew_ms: 5 * 60 * 1000,
  permission_answer_ms: 10 * 60 * 1000,
  register_ms: 30 * 60 * 1000,
} as const;

const KEY_ID = z.string().regex(/^[0-9a-f]{32}$/);
const SHA256_HEX = z.string().regex(/^[0-9a-f]{64}$/);
const B64URL_32 = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
const B64URL_64 = z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/);

export const OwnerTurnBodySchema = z.strictObject({
  kind: z.literal("turn"),
  owner_id: IdSchema,
  ai_id: IdSchema,
  conversation_id: IdSchema,
  client_msg_id: IdSchema,
  text_sha256: SHA256_HEX,
  attachments: z.array(SHA256_HEX).max(LIMITS.attachments_max),
  signed_at: GrantTimestampSchema,
  key_id: KEY_ID,
});
export type OwnerTurnBody = z.infer<typeof OwnerTurnBodySchema>;

export const OwnerPermissionAnswerBodySchema = z.strictObject({
  kind: z.literal("permission_answer"),
  owner_id: IdSchema,
  ai_id: IdSchema,
  conversation_id: IdSchema,
  request_id: z.string().min(1).max(200),
  action_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  decision: z.enum(["allow", "deny"]),
  signed_at: GrantTimestampSchema,
  key_id: KEY_ID,
});
export type OwnerPermissionAnswerBody = z.infer<typeof OwnerPermissionAnswerBodySchema>;

export const OwnerDeviceRegisterBodySchema = z.strictObject({
  kind: z.literal("register"),
  owner_id: IdSchema,
  ai_id: IdSchema,
  public_key: B64URL_32,
  name: GrantNameSchema,
  signed_at: GrantTimestampSchema,
  key_id: KEY_ID,
});
export type OwnerDeviceRegisterBody = z.infer<typeof OwnerDeviceRegisterBodySchema>;

export type OwnerSignedBody = OwnerTurnBody | OwnerPermissionAnswerBody | OwnerDeviceRegisterBody;

export function ownerTurnSigningBytes(body: OwnerSignedBody): Uint8Array {
  return new TextEncoder().encode(OWNER_TURN_SIGNING_PREFIX + canonicalGrantJson({ ...body }));
}

export const OwnerTurnMetadataSchema = z.strictObject({
  schema: z.literal(OWNER_TURN_SCHEMA),
  v: z.literal(1),
  key_id: KEY_ID,
  signed_at: GrantTimestampSchema,
  sig: B64URL_64,
});
export type OwnerTurnMetadata = z.infer<typeof OwnerTurnMetadataSchema>;

export const OwnerDeviceMetadataSchema = z.strictObject({
  schema: z.literal(OWNER_DEVICE_SCHEMA),
  v: z.literal(1),
  key_id: KEY_ID,
  public_key: B64URL_32,
  name: GrantNameSchema,
  signed_at: GrantTimestampSchema,
  sig: B64URL_64,
});
export type OwnerDeviceMetadata = z.infer<typeof OwnerDeviceMetadataSchema>;

export const OwnerDeviceOffMetadataSchema = z.strictObject({
  schema: z.literal(OWNER_DEVICE_OFF_SCHEMA),
  v: z.literal(1),
  key_id: KEY_ID,
});
export type OwnerDeviceOffMetadata = z.infer<typeof OwnerDeviceOffMetadataSchema>;

export const OwnerPermissionSignatureSchema = z.strictObject({
  key_id: KEY_ID,
  signed_at: GrantTimestampSchema,
  sig: B64URL_64,
});
export type OwnerPermissionSignature = z.infer<typeof OwnerPermissionSignatureSchema>;

export function ownerDeviceCode(keyIdHex: string): string {
  if (!/^[0-9a-f]{32}$/.test(keyIdHex)) throw new TypeError("not a key id");
  const n = Number.parseInt(keyIdHex.slice(0, 8), 16) % 1_000_000;
  const d = String(n).padStart(6, "0");
  return `${d.slice(0, 3)} ${d.slice(3)}`;
}

/* eslint-disable no-control-regex */
const NAME_INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-control-regex */
export function ownerDeviceName(raw: string): string {
  const flat = String(raw ?? "")
    .normalize("NFKC")
    .replace(NAME_INVISIBLE, "")
    .trim();
  const cps = [...flat];
  while (cps.join("").length > GRANT_LIMITS.name_max) cps.pop();
  const cut = cps.join("").trim();
  return cut === "" ? "Baoboo app" : cut;
}

export const OWNER_PERMISSION_INPUT_MAX = 4000;

export function ownerPermissionActionText(
  toolName: string,
  inputJson: string,
  cwd: string | null | undefined,
): string {
  const folder = cwd ?? "";
  if (/[\r\n]/.test(folder)) throw new Error("a folder name with a line break cannot be signed");
  return `${toolName}\n${inputJson}\ncwd:${folder}`;
}
