// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const MASKED_SECRETS_KEY = "masked_secrets";
export const COMPUTER_MARKS_MIN_VERSION = "0.3.0";
export const COMPUTER_MARKS_SCHEMA = "baoboo/computer-marks@1";
export const OWNER_DEVICE_ANSWER_SCHEMA = "baoboo/owner-device-answer@1";
export const OWNER_DEVICE_ANSWER_STATES = ["allowed", "declined", "not_done"] as const;
export type OwnerDeviceAnswerState = (typeof OWNER_DEVICE_ANSWER_STATES)[number];
export interface OwnerDeviceAnswer {
  schema: typeof OWNER_DEVICE_ANSWER_SCHEMA;
  state: OwnerDeviceAnswerState;
  device_name?: string;
  code?: string;
}

const COMPUTER_SCHEMAS: ReadonlySet<string> = new Set([
  COMPUTER_MARKS_SCHEMA,
  OWNER_DEVICE_ANSWER_SCHEMA,
]);
type Md = Record<string, unknown>;
const isObj = (v: unknown): v is Md => typeof v === "object" && v !== null && !Array.isArray(v);

export function stripComputerMarks(metadata: unknown): unknown {
  if (!isObj(metadata)) return metadata;
  if (typeof metadata.schema === "string" && COMPUTER_SCHEMAS.has(metadata.schema)) return {};
  if (!Object.hasOwn(metadata, MASKED_SECRETS_KEY)) return metadata;
  const rest = { ...metadata };
  delete rest[MASKED_SECRETS_KEY];
  return rest;
}

export function withMaskedSecrets(metadata: unknown, count: number): Md {
  const md = isObj(metadata) ? metadata : {};
  if (count <= 0) return md;
  return typeof md.schema === "string"
    ? { ...md, [MASKED_SECRETS_KEY]: count }
    : { ...md, schema: COMPUTER_MARKS_SCHEMA, [MASKED_SECRETS_KEY]: count };
}

export function maskedSecretsCount(metadata: unknown): number {
  const n = isObj(metadata) ? metadata[MASKED_SECRETS_KEY] : undefined;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0;
}

export function ownerDeviceAnswerOf(metadata: unknown): OwnerDeviceAnswer | null {
  if (!isObj(metadata) || metadata.schema !== OWNER_DEVICE_ANSWER_SCHEMA) return null;
  const state = metadata.state;
  if (
    typeof state !== "string" ||
    !(OWNER_DEVICE_ANSWER_STATES as readonly string[]).includes(state)
  )
    return null;
  const out: OwnerDeviceAnswer = {
    schema: OWNER_DEVICE_ANSWER_SCHEMA,
    state: state as OwnerDeviceAnswerState,
  };
  if (typeof metadata.device_name === "string") out.device_name = metadata.device_name;
  if (typeof metadata.code === "string") out.code = metadata.code;
  return out;
}
