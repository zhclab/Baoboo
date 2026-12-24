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
import { setTimeout as sleepFor } from "node:timers/promises";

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

export const QUIET_RETRY_WAITS_MS: readonly number[] = [500, 1500];

class SignedArtifactUnavailable extends Error {}

const said = (e: SignedArtifactUnavailable): unknown => e.cause ?? e;

export async function fetchSigned(
  f: typeof fetch,
  base: string,
  name: string,
  o: {
    keys?: string[];
    timeoutMs?: number;
    retryBudgetMs?: number;
    retryWaitsMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<Buffer> {
  const keys = o.keys ?? pinnedReleaseKeys();
  if (keys.length === 0) throw new Error(NO_RELEASE_KEY_MESSAGE);
  const waits = o.retryWaitsMs ?? [];
  const budget = o.retryBudgetMs === undefined ? undefined : AbortSignal.timeout(o.retryBudgetMs);
  const requestSignal = () => {
    const request = AbortSignal.timeout(o.timeoutMs ?? 15_000);
    return budget ? AbortSignal.any([request, budget]) : request;
  };
  for (let i = 0; ; i++) {
    try {
      return await fetchSignedOnce(f, base, name, keys, requestSignal);
    } catch (e) {
      if (!(e instanceof SignedArtifactUnavailable)) throw e;
      if (i >= waits.length || budget?.aborted) throw said(e);
      try {
        if (o.sleep) await o.sleep(waits[i]!);
        else await sleepFor(waits[i]!, undefined, { signal: budget });
      } catch (stop) {
        if (budget?.aborted) throw said(e);
        throw stop;
      }
    }
  }
}

async function fetchSignedOnce(
  f: typeof fetch,
  base: string,
  name: string,
  keys: string[],
  requestSignal: () => AbortSignal,
): Promise<Buffer> {
  const res = await request(f, `${base}/${name}`, requestSignal(), `${name} did not answer.`);
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    const message = `${name} answered ${res.status}`;
    if (unavailableStatus(res.status)) throw new SignedArtifactUnavailable(message);
    throw new Error(message);
  }
  const bytes = await readCapped(res, UPDATE_LIMITS.signedFileBytes);
  const ref = BAD_SIGNATURE_MESSAGE(name);
  const rs = await request(f, `${base}/${name}.sig`, requestSignal(), ref);
  if (!rs.ok) {
    void rs.body?.cancel().catch(() => {});
    if (unavailableStatus(rs.status)) throw new SignedArtifactUnavailable(ref);
    throw new Error(ref);
  }
  let sig: string;
  try {
    sig = (await readCapped(rs, UPDATE_LIMITS.noteBytes)).toString("utf8").slice(0, 4096);
  } catch (cause) {
    if ((cause as { name?: string }).name === "TimeoutError")
      throw new SignedArtifactUnavailable(ref, { cause });
    if (cause instanceof TypeError)
      throw new SignedArtifactUnavailable(ref, { cause: new TypeError("fetch failed", { cause }) });
    throw new Error(ref, { cause });
  }
  if (!verifyReleaseSignature(name, bytes, sig, keys)) throw new Error(ref);
  return bytes;
}

function unavailableStatus(status: number): boolean {
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

async function request(
  f: typeof fetch,
  url: string,
  signal: AbortSignal,
  unavailable: string,
): Promise<Response> {
  try {
    return await f(url, { signal });
  } catch (cause) {
    throw new SignedArtifactUnavailable(unavailable, { cause });
  }
}
