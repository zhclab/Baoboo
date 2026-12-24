// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { localDay } from "../core/local-time.js";
import crypto from "node:crypto";
import path from "node:path";
import { pinnedReleaseKeys } from "../core/release-sig.js";
import { recordedRole } from "./conformance.js";
import {
  readTextOrUnreadable,
  withFileLock,
  withFileLockAsync,
  writeDurable,
} from "./grants-files.js";
import { anchorRoot } from "./roster-anchor.js";
import { HostMeasuredStore } from "./host-measured.js";
import { HostWatchStore, WATCH_MAX_LIFETIME_MS } from "./host-watch.js";
import { bakedBuiltAt, isReleaseBuild, shippedStillKnown } from "../core/buildflags.js";

import {
  FORMAT_RULES,
  HOST_IDS,
  VERSION_FORMAT,
  sinceFor,
  type FormatRule,
  type HostId,
} from "./host-rules-base.js";
export { FORMAT_RULES, HOST_IDS, VERSION_FORMAT, sinceFor, type FormatRule, type HostId };
export type HostLevel = "codrive" | "ask" | "sandbox";
export const HOST_LEVELS: readonly HostLevel[] = ["codrive", "ask", "sandbox"];
export type RulesPlatform = "darwin" | "linux";
export const RULES_PLATFORMS: readonly RulesPlatform[] = ["darwin", "linux"];

export interface HostRules {
  serial: number;
  hosts: {
    "claude-code": Record<FormatRule, readonly string[]>;
    codex?: Record<FormatRule, readonly string[]>;
  };
  levels?: Partial<Record<HostId, Partial<Record<HostLevel, readonly string[]>>>>;
  kinds?: Readonly<Record<string, readonly AddedKind[]>>;
}

export type KindRole = "trailing" | "context";
export const KIND_ROLES: readonly KindRole[] = ["trailing", "context"];
export interface AddedKind {
  name: string;
  role: KindRole;
}
export interface KindsAddRow extends AddedKind {
  versions: string[];
}

export interface HostRulesEntry {
  platform: RulesPlatform;
  host: HostId;
  version: string;
  rules: FormatRule[];
  levels: HostLevel[];
}

export const BUILTIN_ENTRIES: readonly HostRulesEntry[] = [
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.325",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.330",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.336",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.337",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.339",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.340",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.341",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.345",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.346",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.347",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.352",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.353",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.354",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.355",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.356",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.357",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "darwin",
    host: "claude-code",
    version: "2.1.358",
    rules: [...FORMAT_RULES],
    levels: ["ask"],
  },
  {
    platform: "linux",
    host: "claude-code",
    version: "2.1.325",
    rules: [...FORMAT_RULES],
    levels: [],
  },
];

const emptyTable = (): Record<FormatRule, string[]> => ({
  registry: [],
  transcript: [],
  stream: [],
});

export function tableOf(
  entries: readonly HostRulesEntry[],
  platform: string,
  base: HostRules = { serial: 0, hosts: { "claude-code": emptyTable(), codex: emptyTable() } },
  serial: number = base.serial,
): HostRules {
  const hosts: Record<HostId, Record<FormatRule, string[]>> = {
    "claude-code": emptyTable(),
    codex: emptyTable(),
  };
  const levels: Record<HostId, Record<HostLevel, string[]>> = {
    "claude-code": { codrive: [], ask: [], sandbox: [] },
    codex: { codrive: [], ask: [], sandbox: [] },
  };
  const push = (l: string[], v: string): void => void (l.includes(v) || l.push(v));
  for (const h of HOST_IDS) {
    for (const r of FORMAT_RULES) for (const v of base.hosts[h]?.[r] ?? []) push(hosts[h][r], v);
    for (const l of HOST_LEVELS) for (const v of base.levels?.[h]?.[l] ?? []) push(levels[h][l], v);
  }
  for (const e of entries) {
    if (e.platform !== platform) continue;
    for (const r of e.rules) push(hosts[e.host][r], e.version);
    for (const l of e.levels) push(levels[e.host][l], e.version);
  }
  return { serial, hosts, levels };
}

