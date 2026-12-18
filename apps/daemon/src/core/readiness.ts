// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostVersionOf } from "./host-version.js";
import fs from "node:fs";
import { ReadinessSchema, type HEADLESS_READINESS, type Readiness } from "@baoboo/protocol";
import { SERVICE_ENV, plistPath, unitPath } from "../commands/service.js";
import { userHome } from "./host-paths.js";
import type { HostFailureReason } from "@baoboo/protocol";
import type { Store } from "./store.js";
import {
  BLOCK_MS,
  blockingHostFailure,
  headlessReadiness,
  mayHaveHostRecord,
  readHostHealth,
  type HostHealthEntry,
} from "../status/host-health.js";

export type HeadlessReadiness = (typeof HEADLESS_READINESS)[number];

export const READINESS_READ_TIMEOUT_MS = 5000;

export interface ReadinessFacts {
  live: number | undefined;
  headless: HeadlessReadiness;
  headless_reason?: HostFailureReason;
}

export async function overlayHostHealth(
  facts: ReadinessFacts,
  store: Store,
  hostKey: string,
  fingerprintOf: () => string | undefined,
  recheck?: (blocked: HostHealthEntry) => Promise<unknown>,
): Promise<ReadinessFacts> {
  if (!mayHaveHostRecord(store, hostKey) || !readHostHealth(store)[hostKey]) return facts;
  const fingerprint = fingerprintOf();
  const blocked = blockingHostFailure(store, hostKey, fingerprint);
  if (blocked && blocked.reason === "signed_out" && recheck) await recheck(blocked);
  return withHostHealth(facts, store, hostKey, fingerprint);
}

export function withHostHealth(
  facts: ReadinessFacts,
  store: Store,
  hostKey: string,
  fingerprint: string | undefined,
  now = Date.now(),
): ReadinessFacts {
  const r = headlessReadiness(store, [hostKey], { [hostKey]: fingerprint }, now);
  if (r.headless === "ok" || !r.headless_reason) return facts;
  return { ...facts, headless: r.headless, headless_reason: r.headless_reason };
}

export function programKind(env: NodeJS.ProcessEnv): Readiness["program"] {
  return env[SERVICE_ENV] === "1" ? "service" : "terminal";
}

export function serviceInstalled(
  o: { home?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): boolean {
  const home = o.home ?? userHome();
  const platform = o.platform ?? process.platform;
  try {
    if (platform === "darwin") return fs.existsSync(plistPath(home));
    if (platform === "linux") return fs.existsSync(unitPath(home, o.env ?? process.env));
  } catch {
  }
  return false;
}

export function buildReadiness(
  facts: ReadinessFacts,
  o: { env: NodeJS.ProcessEnv; version: string; serviceInstalled: boolean },
): Readiness {
  const live = facts.live ?? 0;
  const headless: HeadlessReadiness =
    facts.live === undefined && facts.headless !== "ok" ? "unknown" : facts.headless;
  return ReadinessSchema.parse({
    receivers: {
      live,
      headless,
      ...(headless === facts.headless && facts.headless_reason
        ? { headless_reason: facts.headless_reason }
        : {}),
    },
    program: programKind(o.env),
    service_installed: o.serviceInstalled,
    version: o.version.slice(0, 40),
  });
}

export async function readFacts(
  read: () => Promise<ReadinessFacts>,
  timeoutMs = READINESS_READ_TIMEOUT_MS,
): Promise<ReadinessFacts> {
  const unknown: ReadinessFacts = { live: undefined, headless: "unknown" };
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<ReadinessFacts>((ok) => {
        t = setTimeout(() => ok(unknown), timeoutMs);
      }),
    ]);
  } catch {
    return unknown;
  } finally {
    clearTimeout(t);
  }
}

export function sameReadiness(a: Readiness | undefined, b: Readiness): boolean {
  return !!a && JSON.stringify(a) === JSON.stringify(b);
}

const VERSION_CACHE_MS = 10 * 60_000;

