// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  releaseSigningInput,
  verifyReleaseSignature as verifyShared,
} from "@baoboo/protocol/release-accept";
import { readCapped, UPDATE_LIMITS } from "./read-capped.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

declare const __BAOBOO_RELEASE_PUBKEYS__: string[] | undefined;

export { RELEASE_SIG_DOMAIN } from "@baoboo/protocol/release-accept";

export function pinnedReleaseKeys(): string[] {
  if (typeof __BAOBOO_RELEASE_PUBKEYS__ !== "undefined") return [...__BAOBOO_RELEASE_PUBKEYS__];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const j = JSON.parse(
      fs.readFileSync(path.resolve(here, "../../packaging/release-keys.json"), "utf8"),
    ) as { keys?: unknown };
    return Array.isArray(j.keys) ? j.keys.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

declare const __BAOBOO_WATCH_PUBKEYS__: string[] | undefined;

export function pinnedWatchKeys(): string[] {
  const release = new Set(pinnedReleaseKeys());
  const raw = ((): unknown => {
    if (typeof __BAOBOO_WATCH_PUBKEYS__ !== "undefined") return [...__BAOBOO_WATCH_PUBKEYS__];
    try {
      const here = path.dirname(fileURLToPath(import.meta.url));
      return (
        JSON.parse(
          fs.readFileSync(path.resolve(here, "../../packaging/release-keys.json"), "utf8"),
        ) as { watch_keys?: unknown }
      ).watch_keys;
    } catch {
      return [];
    }
  })();
  return watchKeysOf(raw, release);
}

declare const __BAOBOO_MEASURE_PUBKEYS__: string[] | undefined;

export function pinnedMeasureKeys(): string[] {
  const raw = ((): unknown => {
    if (typeof __BAOBOO_MEASURE_PUBKEYS__ !== "undefined") return [...__BAOBOO_MEASURE_PUBKEYS__];
    try {
      const here = path.dirname(fileURLToPath(import.meta.url));
      return (
        JSON.parse(
          fs.readFileSync(path.resolve(here, "../../packaging/release-keys.json"), "utf8"),
        ) as { measure_keys?: unknown }
      ).measure_keys;
    } catch {
      return [];
    }
  })();
  return measureKeysOf(raw, new Set(pinnedReleaseKeys()), pinnedWatchKeys());
}

export function measureKeysOf(
  raw: unknown,
  release: ReadonlySet<string>,
  watch: readonly string[],
): string[] {
  return watchKeysOf(raw, new Set([...release, ...watch]));
}

export function canonicalKey(k: unknown): string | undefined {
  if (typeof k !== "string" || !/^[A-Za-z0-9+/_-]{43}={0,1}$/.test(k)) return undefined;
  const raw = Buffer.from(k.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return raw.length === 32 ? raw.toString("base64") : undefined;
}

export function watchKeysOf(raw: unknown, release: ReadonlySet<string>): string[] {
  const rel = new Set([...release].map(canonicalKey).filter((k): k is string => !!k));
  const out: string[] = [];
  for (const k of Array.isArray(raw) ? (raw as unknown[]) : []) {
    const c = canonicalKey(k);
    if (c && !out.includes(c) && !rel.has(c)) out.push(c);
  }
  return out;
}

export { releaseSigningInput };
export function verifyReleaseSignature(
  name: string,
  bytes: Uint8Array,
  sigFile: string,
  keys: string[] = pinnedReleaseKeys(),
): boolean {
  return verifyShared(name, bytes, sigFile, keys);
}

export function signReleaseFile(
  name: string,
  bytes: Uint8Array,
  privateKey: crypto.KeyObject,
): string {
  return `${crypto.sign(null, releaseSigningInput(name, bytes), privateKey).toString("base64")}\n`;
}

export function rawPublicKey(key: crypto.KeyObject): string {
  const pub = key.type === "public" ? key : crypto.createPublicKey(key);
  const der = pub.export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64");
}

export const NO_RELEASE_KEY_MESSAGE =
  "This copy has no release key, so Baoboo stopped before downloading. Ask whoever supplied it for current install instructions for a copy that can verify updates.";
export const BAD_SIGNATURE_MESSAGE = (name: string): string =>
  `${name} is not signed by Baoboo's release key (the signature is missing or wrong). Nothing was installed.`;

export const QUIET_RETRY_WAITS_MS: readonly number[] = [2000, 4000, 8000, 15000, 30000];

export async function fetchSigned(
  f: typeof fetch,
  base: string,
  name: string,
  o: {
    keys?: string[];
    timeoutMs?: number;
    retryWaitsMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<Buffer> {
  const keys = o.keys ?? pinnedReleaseKeys();
  if (keys.length === 0) throw new Error(NO_RELEASE_KEY_MESSAGE);
  const waits = o.retryWaitsMs ?? [];
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; ; i++) {
    try {
      return await fetchSignedOnce(f, base, name, keys, o.timeoutMs ?? 15_000);
    } catch (e) {
      if (i >= waits.length) throw e;
      await sleep(waits[i]!);
    }
  }
}

async function fetchSignedOnce(
  f: typeof fetch,
  base: string,
  name: string,
  keys: string[],
  timeout: number,
): Promise<Buffer> {
  const res = await f(`${base}/${name}`, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${name} answered ${res.status}`);
  const bytes = await readCapped(res, UPDATE_LIMITS.signedFileBytes);
  let sig = "";
  try {
    const rs = await f(`${base}/${name}.sig`, { signal: AbortSignal.timeout(timeout) });
    if (rs.ok)
      sig = (await readCapped(rs, UPDATE_LIMITS.noteBytes)).toString("utf8").slice(0, 4096);
  } catch {
  }
  if (!verifyReleaseSignature(name, bytes, sig, keys)) throw new Error(BAD_SIGNATURE_MESSAGE(name));
  return bytes;
}