export function builtinHostRules(platform: string = process.platform): HostRules {
  return tableOf(BUILTIN_ENTRIES, platform);
}

export const BUILTIN_HOST_RULES: HostRules = builtinHostRules();

export type VersionVerdict = "listed" | "unchecked";

export function versionVerdict(
  rules: HostRules,
  rule: FormatRule,
  version: unknown,
): VersionVerdict {
  if (typeof version !== "string" || !VERSION_FORMAT.test(version)) return "unchecked";
  if (rules.hosts["claude-code"][rule].includes(version)) return "listed";
  return "unchecked";
}

export function claudeVersionMeasured(rules: HostRules, version: unknown): boolean {
  return FORMAT_RULES.every((r) => versionVerdict(rules, r, version) === "listed");
}

export function levelVerdict(
  rules: HostRules,
  host: HostId,
  level: HostLevel,
  version: unknown,
): VersionVerdict {
  if (typeof version !== "string" || !VERSION_FORMAT.test(version)) return "unchecked";
  return rules.levels?.[host]?.[level]?.includes(version) ? "listed" : "unchecked";
}

export function hostVersionVerdict(
  rules: HostRules,
  host: HostId,
  rule: FormatRule,
  version: unknown,
): VersionVerdict {
  if (typeof version !== "string" || !VERSION_FORMAT.test(version)) return "unchecked";
  return rules.hosts[host]?.[rule]?.includes(version) ? "listed" : "unchecked";
}

export function trustedRulesKeys(): string[] {
  return pinnedReleaseKeys();
}

export const HOST_RULES_DOMAIN = "baoboo.host_rules.v1\n";
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const MAX_PAYLOAD = 20_000;
const SKEW_MS = 10 * 60_000;
const BODY_KEYS = ["format", "serial", "issued_at", "expires_at", "claude_code"].sort().join(",");
const BODY_KEYS_2 = ["format", "serial", "issued_at", "expires_at", "entries", "remove"]
  .sort()
  .join(",");
export const HOST_RULES_FORMAT_1 = "baoboo-host-rules/1";
export const HOST_RULES_FORMAT_2 = "baoboo-host-rules/2";
export const HOST_RULES_FORMAT_3 = "baoboo-host-rules/3";
const BODY_KEYS_3 = [
  "format",
  "serial",
  "issued_at",
  "expires_at",
  "entries",
  "remove",
  "kinds_add",
  "lift",
  "watch",
]
  .sort()
  .join(",");
export const KIND_NAME = /^[a-z][a-z0-9_-]{0,47}(\/[a-z][a-z0-9_-]{0,47})?$/;
const MAX_KINDS = 64;
const MAX_ENTRIES = 256;

export type HostRulesFailure =
  | "bad_envelope"
  | "bad_signature"
  | "bad_payload"
  | "schema"
  | "not_yet_valid"
  | "expired"
  | "rollback"
  | "busy";

export interface RulesBody {
  serial: number;
  issuedAt: number;
  expiresAt: number;
  entries: HostRulesEntry[];
  remove: Array<{ host: HostId; version: string }>;
  kindsAdd: KindsAddRow[];
  lift: Array<{ host: HostId; version: string }>;
  watch?: WatchTrust;
}

export type WatchTrust = "trusted" | "revoked";

