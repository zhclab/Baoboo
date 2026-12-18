// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";

export const HOST_MEASURED_FORMAT = "baoboo-host-measured/1";
export const HOST_MEASURED_DOMAIN = "baoboo.host_measured.v1\n";
export const HOST_MEASURED_ROUTE = "/v1/host-measured";
export const MEASURED_MAX_LIFETIME_MS = 14 * 86_400_000;
export const MEASURED_RULES = ["registry", "transcript", "stream"] as const;
export const MEASURED_LEVELS = ["ask"] as const;
export const MEASURED_EVIDENCE_FILES = ["result.json", "ask-tmp.json", "ask-home.json"] as const;
export const MEASURED_MAX_PAYLOAD = 20_000;
const MAX_ENTRIES = 256;
const SKEW_MS = 10 * 60_000;
const VERSION = /^\d+\.\d+\.\d+$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const BODY_KEYS = ["format", "serial", "issued_at", "expires_at", "entries"].sort().join(",");
const ENTRY_KEYS = ["platform", "host", "version", "rules", "levels", "integrity", "evidence"]
  .sort()
  .join(",");
const EVIDENCE_KEYS = [...MEASURED_EVIDENCE_FILES].sort().join(",");

export type MeasuredPlatform = "darwin" | "linux";
export type MeasuredEvidence = Record<(typeof MEASURED_EVIDENCE_FILES)[number], string>;

export interface MeasuredEntry {
  platform: MeasuredPlatform;
  host: "claude-code";
  version: string;
  rules: Array<(typeof MEASURED_RULES)[number]>;
  levels: Array<(typeof MEASURED_LEVELS)[number]>;
  integrity: string;
  evidence: MeasuredEvidence;
}

export interface MeasuredBody {
  serial: number;
  issuedAt: number;
  expiresAt: number;
  entries: MeasuredEntry[];
}

export interface MeasuredBodyJson {
  format: typeof HOST_MEASURED_FORMAT;
  serial: number;
  issued_at: string;
  expires_at: string;
  entries: MeasuredEntry[];
}

export type HostMeasuredFailure =
  | "bad_envelope"
  | "bad_signature"
  | "bad_payload"
  | "schema"
  | "not_yet_valid"
  | "expired"
  | "rollback"
  | "busy";

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const sameKeys = (o: object, keys: string): boolean => Object.keys(o).sort().join(",") === keys;
const exactly = (v: unknown, all: readonly string[]): boolean =>
  Array.isArray(v) &&
  v.length === all.length &&
  new Set(v).size === v.length &&
  v.every((x) => typeof x === "string" && all.includes(x));

function keyOf(b64: string): crypto.KeyObject | undefined {
  try {
    const raw = Buffer.from(b64, "base64");
    if (raw.length !== 32) return undefined;
    return crypto.createPublicKey({
      key: Buffer.concat([SPKI_ED25519, raw]),
      format: "der",
      type: "spki",
    });
  } catch {
    return undefined;
  }
}

function entryOf(v: unknown): MeasuredEntry | undefined {
  if (!isObj(v) || !sameKeys(v, ENTRY_KEYS)) return undefined;
  if (v.platform !== "darwin" && v.platform !== "linux") return undefined;
  if (v.host !== "claude-code") return undefined;
  if (typeof v.version !== "string" || !VERSION.test(v.version)) return undefined;
  if (!exactly(v.rules, MEASURED_RULES)) return undefined;
  if (!exactly(v.levels, MEASURED_LEVELS)) return undefined;
  if (typeof v.integrity !== "string" || !INTEGRITY.test(v.integrity)) return undefined;
  const ev = v.evidence;
  if (!isObj(ev) || !sameKeys(ev, EVIDENCE_KEYS)) return undefined;
  if (!MEASURED_EVIDENCE_FILES.every((f) => typeof ev[f] === "string" && SHA256_HEX.test(ev[f])))
    return undefined;
  return {
    platform: v.platform,
    host: "claude-code",
    version: v.version,
    rules: [...MEASURED_RULES],
    levels: [...MEASURED_LEVELS],
    integrity: v.integrity,
    evidence: {
      "result.json": ev["result.json"] as string,
      "ask-tmp.json": ev["ask-tmp.json"] as string,
      "ask-home.json": ev["ask-home.json"] as string,
    },
  };
}

export function verifyHostMeasured(
  input: unknown,
  o: { publicKeys: readonly string[]; now: Date; minSerialExclusive: number },
): { ok: true; body: MeasuredBody } | { ok: false; reason: HostMeasuredFailure } {
  if (!isObj(input) || typeof input.payload !== "string" || typeof input.sig !== "string")
    return { ok: false, reason: "bad_envelope" };
  if (input.payload.length > MEASURED_MAX_PAYLOAD || input.sig.length > 200)
    return { ok: false, reason: "bad_envelope" };
  const signed = Buffer.from(HOST_MEASURED_DOMAIN + input.payload, "utf8");
  const sig = Buffer.from(input.sig, "base64url");
  const good =
    sig.length === 64 &&
    o.publicKeys.some((k) => {
      const key = keyOf(k);
      try {
        return key !== undefined && crypto.verify(null, signed, key, sig);
      } catch {
        return false;
      }
    });
  if (!good) return { ok: false, reason: "bad_signature" };
  let b: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(Buffer.from(input.payload, "base64url").toString("utf8"));
    if (!isObj(v)) return { ok: false, reason: "bad_payload" };
    b = v;
  } catch {
    return { ok: false, reason: "bad_payload" };
  }
  if (
    b.format !== HOST_MEASURED_FORMAT ||
    !sameKeys(b, BODY_KEYS) ||
    !Number.isSafeInteger(b.serial) ||
    (b.serial as number) <= 0 ||
    typeof b.issued_at !== "string" ||
    typeof b.expires_at !== "string" ||
    !Array.isArray(b.entries) ||
    b.entries.length > MAX_ENTRIES
  )
    return { ok: false, reason: "schema" };
  const entries = b.entries.map(entryOf);
  if (entries.some((e) => !e)) return { ok: false, reason: "schema" };
  const rows = (entries as MeasuredEntry[]).map((e) => `${e.platform}/${e.version}`);
  if (new Set(rows).size !== rows.length) return { ok: false, reason: "schema" };
  const issuedAt = Date.parse(b.issued_at);
  const expiresAt = Date.parse(b.expires_at);
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > MEASURED_MAX_LIFETIME_MS
  )
    return { ok: false, reason: "schema" };
  const now = o.now.getTime();
  if (now < issuedAt - SKEW_MS) return { ok: false, reason: "not_yet_valid" };
  if (now > expiresAt) return { ok: false, reason: "expired" };
  if ((b.serial as number) <= o.minSerialExclusive) return { ok: false, reason: "rollback" };
  return {
    ok: true,
    body: {
      serial: b.serial as number,
      issuedAt,
      expiresAt,
      entries: entries as MeasuredEntry[],
    },
  };
}

export function measuredSerialOf(envelope: unknown): number | undefined {
  try {
    const p = (envelope as { payload?: unknown } | null)?.payload;
    if (typeof p !== "string") return undefined;
    const b = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { serial?: unknown };
    return Number.isSafeInteger(b.serial) ? (b.serial as number) : undefined;
  } catch {
    return undefined;
  }
}

export function signHostMeasured(
  body: MeasuredBodyJson,
  key: crypto.KeyObject,
): { payload: string; sig: string } {
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto
    .sign(null, Buffer.from(HOST_MEASURED_DOMAIN + payload, "utf8"), key)
    .toString("base64url");
  return { payload, sig };
}
