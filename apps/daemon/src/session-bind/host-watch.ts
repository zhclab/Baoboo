// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import path from "node:path";
import { pinnedWatchKeys } from "../core/release-sig.js";
import {
  readTextOrUnreadable,
  withFileLock,
  withFileLockAsync,
  writeDurable,
} from "./grants-files.js";
import { HOST_IDS, VERSION_FORMAT, type HostId, sinceFor } from "./host-rules-base.js";
import type { HostRulesStore, Lift, WatchTrust } from "./host-rules.js";
import { anchorRoot } from "./roster-anchor.js";

export const HOST_WATCH_FORMAT = "baoboo-host-watch/1";
export const HOST_WATCH_DOMAIN = "baoboo.host_watch.v1\n";
export const WATCH_MAX_LIFETIME_MS = 7 * 86_400_000;
const BODY_KEYS = ["format", "serial", "issued_at", "expires_at", "hold"].sort().join(",");
const MAX_PAYLOAD = 20_000;
const MAX_HOLDS = 256;
const SKEW_MS = 10 * 60_000;
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

export type HostWatchFailure =
  | "bad_envelope"
  | "bad_signature"
  | "bad_payload"
  | "schema"
  | "not_yet_valid"
  | "expired"
  | "rollback"
  | "busy";

export interface Hold {
  host: HostId;
  version: string;
}

export interface WatchBody {
  serial: number;
  issuedAt: number;
  expiresAt: number;
  hold: Hold[];
}

export interface WatchBodyJson {
  format: typeof HOST_WATCH_FORMAT;
  serial: number;
  issued_at: string;
  expires_at: string;
  hold: Hold[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const sameKeys = (o: object, keys: string): boolean => Object.keys(o).sort().join(",") === keys;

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

function holdOf(v: unknown): Hold | undefined {
  if (!isObj(v) || !sameKeys(v, "host,version")) return undefined;
  if (typeof v.host !== "string" || !(HOST_IDS as readonly string[]).includes(v.host))
    return undefined;
  if (typeof v.version !== "string" || !VERSION_FORMAT.test(v.version)) return undefined;
  return { host: v.host as HostId, version: v.version };
}

export function verifyHostWatch(
  input: unknown,
  o: { publicKeys: readonly string[]; now: Date; minSerialExclusive: number },
): { ok: true; body: WatchBody } | { ok: false; reason: HostWatchFailure } {
  const env = input as { payload?: unknown; sig?: unknown } | null;
  if (!isObj(env) || typeof env.payload !== "string" || typeof env.sig !== "string")
    return { ok: false, reason: "bad_envelope" };
  if (env.payload.length > MAX_PAYLOAD || env.sig.length > 200)
    return { ok: false, reason: "bad_envelope" };
  const signed = Buffer.from(HOST_WATCH_DOMAIN + env.payload, "utf8");
  const sig = Buffer.from(env.sig, "base64url");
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
    const v: unknown = JSON.parse(Buffer.from(env.payload, "base64url").toString("utf8"));
    if (!isObj(v)) return { ok: false, reason: "bad_payload" };
    b = v;
  } catch {
    return { ok: false, reason: "bad_payload" };
  }
  if (
    b.format !== HOST_WATCH_FORMAT ||
    !sameKeys(b, BODY_KEYS) ||
    !Number.isSafeInteger(b.serial) ||
    (b.serial as number) <= 0 ||
    typeof b.issued_at !== "string" ||
    typeof b.expires_at !== "string" ||
    !Array.isArray(b.hold) ||
    b.hold.length > MAX_HOLDS
  )
    return { ok: false, reason: "schema" };
  const hold = b.hold.map(holdOf);
  if (hold.some((h) => !h)) return { ok: false, reason: "schema" };
  const keys = (hold as Hold[]).map((h) => `${h.host}/${h.version}`);
  if (new Set(keys).size !== keys.length) return { ok: false, reason: "schema" };
  const issuedAt = Date.parse(b.issued_at);
  const expiresAt = Date.parse(b.expires_at);
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > WATCH_MAX_LIFETIME_MS
  )
    return { ok: false, reason: "schema" };
  const now = o.now.getTime();
  if (now < issuedAt - SKEW_MS) return { ok: false, reason: "not_yet_valid" };
  if (now > expiresAt) return { ok: false, reason: "expired" };
  if ((b.serial as number) <= o.minSerialExclusive) return { ok: false, reason: "rollback" };
  return {
    ok: true,
    body: { serial: b.serial as number, issuedAt, expiresAt, hold: hold as Hold[] },
  };
}