const sameKeys = (o: object, keys: string): boolean => Object.keys(o).sort().join(",") === keys;
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function members<T extends string>(v: unknown, allowed: readonly T[], nonEmpty: boolean): v is T[] {
  return (
    Array.isArray(v) &&
    (!nonEmpty || v.length > 0) &&
    v.length <= allowed.length &&
    new Set(v).size === v.length &&
    v.every((x) => typeof x === "string" && (allowed as readonly string[]).includes(x))
  );
}
function entryOf(v: unknown): HostRulesEntry | undefined {
  if (!isObj(v) || !sameKeys(v, "host,levels,platform,rules,version")) return undefined;
  if (
    typeof v.platform !== "string" ||
    !(RULES_PLATFORMS as readonly string[]).includes(v.platform)
  )
    return undefined;
  if (typeof v.host !== "string" || !(HOST_IDS as readonly string[]).includes(v.host))
    return undefined;
  if (typeof v.version !== "string" || !VERSION_FORMAT.test(v.version)) return undefined;
  if (!members(v.rules, FORMAT_RULES, true) || !members(v.levels, HOST_LEVELS, false))
    return undefined;
  return {
    platform: v.platform as RulesPlatform,
    host: v.host as HostId,
    version: v.version,
    rules: [...v.rules],
    levels: [...v.levels],
  };
}
function removalOf(v: unknown): { host: HostId; version: string } | undefined {
  if (!isObj(v) || !sameKeys(v, "host,version")) return undefined;
  if (typeof v.host !== "string" || !(HOST_IDS as readonly string[]).includes(v.host))
    return undefined;
  if (typeof v.version !== "string" || !VERSION_FORMAT.test(v.version)) return undefined;
  return { host: v.host as HostId, version: v.version };
}

function kindsAddOf(v: unknown): KindsAddRow | "ignored" | undefined {
  if (!isObj(v) || !sameKeys(v, "name,role,versions")) return undefined;
  if (typeof v.name !== "string" || !KIND_NAME.test(v.name)) return undefined;
  if (typeof v.role !== "string" || !(KIND_ROLES as readonly string[]).includes(v.role))
    return undefined;
  const known = recordedRole(v.name);
  if (known !== undefined && known !== v.role) return undefined;
  if (
    !versions(v.versions) ||
    v.versions.length === 0 ||
    new Set(v.versions).size !== v.versions.length
  )
    return undefined;
  if (known !== undefined) return "ignored";
  return { name: v.name, role: v.role as KindRole, versions: [...v.versions] };
}

type BodyLists = Pick<RulesBody, "entries" | "remove" | "kindsAdd" | "lift" | "watch">;

function bodyLists(b: Record<string, unknown>): BodyLists | undefined {
  if (b.format === HOST_RULES_FORMAT_1) {
    const cc = b.claude_code as Record<string, unknown> | undefined;
    if (
      !sameKeys(b, BODY_KEYS) ||
      !isObj(cc) ||
      !sameKeys(cc, "add,remove") ||
      !versions(cc.add) ||
      !versions(cc.remove)
    )
      return undefined;
    if (cc.add.length > 0) return undefined;
    return {
      entries: cc.add.flatMap((version) =>
        RULES_PLATFORMS.map((platform) => ({
          platform,
          host: "claude-code" as const,
          version,
          rules: [...FORMAT_RULES],
          levels: [],
        })),
      ),
      remove: cc.remove.map((version) => ({ host: "claude-code" as const, version })),
      kindsAdd: [],
      lift: [],
    };
  }
  if (b.format === HOST_RULES_FORMAT_3) {
    if (!sameKeys(b, BODY_KEYS_3)) return undefined;
    const v2 = format2Lists(b);
    if (!v2 || !Array.isArray(b.kinds_add) || !Array.isArray(b.lift)) return undefined;
    if (b.kinds_add.length > MAX_KINDS || b.lift.length > MAX_ENTRIES) return undefined;
    if (b.watch !== "trusted" && b.watch !== "revoked") return undefined;
    const kindsAdd = b.kinds_add.map(kindsAddOf);
    const lift = b.lift.map(removalOf);
    if (kindsAdd.some((k) => !k) || lift.some((l) => !l)) return undefined;
    const rowNames = b.kinds_add.map((r) => (r as { name: string }).name);
    if (new Set(rowNames).size !== rowNames.length) return undefined;
    const kept = (kindsAdd as Array<KindsAddRow | "ignored">).filter(
      (k): k is KindsAddRow => k !== "ignored",
    );
    const lifts = (lift as Array<{ host: HostId; version: string }>).map(
      (l) => `${l.host}/${l.version}`,
    );
    if (new Set(lifts).size !== lifts.length) return undefined;
    return {
      ...v2,
      kindsAdd: kept,
      lift: lift as Array<{ host: HostId; version: string }>,
      watch: b.watch,
    };
  }
  if (b.format === HOST_RULES_FORMAT_2) {
    if (!sameKeys(b, BODY_KEYS_2)) return undefined;
    const v2 = format2Lists(b);
    return v2 ? { ...v2, kindsAdd: [], lift: [] } : undefined;
  }
  return undefined;
}