export function headlessProbe(o: {
  kind: "claude" | "codex" | "other" | "none";
  bin: () => string | undefined;
  version: (bin: string) => Promise<string | undefined>;
  measured: readonly string[] | (() => readonly string[]);
  signedIn?: () => "yes" | "no" | "unknown" | Promise<"yes" | "no" | "unknown">;
  now?: () => number;
  localRoute?: (version: string) => boolean | Promise<boolean>;
  identity?: (bin: string) => string | undefined;
  onVersion?: (version: string) => void;
}): () => Promise<HeadlessReadiness> {
  let cached: { at: number; bin: string; id?: string; v?: string } | undefined;
  const now = o.now ?? Date.now;
  return async () => {
    if (o.kind === "none") return "missing";
    let bin: string | undefined;
    try {
      bin = o.bin();
    } catch {
      return "unknown";
    }
    if (!bin) return o.kind === "other" ? "unknown" : "missing";
    if (o.kind !== "claude") return "unknown";
    let id: string | undefined;
    try {
      id = o.identity?.(bin);
    } catch {
      id = undefined;
    }
    if (!(
      cached &&
      cached.bin === bin &&
      cached.id === id &&
      now() - cached.at < VERSION_CACHE_MS
    )) {
      let v: string | undefined;
      try {
        v = hostVersionOf(await o.version(bin));
      } catch {
        v = undefined;
      }
      cached = { at: now(), bin, ...(id ? { id } : {}), ...(v ? { v } : {}) };
      if (v) {
        try {
          o.onVersion?.(v);
        } catch {
        }
      }
    }
    let version: HeadlessReadiness;
    if (!cached.v) version = "unknown";
    else {
      try {
        const list = typeof o.measured === "function" ? o.measured() : o.measured;
        version = list.includes(cached.v) ? "ok" : "unchecked_version";
      } catch {
        version = "unknown";
      }
    }
    if (version === "unchecked_version" && o.localRoute && cached?.v) {
      try {
        if (await o.localRoute(cached.v)) version = "ok";
      } catch {
      }
    }
    if (version !== "ok") return version;
    let signed: "yes" | "no" | "unknown";
    try {
      signed = (await o.signedIn?.()) ?? "unknown";
    } catch {
      signed = "unknown";
    }
    return signed === "yes" ? "ok" : signed === "no" ? "signed_out" : "unknown";
  };
}

export function measuredSignIn(
  check: () => Promise<"ok" | "no_stored_login" | "env_credential" | "unknown">,
  fallback: () => "yes" | "no" | "unknown",
  o: { ttlMs?: number; retryMs?: number; now?: () => number } = {},
): () => Promise<"yes" | "no" | "unknown"> {
  const now = o.now ?? Date.now;
  let last: { at: number; value: "yes" | "no" | "unknown" } | undefined;
  return async () => {
    const age = last ? now() - last.at : Infinity;
    if (!last || age >= (last.value === "yes" ? (o.ttlMs ?? 300_000) : (o.retryMs ?? 15_000))) {
      let s: Awaited<ReturnType<typeof check>>;
      try {
        s = await check();
      } catch {
        s = "unknown";
      }
      last = {
        at: now(),
        value: s === "ok" ? "yes" : s === "unknown" ? fallback() : "no",
      };
    }
    return last.value;
  };
}

export function lastRunSignInHint(
  db: Parameters<typeof lastRunSignedIn>[0],
  now: number = Date.now(),
): "yes" | "unknown" {
  if (lastRunSignedIn(db) !== "yes") return "unknown";
  const row = db
    .prepare(
      "SELECT created_at FROM wake_runs WHERE cli = 'claude' AND record_only = 0 ORDER BY created_at DESC LIMIT 1",
    )
    .get() as { created_at: string } | undefined;
  const at = row ? Date.parse(row.created_at) : NaN;
  return Number.isFinite(at) && now - at < BLOCK_MS ? "yes" : "unknown";
}

export function lastRunSignedIn(db: {
  prepare(sql: string): { get(...a: unknown[]): unknown };
}): "yes" | "no" | "unknown" {
  const row = db
    .prepare(
      "SELECT outcome, error, exit_code FROM wake_runs WHERE cli = 'claude' AND record_only = 0 ORDER BY created_at DESC LIMIT 1",
    )
    .get() as
    { outcome: string | null; error: string | null; exit_code: number | null } | undefined;
  if (!row) return "unknown";
  if (
    /signed out|isn't signed in|couldn't use its sign-in|not logged in|log ?in/i.test(
      row.error ?? "",
    )
  )
    return "no";
  if ((row.outcome === "replied" || row.outcome === "no_reply") && row.exit_code === 0)
    return "yes";
  return "unknown";
}