export function signHostWatch(
  body: WatchBodyJson,
  key: crypto.KeyObject,
): { payload: string; sig: string } {
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto
    .sign(null, Buffer.from(HOST_WATCH_DOMAIN + payload, "utf8"), key)
    .toString("base64url");
  return { payload, sig };
}

function atIssue(envelope: unknown, keys: readonly string[]): WatchBody | undefined {
  let issued: Date | undefined;
  try {
    const p = (envelope as { payload?: unknown } | null)?.payload;
    if (typeof p === "string") {
      const b = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { issued_at?: unknown };
      if (typeof b.issued_at === "string" && Number.isFinite(Date.parse(b.issued_at)))
        issued = new Date(b.issued_at);
    }
  } catch {
    return undefined;
  }
  if (!issued) return undefined;
  const r = verifyHostWatch(envelope, { publicKeys: keys, now: issued, minSerialExclusive: 0 });
  return r.ok ? r.body : undefined;
}

interface Place {
  highWater: number;
  latest?: unknown;
  holdFiles: unknown[];
}

function placeOf(v: unknown): Place | undefined {
  if (!isObj(v) || v.v !== 1) return undefined;
  if (!Number.isSafeInteger(v.highWater) || (v.highWater as number) < 0) return undefined;
  if (!Array.isArray(v.holdFiles)) return undefined;
  return {
    highWater: v.highWater as number,
    ...(v.latest !== undefined ? { latest: v.latest } : {}),
    holdFiles: [...(v.holdFiles as unknown[])],
  };
}

export interface WatchState {
  known: boolean;
  fresh: boolean;
  holds: Hold[];
}

export const HOST_WATCH_FILE = "host-watch.json";
export const HOST_WATCH_LOCK_FILE = "host-watch.lock";

export function hostWatchWitnessFile(dataDir: string, root: string): string {
  return path.join(
    root,
    "host-watch",
    `${crypto.createHash("sha256").update(path.resolve(dataDir)).digest("hex").slice(0, 16)}.json`,
  );
}

export class HostWatchStore {
  private readonly file: string;
  private readonly witnessFile: string | undefined;
  private readonly lockFile: string;
  private readonly keys: readonly string[];
  private readonly lockWaitMs: number;
  constructor(
    dataDir: string,
    o: {
      publicKeys?: readonly string[];
      witnessDir?: string | null;
      lockWaitMs?: number;
    } = {},
  ) {
    this.file = path.join(dataDir, HOST_WATCH_FILE);
    this.lockFile = path.join(dataDir, HOST_WATCH_LOCK_FILE);
    this.keys = o.publicKeys ?? pinnedWatchKeys();
    this.lockWaitMs = o.lockWaitMs ?? 10_000;
    const root = o.witnessDir === null ? undefined : (o.witnessDir ?? anchorRoot());
    this.witnessFile = root ? hostWatchWitnessFile(dataDir, root) : undefined;
  }

  private read(): {
    known: boolean;
    highWater: number;
    latest?: { envelope: unknown; body: WatchBody };
    holdFiles: Array<{ envelope: unknown; body: WatchBody }>;
  } {
    let known = true;
    let highWater = 0;
    let latest: { envelope: unknown; body: WatchBody } | undefined;
    const files = new Map<number, { envelope: unknown; body: WatchBody }>();
    const look = (file: string | undefined): "absent" | "damaged" | "ok" => {
      if (!file) return "absent";
      const text = readTextOrUnreadable(file);
      if (text === undefined) return "absent";
      let p: Place | undefined;
      try {
        p = placeOf(JSON.parse(text) as unknown);
      } catch {
        p = undefined;
      }
      if (!p) return "damaged";
      highWater = Math.max(highWater, p.highWater);
      for (const e of [...p.holdFiles, ...(p.latest !== undefined ? [p.latest] : [])]) {
        const body = atIssue(e, this.keys);
        if (!body) continue;
        if (body.hold.length) files.set(body.serial, { envelope: e, body });
        if (!latest || body.serial > latest.body.serial) latest = { envelope: e, body };
      }
      return "ok";
    };
    const main = look(this.file);
    const witness = look(this.witnessFile);
    if (main === "damaged" || witness === "damaged") known = false;
    if (main === "absent" && witness === "ok") known = false;
    return {
      known,
      highWater,
      ...(latest ? { latest } : {}),
      holdFiles: [...files.values()],
    };
  }