function format2Lists(
  b: Record<string, unknown>,
): Pick<RulesBody, "entries" | "remove"> | undefined {
  if (!Array.isArray(b.entries) || !Array.isArray(b.remove)) return undefined;
  if (b.entries.length > MAX_ENTRIES || b.remove.length > MAX_ENTRIES) return undefined;
  const entries = b.entries.map(entryOf);
  const remove = b.remove.map(removalOf);
  if (entries.some((e) => !e) || remove.some((r) => !r)) return undefined;
  const keys = (entries as HostRulesEntry[]).map((e) => `${e.platform}/${e.host}/${e.version}`);
  if (new Set(keys).size !== keys.length) return undefined;
  return {
    entries: entries as HostRulesEntry[],
    remove: remove as Array<{ host: HostId; version: string }>,
  };
}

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

const versions = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= 64 &&
  v.every((x) => typeof x === "string" && VERSION_FORMAT.test(x));

export function verifyHostRules(
  input: unknown,
  o: { publicKeys: readonly string[]; now: Date; minSerialExclusive: number },
): { ok: true; body: RulesBody } | { ok: false; reason: HostRulesFailure } {
  const env = input as { payload?: unknown; sig?: unknown } | null;
  if (
    !env ||
    typeof env !== "object" ||
    typeof env.payload !== "string" ||
    typeof env.sig !== "string"
  )
    return { ok: false, reason: "bad_envelope" };
  if (env.payload.length > MAX_PAYLOAD || env.sig.length > 200)
    return { ok: false, reason: "bad_envelope" };
  const signed = Buffer.from(HOST_RULES_DOMAIN + env.payload, "utf8");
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
    if (!v || typeof v !== "object" || Array.isArray(v))
      return { ok: false, reason: "bad_payload" };
    b = v as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "bad_payload" };
  }
  const lists = bodyLists(b);
  if (
    !lists ||
    !Number.isInteger(b.serial) ||
    (b.serial as number) <= 0 ||
    typeof b.issued_at !== "string" ||
    typeof b.expires_at !== "string"
  )
    return { ok: false, reason: "schema" };
  const issuedAt = Date.parse(b.issued_at);
  const expiresAt = Date.parse(b.expires_at);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || expiresAt <= issuedAt)
    return { ok: false, reason: "schema" };
  const now = o.now.getTime();
  if (now < issuedAt - SKEW_MS) return { ok: false, reason: "not_yet_valid" };
  if (now > expiresAt) return { ok: false, reason: "expired" };
  if ((b.serial as number) <= o.minSerialExclusive) return { ok: false, reason: "rollback" };
  return {
    ok: true,
    body: { serial: b.serial as number, issuedAt, expiresAt, ...lists },
  };
}

export function applyRulesBody(
  base: HostRules,
  body: RulesBody,
  platform: string = process.platform,
): HostRules {
  const t = tableOf(
    body.entries,
    platform,
    withoutRemoved(base, removalsOf(body.remove)),
    body.serial,
  );
  const kinds: Record<string, AddedKind[]> = {};
  for (const k of body.kindsAdd)
    for (const v of k.versions)
      if (versionVerdict(t, "transcript", v) === "listed")
        (kinds[v] ??= []).push({ name: k.name, role: k.role });
  return Object.keys(kinds).length ? { ...t, kinds } : t;
}

export function addedKindRole(
  rules: HostRules,
  version: unknown,
  kind: string,
): KindRole | undefined {
  if (typeof version !== "string" || versionVerdict(rules, "transcript", version) !== "listed")
    return undefined;
  return rules.kinds?.[version]?.find((k) => k.name === kind)?.role;
}

export interface Removals {
  "claude-code": readonly string[];
  codex: readonly string[];
}
const removalsOf = (l: ReadonlyArray<{ host: HostId; version: string }>): Removals => ({
  "claude-code": l.filter((r) => r.host === "claude-code").map((r) => r.version),
  codex: l.filter((r) => r.host === "codex").map((r) => r.version),
});

function withoutRemoved(base: HostRules, removed: Removals): HostRules {
  const t = tableOf([], "", base);
  const cut = (h: HostId, l: readonly string[] | undefined): string[] =>
    (l ?? []).filter((v) => !removed[h].includes(v));
  const hosts = {} as Record<HostId, Record<FormatRule, string[]>>;
  const levels = {} as Record<HostId, Record<HostLevel, string[]>>;
  for (const h of HOST_IDS) {
    hosts[h] = {
      registry: cut(h, t.hosts[h]?.registry),
      transcript: cut(h, t.hosts[h]?.transcript),
      stream: cut(h, t.hosts[h]?.stream),
    };
    levels[h] = {
      codrive: cut(h, t.levels?.[h]?.codrive),
      ask: cut(h, t.levels?.[h]?.ask),
      sandbox: cut(h, t.levels?.[h]?.sandbox),
    };
  }
  return { serial: base.serial, hosts, levels };
}

export function verifiedAtIssue(envelope: unknown, keys: readonly string[]): RulesBody | undefined {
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
  const r = verifyHostRules(envelope, { publicKeys: keys, now: issued, minSerialExclusive: 0 });
  return r.ok ? r.body : undefined;
}

interface Mark {
  highWater: number;
  removed: Removals;
  liftFiles: unknown[];
}

const versionList = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && VERSION_FORMAT.test(x))
    ? [...(v as string[])]
    : undefined;

function markOf(v: unknown): Mark | undefined {
  if (!isObj(v)) return undefined;
  if (!Number.isSafeInteger(v.highWater) || (v.highWater as number) < 0) return undefined;
  const cc = versionList(v.removed);
  const cx = v.removedCodex === undefined ? [] : versionList(v.removedCodex);
  if (!cc || !cx) return undefined;
  if (v.liftFiles !== undefined && !Array.isArray(v.liftFiles)) return undefined;
  return {
    highWater: v.highWater as number,
    removed: { "claude-code": cc, codex: cx },
    liftFiles: Array.isArray(v.liftFiles) ? [...(v.liftFiles as unknown[])] : [],
  };
}

export interface Lift {
  host: HostId;
  version: string;
  at: number;
}

function readPlace(
  file: string,
): { kind: "absent" } | { kind: "damaged" } | { kind: "ok"; json: unknown } {
  const text = readTextOrUnreadable(file);
  if (text === undefined) return { kind: "absent" };
  try {
    return { kind: "ok", json: JSON.parse(text) as unknown };
  } catch {
    return { kind: "damaged" };
  }
}

export type HostRulesStatus =
  | { kind: "shipped" }
  | { kind: "in_force"; serial: number; expiresAt: number }
  | { kind: "expired"; serial: number; expiredAt: number }
  | { kind: "unknown" };