  highWater(): number {
    return this.read().highWater;
  }

  apply(envelope: unknown, now: Date): { ok: true } | { ok: false; reason: HostWatchFailure } {
    try {
      return withFileLock(
        this.lockFile,
        {
          now: () => Date.now(),
          waitMs: this.lockWaitMs,
          busy: "the app watch list is being written",
        },
        () => this.applyLocked(envelope, now),
      );
    } catch {
      return { ok: false, reason: "busy" };
    }
  }

  async applyAsync(
    envelope: unknown,
    now: Date,
  ): Promise<{ ok: true } | { ok: false; reason: HostWatchFailure }> {
    try {
      return await withFileLockAsync(
        this.lockFile,
        {
          now: () => Date.now(),
          waitMs: this.lockWaitMs,
          busy: "the app watch list is being written",
        },
        () => this.applyLocked(envelope, now),
      );
    } catch {
      return { ok: false, reason: "busy" };
    }
  }

  private applyLocked(
    envelope: unknown,
    now: Date,
  ): { ok: true } | { ok: false; reason: HostWatchFailure } {
    const st = this.read();
    const r = verifyHostWatch(envelope, {
      publicKeys: this.keys,
      now,
      minSerialExclusive: sinceFor(st),
    });
    if (!r.ok) return r;
    const all = [...st.holdFiles, ...(r.body.hold.length ? [{ envelope, body: r.body }] : [])];
    const newest = new Map<string, { envelope: unknown; body: WatchBody }>();
    for (const f of all)
      for (const h of f.body.hold) {
        const k = `${h.host}/${h.version}`;
        const was = newest.get(k);
        if (!was || f.body.serial > was.body.serial) newest.set(k, f);
      }
    const keep = new Map<number, unknown>();
    for (const f of newest.values()) keep.set(f.body.serial, f.envelope);
    const place = JSON.stringify({
      v: 1,
      highWater: r.body.serial,
      latest: envelope,
      holdFiles: [...keep.values()],
    });
    if (this.witnessFile)
      try {
        writeDurable(this.witnessFile, place);
      } catch {
      }
    writeDurable(this.file, place);
    return { ok: true };
  }

  state(now: Date, release: { lifts: readonly Lift[]; trust: WatchTrust | "unsure" }): WatchState {
    if (release.trust === "revoked") return { known: true, fresh: false, holds: [] };
    const st = this.read();
    const holds = new Map<string, { hold: Hold; since: number }>();
    for (const f of st.holdFiles)
      for (const h of f.body.hold) {
        const k = `${h.host}/${h.version}`;
        const was = holds.get(k);
        if (!was || f.body.issuedAt > was.since) holds.set(k, { hold: h, since: f.body.issuedAt });
      }
    const lifted = (h: Hold, since: number): boolean =>
      release.lifts.some((l) => l.host === h.host && l.version === h.version && l.at >= since);
    const fresh =
      release.trust === "trusted" &&
      st.known &&
      st.latest !== undefined &&
      verifyHostWatch(st.latest.envelope, {
        publicKeys: this.keys,
        now,
        minSerialExclusive: st.latest.body.serial - 1,
      }).ok;
    return {
      known: st.known,
      fresh,
      holds: [...holds.values()].filter((x) => !lifted(x.hold, x.since)).map((x) => x.hold),
    };
  }
}

export function revocationsWith(
  rules: Pick<HostRulesStore, "status" | "removedOf" | "lifts" | "watchTrust">,
  watch: Pick<HostWatchStore, "state"> | undefined,
  now: Date,
): { known: boolean; versions: readonly string[] } {
  const st = rules.status(now);
  const k = st.kind;
  const withinGrace =
    st.kind === "expired" && now.getTime() <= st.expiredAt + WATCH_MAX_LIFETIME_MS;
  const ws = watch?.state(now, { lifts: rules.lifts(), trust: rules.watchTrust() }) ?? {
    known: true,
    fresh: false,
    holds: [],
  };
  const removed = rules.removedOf("claude-code");
  const held = ws.holds.filter((h) => h.host === "claude-code").map((h) => h.version);
  return {
    known: ws.known && (k === "shipped" || k === "in_force" || (withinGrace && ws.fresh)),
    versions: [...new Set([...removed, ...held])],
  };
}