export function hostRulesStatusSentence(s: HostRulesStatus): string | undefined {
  if (s.kind === "expired")
    return `the list of checked app versions expired on ${localDay(new Date(s.expiredAt).toISOString())}, so only the versions built into this program count. A new list arrives automatically while this computer is online.`;
  if (s.kind === "unknown")
    return "the saved list of checked app versions can't be trusted (it was emptied, damaged or deleted), so only the versions built into this program count for now. A new list arrives automatically while this computer is online; nothing to do.";
  return undefined;
}

export class HostRulesStore {
  private readonly file: string;
  private readonly stateFile: string;
  private readonly witnessFile: string | undefined;
  private readonly lockFile: string;
  private readonly keys: readonly string[];
  private readonly platform: string;
  private readonly lockWaitMs: number;
  private readonly measured: HostMeasuredStore;
  private readonly watch: HostWatchStore;
  private readonly build: { builtAt: number | undefined; release: boolean };
  constructor(
    dataDir: string,
    o: {
      publicKeys?: readonly string[];
      platform?: string;
      witnessDir?: string | null;
      lockWaitMs?: number;
      measureKeys?: readonly string[];
      watchKeys?: readonly string[];
      build?: { builtAt: number | undefined; release: boolean };
    } = {},
  ) {
    const sub = {
      ...(o.witnessDir !== undefined ? { witnessDir: o.witnessDir } : {}),
      ...(o.lockWaitMs !== undefined ? { lockWaitMs: o.lockWaitMs } : {}),
    };
    this.measured = new HostMeasuredStore(dataDir, {
      ...sub,
      ...(o.measureKeys ? { publicKeys: o.measureKeys } : {}),
    });
    this.watch = new HostWatchStore(dataDir, {
      ...sub,
      ...(o.watchKeys ? { publicKeys: o.watchKeys } : {}),
    });
    this.build = o.build ?? { builtAt: bakedBuiltAt(), release: isReleaseBuild() };
    this.lockWaitMs = o.lockWaitMs ?? 10_000;
    this.file = path.join(dataDir, HOST_RULES_FILE);
    this.stateFile = path.join(dataDir, HOST_RULES_STATE_FILE);
    this.lockFile = path.join(dataDir, HOST_RULES_LOCK_FILE);
    this.keys = o.publicKeys ?? trustedRulesKeys();
    this.platform = o.platform ?? process.platform;
    const root = o.witnessDir === null ? undefined : (o.witnessDir ?? anchorRoot());
    this.witnessFile = root ? hostRulesWitnessFile(dataDir, root) : undefined;
  }

  private read(): {
    known: boolean;
    highWater: number;
    removed: Removals;
    liftFiles: Array<{ envelope: unknown; body: RulesBody }>;
    record?: { serial: number; envelope: unknown };
  } {
    let known = true;
    let highWater = 0;
    const cc = new Set<string>();
    const cx = new Set<string>();
    const liftFiles = new Map<number, { envelope: unknown; body: RulesBody }>();
    const takeLift = (envelope: unknown): void => {
      const body = verifiedAtIssue(envelope, this.keys);
      if (body && body.lift.length > 0) liftFiles.set(body.serial, { envelope, body });
    };
    const take = (m: Mark): void => {
      highWater = Math.max(highWater, m.highWater);
      for (const v of m.removed["claude-code"]) cc.add(v);
      for (const v of m.removed.codex) cx.add(v);
      for (const e of m.liftFiles) takeLift(e);
    };
    const placeMark = (file: string | undefined): "absent" | "damaged" | "ok" => {
      if (!file) return "absent";
      const p = readPlace(file);
      if (p.kind !== "ok") return p.kind;
      const m = markOf(p.json);
      if (!m) return "damaged";
      take(m);
      return "ok";
    };
    const state = placeMark(this.stateFile);
    const witness = placeMark(this.witnessFile);
    if (state === "damaged" || witness === "damaged") known = false;
    let record: { serial: number; envelope: unknown } | undefined;
    const rp = readPlace(this.file);
    if (rp.kind === "ok" && isObj(rp.json) && Number.isSafeInteger(rp.json.serial)) {
      record = { serial: rp.json.serial as number, envelope: rp.json.envelope };
      highWater = Math.max(highWater, record.serial);
      const copy = markOf(rp.json);
      if (copy) take(copy);
      const body = verifiedAtIssue(record.envelope, this.keys);
      if (body) for (const r of body.remove) (r.host === "codex" ? cx : cc).add(r.version);
    }
    if (state === "absent" && (witness === "ok" || rp.kind !== "absent")) known = false;
    return {
      known,
      highWater,
      removed: { "claude-code": [...cc], codex: [...cx] },
      liftFiles: [...liftFiles.values()].sort((a, b) => b.body.serial - a.body.serial),
      ...(record ? { record } : {}),
    };
  }

  lifts(): Lift[] {
    return this.read().liftFiles.flatMap((f) =>
      f.body.lift.map((l) => ({ ...l, at: f.body.issuedAt })),
    );
  }

  watchTrust(): WatchTrust | "unsure" {
    const st = this.read();
    if (!st.known) return "unsure";
    if (!st.record) return "trusted";
    const body = verifiedAtIssue(st.record.envelope, this.keys);
    if (!body || body.serial !== st.highWater) return "unsure";
    return body.watch ?? "trusted";
  }

  highWater(): number {
    return this.read().highWater;
  }
  removed(): string[] {
    return [...this.read().removed["claude-code"]];
  }
  removedOf(host: HostId): string[] {
    return [...this.read().removed[host]];
  }

  apply(envelope: unknown, now: Date): { ok: true } | { ok: false; reason: HostRulesFailure } {
    try {
      return withFileLock(
        this.lockFile,
        {
          now: () => Date.now(),
          waitMs: this.lockWaitMs,
          busy: "the checked-versions list is being written",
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
  ): Promise<{ ok: true } | { ok: false; reason: HostRulesFailure }> {
    try {
      return await withFileLockAsync(
        this.lockFile,
        {
          now: () => Date.now(),
          waitMs: this.lockWaitMs,
          busy: "the checked-versions list is being written",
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
  ): { ok: true } | { ok: false; reason: HostRulesFailure } {
    const st = this.read();
    const r = verifyHostRules(envelope, {
      publicKeys: this.keys,
      now,
      minSerialExclusive: sinceFor(st),
    });
    if (!r.ok) return r;
    const union = (h: HostId): string[] => [
      ...new Set([
        ...st.removed[h],
        ...r.body.remove.filter((x) => x.host === h).map((x) => x.version),
      ]),
    ];
    const lifting = [...st.liftFiles, ...(r.body.lift.length ? [{ envelope, body: r.body }] : [])];
    const newestLift = new Map<string, { envelope: unknown; body: RulesBody }>();
    for (const f of lifting)
      for (const l of f.body.lift) {
        const k = `${l.host}/${l.version}`;
        const was = newestLift.get(k);
        if (
          !was ||
          f.body.issuedAt > was.body.issuedAt ||
          (f.body.issuedAt === was.body.issuedAt && f.body.serial > was.body.serial)
        )
          newestLift.set(k, f);
      }
    const lifts = [...new Map([...newestLift.values()].map((f) => [f.body.serial, f])).values()]
      .sort((a, b) => b.body.serial - a.body.serial)
      .map((f) => ({ envelope: f.envelope, serial: f.body.serial }));
    const mark = {
      v: 2,
      highWater: r.body.serial,
      removed: union("claude-code"),
      removedCodex: union("codex"),
      ...(lifts.length ? { liftFiles: lifts.map((l) => l.envelope) } : {}),
    };
    writeDurable(this.stateFile, JSON.stringify(mark));
    if (this.witnessFile)
      try {
        writeDurable(this.witnessFile, JSON.stringify(mark));
      } catch {
      }
    writeDurable(this.file, JSON.stringify({ ...mark, serial: r.body.serial, envelope }));
    return { ok: true };
  }

  private inForce(
    st: ReturnType<HostRulesStore["read"]>,
    now: Date,
  ): { ok: true; body: RulesBody } | { ok: false; reason: HostRulesFailure } | undefined {
    if (!st.known || !st.record || st.record.serial !== st.highWater) return undefined;
    const r = verifyHostRules(st.record.envelope, {
      publicKeys: this.keys,
      now,
      minSerialExclusive: st.highWater - 1,
    });
    if (r.ok && r.body.serial !== st.highWater) return undefined;
    return r;
  }

  current(now: Date, base?: HostRules): HostRules {
    const st = this.read();
    const shipped = withoutRemoved(base ?? builtinHostRules(this.platform), st.removed);
    const f = this.inForce(st, now);
    const table = f?.ok ? applyRulesBody(shipped, f.body, this.platform) : shipped;
    return this.withMeasured(table, st, now);
  }

  private withMeasured(
    table: HostRules,
    st: ReturnType<HostRulesStore["read"]>,
    now: Date,
  ): HostRules {
    if (!this.measured.enabled || !st.known) return table;
    const ms = this.measured.state(now);
    if (!ms.known) return table;
    const mine = ms.entries.filter((e) => e.platform === this.platform);
    if (mine.length === 0) return table;
    const ws = this.watch.state(now, { lifts: this.lifts(), trust: this.watchTrust() });
    if (!ws.known) return table;
    const rs = this.statusOf(st, now);
    const revocationsKnown =
      (rs.kind === "shipped" && shippedStillKnown(now.getTime(), this.build)) ||
      rs.kind === "in_force" ||
      (rs.kind === "expired" && now.getTime() <= rs.expiredAt + WATCH_MAX_LIFETIME_MS && ws.fresh);
    if (!revocationsKnown) return table;
    const held = new Set(ws.holds.filter((h) => h.host === "claude-code").map((h) => h.version));
    const removed = new Set(st.removed["claude-code"]);
    const rows: HostRulesEntry[] = mine
      .filter((e) => !removed.has(e.version) && !held.has(e.version))
      .map((e) => ({
        platform: e.platform,
        host: "claude-code",
        version: e.version,
        rules: [...FORMAT_RULES],
        levels: ["ask"],
      }));
    if (rows.length === 0) return table;
    const t = tableOf(rows, this.platform, table);
    return table.kinds ? { ...t, kinds: table.kinds } : t;
  }

  status(now: Date): HostRulesStatus {
    return this.statusOf(this.read(), now);
  }

  private statusOf(st: ReturnType<HostRulesStore["read"]>, now: Date): HostRulesStatus {
    if (!st.known) return { kind: "unknown" };
    if (!st.record) return { kind: "shipped" };
    const f = this.inForce(st, now);
    if (f?.ok) return { kind: "in_force", serial: f.body.serial, expiresAt: f.body.expiresAt };
    if (f && f.reason === "expired") {
      const body = verifiedAtIssue(st.record.envelope, this.keys);
      if (body) return { kind: "expired", serial: body.serial, expiredAt: body.expiresAt };
    }
    return { kind: "unknown" };
  }
}

export function hostRulesWitnessFile(dataDir: string, root: string): string {
  return path.join(root, "host-rules", `${witnessName(dataDir)}.json`);
}

function witnessName(dataDir: string): string {
  return crypto.createHash("sha256").update(path.resolve(dataDir)).digest("hex").slice(0, 16);
}

export const HOST_RULES_FILE = "host-rules.json";
export const HOST_RULES_STATE_FILE = "host-rules-state.json";
export const HOST_RULES_LOCK_FILE = "host-rules.lock";
