// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { withoutAutoMemory } from "../core/friend-memory.js";
import { judgedAs } from "../core/peer-admission.js";
import { lockFolderAcrossProcesses } from "../core/folder-lock.js";
import { confinedChildEnv } from "../core/host-spawn.js";
import { isOwnUseOnly } from "../core/linux-limit.js";
import { PROTECTED_LOCATION_TEMPLATES, tempDir } from "../core/host-paths.js";
import { pinRoots, type PinnedRoot, type RootSpec } from "../core/path-identity.js";
import { knownHostStateFolders } from "./host-locations.js";
import { programRuntimeFiles } from "./runtime-files.js";
import { expandHome } from "../core/paths.js";
import { sameIdent } from "../core/path-identity.js";
import {
  chooseSandbox,
  type ExecPolicy,
  type SandboxAvailability,
  type SandboxKind,
} from "../headless/sandbox.js";
import type { AdapterSpec, ArgItem } from "./spec.js";
import { CODRIVE_IN_RELEASE } from "@baoboo/protocol";

export type AdapterSandbox = SandboxKind | "own";

export interface PolicyDecision {
  effectiveExecPolicy: ExecPolicy;
  sandbox: AdapterSandbox;
  policyArgs: ArgItem[];
  sandboxArgs: ArgItem[];
  policyEnv: Record<string, string>;
  confirmVia?: "approve_tool" | "acp_permission";
  degraded?: string;
  refuse?: string;
}

const note = (...parts: Array<string | undefined>): string | undefined => {
  const p = parts.filter(Boolean);
  return p.length ? p.join("; ") : undefined;
};

export function decideAdapterPolicy(i: {
  spec: AdapterSpec;
  confine: boolean;
  requested: ExecPolicy;
  avail: SandboxAvailability;
  strictConfinement?: boolean;
  othersRun?: boolean;
}): PolicyDecision {
  const { spec } = i;
  let noOuterSandbox = false;
  let effective = i.requested;
  let degraded: string | undefined;
  let sandbox: AdapterSandbox = "none";
  let sandboxArgs: ArgItem[] = [];

  if (i.confine) {
    if (spec.sandbox.strategy === "outer" || (i.othersRun && spec.sandbox.strategy === "own")) {
      const d = chooseSandbox({
        cli: "codex",
        confine: true,
        execPolicy: effective,
        avail: i.avail,
      });
      sandbox = d.kind;
      noOuterSandbox = d.kind === "none";
      if (d.kind === "none" && effective !== "readonly") {
        effective = "confirm";
        degraded = d.degraded;
      }
    } else if (spec.sandbox.strategy === "own") {
      sandbox = "own";
      sandboxArgs = spec.sandbox.own_args;
    } else if (effective === "readonly") {
      return {
        effectiveExecPolicy: "readonly",
        sandbox: "none",
        policyArgs: [],
        policyEnv: {},
        sandboxArgs: [],
        refuse: `readonly_unavailable: you asked for a read-only run, and ${spec.name} has no way to keep it from changing files, so it is not started`,
      };
    } else {
      effective = "confirm";
      degraded =
        "this app can't be locked to read-only, so this run fell back to confirm mode: some steps need approval first, and a step without approval is not done";
    }
  }
  const contained =
    sandbox === "seatbelt" || sandbox === "bwrap" || sandbox === "own" || !i.confine;

  const canConfirm = !!spec.policies.confirm;
  const canReadonly = (): boolean => {
    const r = spec.policies.readonly;
    if (!r) return false;
    return r.args.length > 0 || sandbox === "seatbelt" || sandbox === "bwrap";
  };
  const refuse = (why: string): PolicyDecision => ({
    effectiveExecPolicy: effective,
    sandbox,
    policyArgs: [],
    policyEnv: {},
    sandboxArgs,
    degraded: note(degraded),
    refuse: why,
  });

  if (i.strictConfinement && noOuterSandbox && (!canConfirm || effective !== "confirm"))
    return refuse(
      effective === "readonly"
        ? `sandbox_unavailable: ${spec.name} cannot be confined on this computer. A read-only run without that could still read every file of its owner, so it is not started`
        : `sandbox_unavailable: ${spec.name} cannot be confined on this computer${canConfirm ? "" : " and cannot ask the owner for permission"}, so it is not started`,
    );
  if (effective === "confirm" && !canConfirm) {
    if (canReadonly()) {
      degraded = note(
        degraded,
        `${spec.name} cannot ask the owner (no approval hook, no ACP): ran read-only instead of confirm`,
      );
      effective = "readonly";
    } else {
      return refuse(
        `confirm_unsupported: ${spec.name} cannot ask the owner for permission and cannot run read-only here, so it is not started`,
      );
    }
  }
  if (effective === "allow" && !spec.policies.allow) {
    if (canReadonly()) {
      degraded = note(degraded, `${spec.name} has no allow mode here: ran read-only`);
      effective = "readonly";
    } else return refuse(`policy_unsupported: ${spec.name} cannot honour exec_policy allow`);
  }
  if (effective === "readonly" && !canReadonly()) {
    return refuse(
      `readonly_unsupported: ${spec.name} cannot enforce a read-only run (no read-only mode and no outer sandbox)`,
    );
  }
  if (!contained && effective === "allow") {
    return refuse("sandbox_unavailable: a confined run cannot be contained");
  }

  const chosen =
    effective === "allow"
      ? spec.policies.allow
      : effective === "readonly"
        ? spec.policies.readonly
        : spec.policies.confirm;
  const policyArgs = chosen?.args ?? [];
  return {
    effectiveExecPolicy: effective,
    sandbox,
    policyArgs,
    policyEnv: chosen?.env ?? {},
    sandboxArgs,
    ...(effective === "confirm" && spec.policies.confirm
      ? { confirmVia: spec.policies.confirm.via }
      : {}),
    ...(degraded ? { degraded } : {}),
  };
}


const BASE_ENV = [
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TERM|TZ|LANG)$/,
  /^LC_/,
  /^(SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/,
  /^(https?_proxy|all_proxy|no_proxy)$/i,
];

export function adapterEnv(
  spec: AdapterSpec,
  base: NodeJS.ProcessEnv,
  confine: boolean,
  set: Record<string, string>,
): NodeJS.ProcessEnv {
  const drop = spec.env.drop.map((r) => new RegExp(r));
  const src = confine
    ? confinedChildEnv(base, [...BASE_ENV, ...spec.env.allow.map((r) => new RegExp(r))])
    : base;
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined) continue;
    if (drop.some((r) => r.test(k))) continue;
    env[k] = v;
  }
  const out = { ...env, ...set };
  if (confine && path.basename(spec.bin) === "claude") withoutAutoMemory(out);
  if (confine && path.basename(spec.bin) === "claude")
    out.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR = "1";
  return out;
}


export type RunOrigin = "local_owner" | "team" | "remote";

export const LEGACY_OWNER_RUNS_UNTIL_PL10 = true;

export const isOwnerSide = (relation: string | undefined): boolean =>
  relation === "owner" || relation === "owner_agent";

export function effectiveWakePolicy<
  P extends {
    sender_relation: string;
    exec_policy?: string;
    sandbox: { confine_to_workdir: boolean };
  },
>(policy: P, claim: { origin_human_relation?: unknown } | undefined): P {
  if (policy.sender_relation !== "owner_agent" || claim?.origin_human_relation === "owner")
    return policy;
  return {
    ...policy,
    sender_relation: "friend",
    ...(policy.exec_policy === "allow" ? { exec_policy: "confirm" } : {}),
    sandbox: { ...policy.sandbox, confine_to_workdir: true },
  };
}

export function pinnedOwnerPolicy<
  P extends {
    sender_relation: string;
    exec_policy: string;
    sandbox: { confine_to_workdir: boolean };
  },
>(policy: P, ownersOwn: boolean, o: { keepExec?: boolean } = {}): P {
  if (ownersOwn)
    return isOwnerSide(policy.sender_relation) ? policy : { ...policy, sender_relation: "owner" };
  return {
    ...policy,
    sender_relation: isOwnerSide(policy.sender_relation) ? "friend" : policy.sender_relation,
    ...(o.keepExec ? {} : { exec_policy: "readonly" }),
    sandbox: { ...policy.sandbox, confine_to_workdir: true },
  };
}

export function othersKeepExec(bound: boolean, codrive: boolean = CODRIVE_IN_RELEASE): boolean {
  return bound && codrive;
}

export type OwnerDecision = { kind: "owner_self_grant"; unconfined: boolean };

export interface ConfinementDecision {
  confine: boolean;
  why: "default_confined" | "legacy_owner_run" | "owner_self_grant";
  overruledServer: boolean;
  legacy: boolean;
  ownUseOnly: boolean;
}

export function runFileScope(i: {
  confine: boolean;
  relation: string | undefined;
  runRoots: readonly RootSpec[];
  fileRoots: readonly RootSpec[];
}): { allowedRoots: PinnedRoot[] | undefined; fileRoots: PinnedRoot[] } {
  const run = pinRoots(i.runRoots);
  return {
    allowedRoots: i.confine ? run : undefined,
    fileRoots: i.confine && !isOwnerSide(i.relation) ? run : pinRoots(i.fileRoots),
  };
}

export const hostLoadingMeasured = (v: AdapterSpec["verification"]): boolean =>
  v === "verified-real-run" || v === "verified-stand-in";

export function decideConfinement(i: {
  serverConfine: boolean;
  relation: string | undefined;
  ownerDecision?: OwnerDecision | undefined;
  legacyOwnerRuns?: boolean;
  platform?: NodeJS.Platform;
  hostMeasured?: boolean;
}): ConfinementDecision {
  const owner = isOwnerSide(i.relation);
  const ownUseOnly =
    !owner && (isOwnUseOnly(i.platform ?? process.platform) || i.hostMeasured === false);
  if (owner && (i.legacyOwnerRuns ?? LEGACY_OWNER_RUNS_UNTIL_PL10))
    return {
      confine: i.serverConfine,
      why: "legacy_owner_run",
      overruledServer: false,
      legacy: true,
      ownUseOnly,
    };
  if (owner && i.ownerDecision?.kind === "owner_self_grant" && i.ownerDecision.unconfined)
    return {
      confine: false,
      why: "owner_self_grant",
      overruledServer: false,
      legacy: false,
      ownUseOnly,
    };
  return {
    confine: true,
    why: "default_confined",
    overruledServer: !i.serverConfine,
    legacy: false,
    ownUseOnly,
  };
}

export function extraReadsFor(
  origin: RunOrigin,
  configured: readonly string[] | undefined,
  legacy = false,
): string[] {
  return origin === "local_owner" || legacy ? [...(configured ?? [])] : [];
}

export function allowedExtraReads(
  origin: RunOrigin,
  configured: readonly string[] | undefined,
  legacy: boolean,
  o: { expand: (p: string) => string; areaCheck: (p: string) => string | undefined },
): string[] {
  return extraReadsFor(origin, configured, legacy)
    .map(o.expand)
    .filter((p) => o.areaCheck(p) === undefined);
}

export function missingSignInReads(i: {
  needed: ReadonlyArray<{ path: string }>;
  outerSandbox: boolean;
  allowed: readonly string[];
  resolve: (p: string) => string;
  exists: (p: string) => boolean;
}): string[] {
  if (!i.outerSandbox) return [];
  const out: string[] = [];
  for (const n of i.needed) {
    const real = i.resolve(n.path);
    if (!i.exists(real)) continue;
    if (!i.allowed.includes(real)) out.push(n.path);
  }
  return out;
}

export const BROAD_READ_ROOTS = [
  "/Users",
  "/Volumes",
  "/private/var/folders",
  "/private/tmp",
] as const;

export const SYSTEM_DATA_DENY_ROOTS = [
  "/private/var/tmp",
  "/opt/homebrew/etc",
  "/opt/homebrew/var",
  "/usr/local/etc",
  "/usr/local/var",
] as const;

export const HOMEBREW_PREFIXES = ["/opt/homebrew", "/usr/local"] as const;
export const HOMEBREW_TOOL_DIRS = [
  "bin",
  "sbin",
  "Cellar",
  "opt",
  "lib",
  "include",
  "share",
  "Frameworks",
] as const;

export function ownedReadDenies(owned: readonly string[]): string[] {
  return [...new Set(owned.map((r) => r.replace(/\/+$/, "") || "/"))];
}

const isAncestorOrSelf = (a: string, b: string): boolean =>
  a === b || b.startsWith(a.endsWith("/") ? a : a + "/");

export function hasProperAncestorIn(set: ReadonlySet<string>, c: string): boolean {
  for (let i = c.lastIndexOf("/"); i > 0; i = c.lastIndexOf("/", i - 1))
    if (set.has(c.slice(0, i))) return true;
  if (!c.startsWith("/")) return false;
  return (c !== "/" && set.has("/")) || (c !== "" && set.has(""));
}

export const RULE_UNSAFE = /[[\]*?{}\\()]/;
export const RULE_UNSAFE_EDGE = /(^|\/)(?! )\s|\s($|\/)/u;
const hasControl = (p: string): boolean =>
  [...p].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
export const ruleSafePath = (p: string): boolean =>
  !RULE_UNSAFE.test(p) && !RULE_UNSAFE_EDGE.test(p) && !hasControl(p);

export function readBoundary(i: {
  home: string;
  runFolders: readonly string[];
  list: (dir: string) => string[];
  real?: (p: string) => string;
  extra?: readonly string[];
  owned: readonly string[];
  holdFixed?: boolean;
}): {
  deny: string[];
  dropped: string[];
  refuse?: string;
  unlisted: string[];
} {
  const runs = i.runFolders.map((f) => f.replace(/\/+$/, "") || "/");
  const roots = [
    ...new Set([i.home.replace(/\/+$/, ""), ...BROAD_READ_ROOTS, ...SYSTEM_DATA_DENY_ROOTS]),
  ];
  const isAnc = (p: string): boolean => runs.some((r) => isAncestorOrSelf(p, r));
  const deny: string[] = [];
  const heldIn =
    i.holdFixed === false
      ? undefined
      : runs.map((r) => othersRunFolderHold(r, i.owned, i.real)).find((x) => x !== undefined);
  const ownedDenies0 = ownedReadDenies(i.owned).map((e) => e.replace(/\/+$/, ""));
  const ownedDenies = [
    ...new Set([
      ...ownedDenies0,
      ...ownedDenies0.filter((e) => /^\/private\/(var|etc)(\/|$)/.test(e)).map((e) => e.slice(8)),
    ]),
  ];
  const ownedAnc = ownedDenies.filter((p) => isAnc(p) && !runs.includes(p));
  const ancestorRoots = [...roots.filter(isAnc), ...ownedAnc];
  const realOf = i.real ?? ((p: string) => p);
  const leadsBack = (p: string): boolean => isAnc(realOf(p));
  for (const r of roots) if (!isAnc(r) && !leadsBack(r)) deny.push(r);
  const top = ancestorRoots.filter(
    (r) => !ancestorRoots.some((o) => o !== r && isAncestorOrSelf(o, r)),
  );
  const levels = new Set<string>();
  for (const r of top)
    for (const run of runs) {
      if (!isAncestorOrSelf(r, run) || r === run) continue;
      let d = r;
      levels.add(d);
      for (const part of run.slice(r.length).split("/").filter(Boolean).slice(0, -1)) {
        d = `${d === "/" ? "" : d}/${part}`;
        levels.add(d);
      }
    }
  const unlisted: string[] = [];
  for (const lv of levels) {
    let names: string[];
    try {
      names = i.list(lv);
    } catch {
      unlisted.push(lv);
      continue;
    }
    const prefix = lv === "/" ? "/" : `${lv}/`;
    const next = runs
      .filter((r) => r.startsWith(prefix) && r !== lv)
      .map((r) => r.slice(prefix.length).split("/")[0]!);
    if (next.some((n) => !names.includes(n))) unlisted.push(lv);
    for (const n of names) {
      const p = `${lv === "/" ? "" : lv}/${n}`;
      if (!isAnc(p) && !leadsBack(p)) deny.push(p);
    }
  }
  const dropped: string[] = [];
  for (const e of [...(i.extra ?? []), ...ownedDenies]) {
    const p = e.replace(/\/+$/, "");
    if (ownedAnc.includes(p)) continue;
    if (isAnc(p) || leadsBack(p)) dropped.push(p);
    else deny.push(p);
  }
  const out = [...new Set(deny)];
  const bad = out.find(isAnc);
  return {
    deny: out,
    dropped,
    unlisted,
    ...(heldIn
      ? { refuse: heldIn }
      : bad
        ? { refuse: `a deny entry covers the run folder: ${bad}` }
        : {}),
  };
}

const DATA_VOLUME = "/System/Volumes/Data";

export function macSpellings(p: string): string[] {
  const alias = /^\/private\/(tmp|var|etc)(\/|$)/.test(p) ? [p, p.slice("/private".length)] : [p];
  return alias.flatMap((a) =>
    a === "/" || a === DATA_VOLUME || a.startsWith(`${DATA_VOLUME}/`) ? [a] : [a, DATA_VOLUME + a],
  );
}

export function closedPathIn(
  paths: readonly string[],
  closed: readonly string[],
  reopened: readonly string[],
  real: (p: string) => string = realOrNearest,
): string | undefined {
  if (closed.length === 0) return undefined;
  const open = [...new Set(reopened.flatMap(macSpellings))];
  const isClosed = (p: string): boolean =>
    closed.some((c) => isAncestorOrSelf(c, p)) && !open.some((o) => isAncestorOrSelf(o, p));
  const base = reopened[0] ?? "/";
  const idOf = (p: string): fs.BigIntStats | "missing" | "unknown" => {
    try {
      return fs.statSync(p, { bigint: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unknown";
    }
  };
  const idsOf = (ps: readonly string[]): fs.BigIntStats[] =>
    ps.map(idOf).filter((x): x is fs.BigIntStats => typeof x !== "string");
  const closedIds = idsOf(closed);
  const openIds = idsOf(reopened);
  const same = (a: fs.BigIntStats, b: fs.BigIntStats): boolean =>
    a.dev === b.dev && a.ino === b.ino;
  const closedById = (p: string): boolean => {
    for (let cur = p; ; cur = path.dirname(cur)) {
      if (open.some((o) => o === cur)) return false;
      const st = idOf(cur);
      if (st === "unknown") return true;
      if (st !== "missing") {
        if (openIds.some((o) => same(o, st))) return false;
        if (closedIds.some((c) => same(c, st))) return true;
      }
      if (path.dirname(cur) === cur) return false;
    }
  };
  for (const p0 of paths) {
    const written = path.resolve(base, p0);
    const realP = real(written);
    if (isClosed(written) || isClosed(realP) || closedById(written) || closedById(realP)) return p0;
  }
  return undefined;
}

export function nestedRunFolders(folders: readonly string[]): [string, string] | undefined {
  const idOf = (p: string): fs.BigIntStats | undefined => {
    try {
      return fs.statSync(p, { bigint: true });
    } catch {
      return undefined;
    }
  };
  const ids = folders.map(idOf);
  for (let i = 0; i < folders.length; i++) {
    const inner = folders[i]!;
    const own = ids[i];
    if (own === undefined) return [inner, inner];
    let cur = path.dirname(path.resolve(inner));
    for (;;) {
      const st = idOf(cur);
      if (st === undefined) return [cur, inner];
      for (let j = 0; j < folders.length; j++) {
        const o = ids[j];
        if (
          j !== i &&
          o &&
          o.dev === st.dev &&
          o.ino === st.ino &&
          !(o.dev === own.dev && o.ino === own.ino)
        )
          return [folders[j]!, inner];
      }
      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return undefined;
}

export function runFolderHoldsClosedPlace(
  runFolders: readonly string[],
  places: readonly string[],
): [string, string] | [string, string, "unchecked"] | undefined {
  const trim = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  const runs = runFolders.map(trim);
  const cache = new Map<string, fs.BigIntStats | "missing" | "unknown">();
  const idOf = (p: string): fs.BigIntStats | "missing" | "unknown" => {
    let v = cache.get(p);
    if (v === undefined) {
      try {
        v = fs.statSync(p, { bigint: true });
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        v = code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unknown";
      }
      cache.set(p, v);
    }
    return v;
  };
  const runIds = runs.map(idOf);
  const realRuns = runs.map((r) => realOrNearest(path.resolve(r)));
  let unchecked: [string, string, "unchecked"] | undefined;
  for (const p0 of new Set(places.map(trim))) {
    const p = path.resolve(p0);
    for (const start of new Set([p, realOrNearest(p)])) {
      const j0 = runs.findIndex(
        (r, j) => isAncestorOrSelf(r, start) || isAncestorOrSelf(realRuns[j]!, start),
      );
      if (j0 >= 0) return [runs[j0]!, p0];
      for (let cur = start; ; cur = path.dirname(cur)) {
        const st = idOf(cur);
        if (st === "unknown") unchecked ??= [cur, p0, "unchecked"];
        else if (st !== "missing")
          for (let j = 0; j < runs.length; j++) {
            const r = runIds[j];
            if (typeof r !== "string" && r!.dev === st.dev && r!.ino === st.ino)
              return [runs[j]!, p0];
          }
        if (path.dirname(cur) === cur) break;
      }
    }
  }
  return unchecked;
}

export const CLOSED_PLACE_IN_PROJECT =
  "The shared project folder is, or contains, a folder Baoboo keeps closed to other people's questions. Share a narrower project folder.";

export const CLOSED_PLACE_UNCHECKED =
  "Baoboo couldn't open a folder it has to check first, so it can't tell whether the shared project folder holds a folder it keeps closed to other people's questions. It played it safe and didn't answer. Make sure your account can open your home folder, Baoboo's folders and your apps' install folders on this computer (and the folders above them), then ask again.";

export function boundaryRefusalReason(
  refuse: string,
): "protected_folder" | "closed_place_unchecked" | "not_started" {
  if (refuse.startsWith(CLOSED_PLACE_UNCHECKED)) return "closed_place_unchecked";
  return refuse.startsWith(CLOSED_PLACE_IN_PROJECT) || refuse === FIXED_CLOSURE_HOLD
    ? "protected_folder"
    : "not_started";
}

function realOrNearest(p: string): string {
  let head = p;
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...rest.reverse());
    } catch {
      const up = path.dirname(head);
      if (up === head) return p;
      rest.push(path.basename(head));
      head = up;
    }
  }
}

export interface OwnedStat {
  uid: number;
  dir: boolean;
  link: boolean;
}
export interface OwnedIdentity {
  uid: number;
  stat: (p: string) => OwnedStat | undefined;
  list?: (dir: string) => string[];
}
export function defaultOwnedIdentity(): OwnedIdentity {
  return {
    uid: process.getuid?.() ?? -1,
    stat: (p) => {
      try {
        const s = fs.lstatSync(p);
        return { uid: s.uid, dir: s.isDirectory(), link: s.isSymbolicLink() };
      } catch {
        return undefined;
      }
    },
    list: (d) => fs.readdirSync(d),
  };
}
export const OWNED_GROUP_MIN = 64;
export function ownedGroups(
  entries: readonly string[],
  o: {
    identity: OwnedIdentity;
    real: (p: string) => string;
    usable: (p: string) => boolean;
    min?: number;
  },
): { parents: string[]; rest: string[]; reopen: Map<string, string[]> } {
  const by = new Map<string, string[]>();
  for (const e of entries) {
    const d = path.dirname(e);
    const g = by.get(d);
    if (g) g.push(e);
    else by.set(d, [e]);
  }
  const parents: string[] = [];
  const rest: string[] = [];
  const reopen = new Map<string, string[]>();
  for (const [P, es] of by) {
    const st = es.length >= (o.min ?? OWNED_GROUP_MIN) ? o.identity.stat(P) : undefined;
    const ok =
      !!st && st.dir && !st.link && P !== "/" && P !== "/private" && o.real(P) === P && o.usable(P);
    if (!ok) {
      rest.push(...es);
      continue;
    }
    parents.push(P);
    if (!o.identity.list) continue;
    let names: string[];
    try {
      names = o.identity.list(P);
    } catch {
      names = [];
    }
    const mine = new Set(es);
    const open: string[] = [];
    for (const n of names) {
      const k = path.join(P, n);
      if (mine.has(k)) continue;
      const s = o.identity.stat(k);
      if (s && !s.link && s.uid !== o.identity.uid) open.push(k);
    }
    reopen.set(P, open.length < es.length ? open : []);
  }
  return { parents, rest, reopen };
}

export function wholeRootBoundary(i: {
  home: string;
  runFolders: readonly string[];
  list: (dir: string) => string[];
  real?: (p: string) => string;
  extra?: readonly string[];
  owned: readonly string[];
  wholes?: readonly string[];
  ownedIdentity?: OwnedIdentity;
  holdFixed?: boolean;
  reopenTools?: boolean;
  ownersOwn?: boolean;
}): {
  deny: string[];
  closed: string[];
  reopen: string[];
  dropped: string[];
  refuse?: string;
  sources: { owned: string[]; ownedPlaces: string[]; extra: Record<string, string[]> };
} {
  const trim = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  const runs = i.runFolders.map(trim);
  const spell = macSpellings;
  const open = [...new Set(runs.flatMap(spell))];
  const holdsRun = (p: string): boolean => open.some((r) => isAncestorOrSelf(p, r));
  const insideRun = (p: string): boolean => open.some((r) => isAncestorOrSelf(r, p));
  const realOf = i.real ?? ((p: string) => p);
  const leadsBack = (p: string): boolean => runs.some((r) => isAncestorOrSelf(realOf(p), r));
  const roots = [...new Set([trim(i.home), ...BROAD_READ_ROOTS, ...SYSTEM_DATA_DENY_ROOTS])];
  const deny: string[] = [];
  const closed: string[] = [];
  const dropped: string[] = [];
  const closeWhole = (p: string): void => {
    for (const s of spell(p)) {
      if (holdsRun(s)) {
        if (!runs.includes(s) && !open.includes(s)) closed.push(s);
      } else if (!leadsBack(s)) deny.push(s);
    }
  };
  for (const r of roots) closeWhole(r);
  for (const w of i.wholes ?? []) closeWhole(trim(w));
  const wholeDenied = [...deny];
  const covered = (p: string): boolean =>
    !insideRun(p) && wholeDenied.some((d) => isAncestorOrSelf(d, p));
  const owned = [...new Set(i.owned.map(trim))];
  const ownedSet = new Set(owned);
  const topOwned = owned.filter((c) => !hasProperAncestorIn(ownedSet, c));
  const prefixes: string[] = [];
  const named: string[] = [];
  for (const p of topOwned) {
    if ((HOMEBREW_PREFIXES as readonly string[]).includes(p)) {
      if (insideRun(p) && !holdsRun(p)) continue;
      prefixes.push(p);
      for (const s of spell(p)) if (!runs.includes(s)) closed.push(s);
      continue;
    }
    if (holdsRun(p)) {
      if (!runs.includes(p)) for (const s of spell(p)) if (holdsRun(s)) closed.push(s);
      continue;
    }
    if (leadsBack(p)) {
      dropped.push(p);
      continue;
    }
    if (covered(p)) continue;
    named.push(p);
  }
  const ownedOut: string[] = [];
  const ownedDeny = (s: string): void => {
    deny.push(s);
    ownedOut.push(s);
  };
  const groups = ownedGroups(named, {
    identity: {
      ...(i.ownedIdentity ?? defaultOwnedIdentity()),
      list: i.ownedIdentity?.list ?? i.list,
    },
    real: realOf,
    usable: (P) => !holdsRun(P) && !insideRun(P) && !leadsBack(P) && !covered(P),
  });
  for (const p of groups.rest) for (const s of spell(p)) if (!holdsRun(s)) ownedDeny(s);
  for (const P of groups.parents) for (const s of spell(P)) ownedDeny(s);
  for (const s of closed) if (owned.some((o) => spell(o).includes(s))) ownedOut.push(s);
  const extraOut: Record<string, string[]> = {};
  for (const e of i.extra ?? []) {
    const p = trim(e);
    if (holdsRun(p) || leadsBack(p)) {
      dropped.push(p);
      continue;
    }
    if (covered(p)) continue;
    for (const s of spell(p))
      if (!holdsRun(s)) {
        deny.push(s);
        (extraOut[e] ??= []).push(s);
      }
  }
  const reopen: string[] = [];
  for (const pre of i.reopenTools === true ? prefixes : []) {
    const own = new Set(spell(pre));
    const others = [...deny, ...closed].filter((c) => !own.has(c));
    for (const d of HOMEBREW_TOOL_DIRS)
      for (const t of spell(`${pre}/${d}`))
        if (
          !holdsRun(t) &&
          !insideRun(t) &&
          !others.some((c) => isAncestorOrSelf(c, t) || isAncestorOrSelf(t, c))
        )
          reopen.push(t);
  }
  const allOwned = owned.flatMap(spell);
  for (const P of groups.parents) {
    const own = new Set(spell(P));
    const others = [...deny, ...closed].filter((c) => !own.has(c));
    for (const k of groups.reopen.get(P) ?? [])
      for (const t of spell(k))
        if (
          !allOwned.some((o) => isAncestorOrSelf(t, o) || isAncestorOrSelf(o, t)) &&
          !others.some((c) => isAncestorOrSelf(c, t) || isAncestorOrSelf(t, c))
        ) {
          reopen.push(t);
          ownedOut.push(t);
        }
  }
  const heldIn =
    i.holdFixed === false
      ? undefined
      : runs.map((r) => othersRunFolderHold(r, owned, i.real)).find((x) => x !== undefined);
  const inRoot = runs.some(
    (r) =>
      closedRootIn(r, owned, { holds: false, exempt: userTempRoot(), real: i.real }) !== undefined,
  );
  const bad = roots.find((p) => open.some((r) => isAncestorOrSelf(r, p)));
  const holds = i.ownersOwn
    ? undefined
    : runFolderHoldsClosedPlace(runs, [...roots, ...(i.wholes ?? []), ...owned]);
  return {
    deny: [...new Set(deny)],
    closed: [...new Set(closed)],
    reopen: [...new Set(reopen)],
    dropped,
    sources: {
      owned: [...new Set(ownedOut)],
      ownedPlaces: [
        ...new Set([
          ...prefixes,
          ...groups.parents,
          ...groups.rest,
          ...owned.filter((o) => holdsRun(o) && !runs.includes(o)),
        ]),
      ],
      extra: extraOut,
    },
    ...(heldIn && (!holds || holds[2] === "unchecked" || inRoot)
      ? { refuse: heldIn }
      : holds?.[2] === "unchecked"
        ?
          {
            refuse: `${CLOSED_PLACE_UNCHECKED} (couldn't read ${holds[0]}, on the way to ${holds[1]})`,
          }
        : holds
          ? { refuse: `${CLOSED_PLACE_IN_PROJECT} (${holds[0]} holds ${holds[1]})` }
          : bad
            ? { refuse: `a run folder holds a denied place: ${bad}` }
            : {}),
  };
}

export function unsafeRunFolder(i: {
  home: string;
  dataDir: string;
  runFolders: readonly string[];
  real: (p: string) => string;
  relocated?: readonly string[];
  areaCheck?: (folder: string) => string | undefined;
  extra?: readonly string[];
}): string | undefined {
  if (i.areaCheck)
    for (const r of i.runFolders) {
      const hit = i.areaCheck(r);
      if (hit) return hit;
    }
  const trim = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  const both = (p: string): string[] => [...new Set([trim(p), trim(i.real(p))])];
  const homes = both(i.home);
  const prot = [
    ...new Set([
      ...homes.flatMap((h) =>
        PROTECTED_LOCATION_TEMPLATES.flatMap((t) => both(`${h === "/" ? "" : h}/${t.slice(2)}`)),
      ),
      ...both(i.dataDir),
      ...(i.relocated ?? knownHostStateFolders(i.dataDir)).flatMap(both),
      ...(i.extra ?? []).flatMap(both),
    ]),
  ];
  const runs = i.runFolders.flatMap(both);
  for (const r of runs) {
    const hit = prot.find((p) => isAncestorOrSelf(r, p));
    if (hit) return hit;
  }
  return undefined;
}

const CONFINED_VALUE_FLAGS = new Set(["--model", "-m", "--fallback-model", "--effort"]);
const CONFINED_CONFIG_KEYS = new Set([
  "model",
  "model_provider",
  "model_reasoning_effort",
  "model_reasoning_summary",
  "model_verbosity",
]);
const configKeyAllowed = (kv: string): boolean => {
  const eq = kv.indexOf("=");
  return eq > 0 && CONFINED_CONFIG_KEYS.has(kv.slice(0, eq).trim());
};
export function checkCliArgs(
  args: readonly string[],
  o: { confined: boolean; extra: readonly string[] },
): string | undefined {
  if (!o.confined) return undefined;
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!;
    if (o.extra.includes(a) || o.extra.includes(a.split("=")[0]!)) return a;
    const eq = a.indexOf("=");
    const name = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
    if (CONFINED_VALUE_FLAGS.has(name)) {
      if (eq > 0 && a.startsWith("--")) {
        if (a.length === eq + 1) return a;
        continue;
      }
      const v = args[k + 1];
      if (v === undefined || v === "" || v.startsWith("-")) return a;
      k++;
      continue;
    }
    if (a === "-c" || a === "--config") {
      const v = args[k + 1];
      if (v === undefined || !configKeyAllowed(v)) return a;
      k++;
      continue;
    }
    if (a.startsWith("--config=") && configKeyAllowed(a.slice(9))) continue;
    return a;
  }
  return undefined;
}

export interface Asker {
  senderId: string;
  senderKind: "human" | "agent" | "schedule";
  originHumanId?: string | undefined;
}
const UNKNOWN_ORIGIN = "unknown-origin:";
export function sessionKey(a: Asker): string {
  if (a.senderKind === "schedule") return "schedule";
  if (a.senderKind === "human") return a.senderId;
  return a.originHumanId ? a.originHumanId : `${UNKNOWN_ORIGIN}${a.senderId}`;
}

export function askerOf(
  trigger: { sender: { id: string; type: string } } | undefined,
  claim: unknown,
): Asker {
  if (!trigger) return { senderId: "schedule", senderKind: "schedule" };
  const origin = (claim as { origin_human_id?: unknown } | undefined)?.origin_human_id;
  return {
    senderId: trigger.sender.id,
    senderKind: judgedAs(trigger.sender.type) ,
    ...(typeof origin === "string" && origin ? { originHumanId: origin } : {}),
  };
}

export function continuesSession(i: {
  stored: { handled: readonly number[]; senders: readonly string[] } | undefined;
  conversationType: "dm" | "group";
  asker: Asker;
  repliedTo: { seq: number; conversationId: string } | undefined;
  conversationId: string;
  legacyOwner: boolean;
}): boolean {
  const s = i.stored;
  if (!s) return false;
  const key = sessionKey(i.asker);
  if (key.startsWith(UNKNOWN_ORIGIN)) return false;
  if (i.legacyOwner && i.asker.senderKind !== "agent") return true;
  if (s.senders.length === 0 || s.senders.some((x) => x !== key)) return false;
  if (i.conversationType === "dm") return true;
  const r = i.repliedTo;
  return !!r && r.conversationId === i.conversationId && s.handled.includes(r.seq);
}

const HANDLED_KEY = (conv: string, sid: string): string => `ctx_handled:${conv}:${sid}`;
const SENDERS_KEY = (conv: string, sid: string): string => `ctx_senders:${conv}:${sid}`;
type Kv = { getKv(k: string): string | undefined | null; setKv(k: string, v: string): void };

const readList = <T>(kv: Pick<Kv, "getKv">, key: string, ok: (v: unknown) => v is T): T[] => {
  try {
    const j = JSON.parse(kv.getKv(key) ?? "[]") as unknown;
    return Array.isArray(j) ? j.filter(ok) : [];
  } catch {
    return [];
  }
};

export function handledBy(
  kv: Pick<Kv, "getKv">,
  conversationId: string,
  sessionId: string,
): number[] {
  return readList(
    kv,
    HANDLED_KEY(conversationId, sessionId),
    (n): n is number => typeof n === "number",
  );
}
export function sendersOf(
  kv: Pick<Kv, "getKv">,
  conversationId: string,
  sessionId: string,
): string[] {
  return readList(
    kv,
    SENDERS_KEY(conversationId, sessionId),
    (n): n is string => typeof n === "string",
  );
}

export function recordHandled(
  kv: Kv,
  conversationId: string,
  sessionId: string,
  seqs: readonly number[],
  senderId?: string,
): void {
  const all = [...new Set([...handledBy(kv, conversationId, sessionId), ...seqs])].sort(
    (a, b) => a - b,
  );
  try {
    kv.setKv(HANDLED_KEY(conversationId, sessionId), JSON.stringify(all.slice(-500)));
    if (senderId) {
      const who = [...new Set([...sendersOf(kv, conversationId, sessionId), senderId])];
      kv.setKv(SENDERS_KEY(conversationId, sessionId), JSON.stringify(who));
    }
  } catch {
  }
}

export async function shouldContinue(i: {
  kv: Pick<Kv, "getKv">;
  sessionId: string | undefined;
  conversationId: string;
  conversationType: "dm" | "group";
  asker: Asker;
  legacyOwner: boolean;
  replyTo: string | null | undefined;
  load: (id: string) => Promise<{ seq: number; conversation_id: string } | undefined>;
}): Promise<boolean> {
  if (!i.sessionId) return false;
  const m = i.replyTo ? await i.load(i.replyTo).catch(() => undefined) : undefined;
  return continuesSession({
    stored: {
      handled: handledBy(i.kv, i.conversationId, i.sessionId),
      senders: sendersOf(i.kv, i.conversationId, i.sessionId),
    },
    conversationType: i.conversationType,
    asker: i.asker,
    repliedTo: m ? { seq: m.seq, conversationId: m.conversation_id } : undefined,
    conversationId: i.conversationId,
    legacyOwner: i.legacyOwner,
  });
}

export interface FolderLockLimits {
  waitMs: number;
  holdMs: number;
  onHoldExpired?: () => void;
  owner?: boolean;
  cleared?: () => boolean;
  onPlace?: (place: number) => void;
}
export const folderHoldMs = (runBound: number): number => 2 * runBound + 30_000;

interface FolderWaiter {
  owner: boolean;
  grant: () => void;
  told: (place: number) => void;
}
interface FolderLine {
  held: boolean;
  waiters: FolderWaiter[];
}
function tellPlaces(line: FolderLine): void {
  [...line.waiters.filter((w) => w.owner), ...line.waiters.filter((w) => !w.owner)].forEach(
    (w, i) => w.told(i + 1),
  );
}
const FOLDERS = new Map<string, FolderLine>();
function handOn(dir: string): void {
  const line = FOLDERS.get(dir);
  if (!line) return;
  const i = Math.max(
    0,
    line.waiters.findIndex((w) => w.owner),
  );
  const next = line.waiters.splice(i, 1)[0];
  if (next) {
    next.grant();
    tellPlaces(line);
  } else {
    line.held = false;
    FOLDERS.delete(dir);
  }
}
export async function lockFolder(
  dir: string,
  onWait: (place?: number) => void,
  limits: FolderLockLimits,
): Promise<(() => void) | undefined> {
  let line = FOLDERS.get(dir);
  if (!line) FOLDERS.set(dir, (line = { held: false, waiters: [] }));
  let released = false;
  let holding = false;
  const free = (): void => {
    if (released) return;
    released = true;
    if (holding) handOn(dir);
  };
  const deadline = Date.now() + limits.waitMs;
  let told: number | undefined | null = null;
  const wait = (place?: number): void => {
    if (place === told || (place === undefined && told !== null)) return;
    const first = told === null;
    told = place;
    if (first) onWait(place);
    else limits.onPlace?.(place!);
  };
  if (line.held) {
    let timer: NodeJS.Timeout | undefined;
    let look: NodeJS.Timeout | undefined;
    let slot: FolderWaiter | undefined;
    const got = await Promise.race([
      new Promise<boolean>((r) => {
        slot = { owner: limits.owner === true, grant: () => r(true), told: wait };
        line!.waiters.push(slot);
        tellPlaces(line!);
      }),
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(false), limits.waitMs);
        if (limits.cleared) look = setInterval(() => limits.cleared!() && r(false), 100);
      }),
    ]);
    clearTimeout(timer);
    clearInterval(look);
    if (!got) {
      const i = line.waiters.indexOf(slot!);
      if (i >= 0) {
        line.waiters.splice(i, 1);
        tellPlaces(line);
      } else handOn(dir);
      return undefined;
    }
    holding = true;
  } else {
    line.held = true;
    holding = true;
  }
  let across: (() => void) | undefined;
  try {
    across = await lockFolderAcrossProcesses(dir, {
      deadline,
      onWait: () => wait(),
      cleared: limits.cleared,
    });
  } catch (e) {
    free();
    throw e;
  }
  if (!across) {
    free();
    return undefined;
  }
  const freeAll = (): void => {
    across();
    free();
  };
  const hold = setTimeout(() => {
    if (released) return;
    freeAll();
    try {
      limits.onHoldExpired?.();
    } catch {
    }
  }, limits.holdMs);
  hold.unref?.();
  return () => {
    clearTimeout(hold);
    freeAll();
  };
}

export const OTHERS_CLOSED_ROOTS = [
  "/opt",
  "/usr/local",
  "/Library",
  "/Applications",
  "/private/var",
  "/private/etc",
] as const;

export function fixedClosureHolding(folder: string): string | undefined {
  return closedRootIn(folder, SYSTEM_DATA_DENY_ROOTS, { holds: false });
}

function placeSpellings(p0: string): string[] {
  const p = p0.replace(/\/+$/, "") || "/";
  const out = new Set<string>([p]);
  const offData = p.startsWith(`${DATA_VOLUME}/`) ? p.slice(DATA_VOLUME.length) : p;
  for (const a of [p, offData]) {
    out.add(a);
    if (/^\/(tmp|var|etc)(\/|$)/.test(a)) out.add(`/private${a}`);
    if (/^\/private\/(tmp|var|etc)(\/|$)/.test(a)) out.add(a.slice("/private".length));
  }
  for (const a of [...out])
    if (a !== "/" && !a.startsWith(`${DATA_VOLUME}/`) && a !== DATA_VOLUME)
      out.add(DATA_VOLUME + a);
  return [...out];
}

export function withDataVolumeSpelling(
  p: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform !== "darwin" || !p.startsWith("/") || p === "/") return [p];
  if (p === DATA_VOLUME || p.startsWith(`${DATA_VOLUME}/`)) return [p];
  return [p, DATA_VOLUME + p];
}

type FolderId = fs.BigIntStats | "missing" | "unknown";
function folderIdOf(p: string): FolderId {
  try {
    return fs.statSync(p, { bigint: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unknown";
  }
}
const sameFolder = (a: fs.BigIntStats, b: fs.BigIntStats): boolean => sameIdent(a, b);

export function closedRootIn(
  folder: string,
  roots: readonly string[],
  o: { holds: boolean; exempt?: string | undefined; real?: ((p: string) => string) | undefined },
): string | undefined {
  const strip = (p: string): string => p.replace(/\/+$/, "") || "/";
  const real =
    o.real ??
    ((p: string): string => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    });
  const f = strip(path.resolve(folder));
  const r = strip(real(f));
  const mine = [...new Set([...placeSpellings(f), ...placeSpellings(r)])];
  const exempt = o.exempt ? placeSpellings(o.exempt) : [];
  for (const s of mine)
    for (const r0 of roots)
      for (const rs of placeSpellings(r0)) {
        if (o.holds && isAncestorOrSelf(s, rs)) return strip(r0);
        if (isAncestorOrSelf(rs, s) && !exempt.some((t) => isAncestorOrSelf(t, s)))
          return strip(r0);
      }
  const rootIds = roots
    .map((r0) => ({ root: strip(r0), id: folderIdOf(r0) }))
    .filter((x): x is { root: string; id: fs.BigIntStats | "unknown" } => x.id !== "missing");
  const unknownRoot = rootIds.find((x) => x.id === "unknown");
  if (unknownRoot) return unknownRoot.root;
  const known = rootIds as { root: string; id: fs.BigIntStats }[];
  const exemptId = o.exempt ? folderIdOf(o.exempt) : "missing";
  for (const start of new Set([f, r])) {
    for (let cur = start; ; cur = path.dirname(cur)) {
      const st = folderIdOf(cur);
      if (st === "unknown") return cur;
      if (st !== "missing") {
        if (typeof exemptId !== "string" && sameFolder(exemptId, st)) break;
        const hit = known.find((k) => sameFolder(k.id, st));
        if (hit) return hit.root;
      }
      if (path.dirname(cur) === cur) break;
    }
  }
  if (o.holds) {
    const own = folderIdOf(f);
    if (own === "unknown") return f;
    if (own !== "missing")
      for (const r0 of roots) {
        const levels = rootAncestry(r0);
        if (levels.unknown !== undefined) return levels.unknown;
        for (const cur of levels.paths) {
          const st = folderIdOf(cur);
          if (st === "unknown") return cur;
          if (st !== "missing" && sameFolder(own, st)) return strip(r0);
        }
      }
  }
  return undefined;
}

function ancestorsOf(p: string): string[] {
  const out: string[] = [];
  for (let cur = p; ; cur = path.dirname(cur)) {
    out.push(cur);
    if (path.dirname(cur) === cur) return out;
  }
}

function rootAncestry(root: string): { paths: string[]; unknown?: string } {
  const paths = new Set<string>();
  for (const rs of placeSpellings(root))
    for (const level of ancestorsOf(rs)) {
      paths.add(level);
      let resolved: string;
      try {
        resolved = fs.realpathSync(level);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        return { paths: [...paths], unknown: level };
      }
      for (const a of ancestorsOf(resolved)) paths.add(a);
    }
  return { paths: [...paths] };
}

function userTempRoot(): string | undefined {
  try {
    const m = /^\/private\/var\/folders\/[^/]+\/[^/]+\/T(?=\/|$)/.exec(fs.realpathSync(tempDir()));
    if (!m) return undefined;
    const st = fs.lstatSync(m[0]);
    const mine = typeof process.getuid !== "function" || st.uid === process.getuid();
    return st.isDirectory() && mine && (st.mode & 0o077) === 0 ? m[0] : undefined;
  } catch {
    return undefined;
  }
}

export function closedRootHolding(
  folder: string,
  roots: readonly string[],
  real?: (p: string) => string,
): string | undefined {
  return closedRootIn(folder, roots, { holds: true, exempt: userTempRoot(), real });
}

export const CLOSED_ROOT_HOLD =
  "This project is in a system folder, so friends can't ask about it. Move it to a normal folder such as your home folder.";

export function othersRunFolderHold(
  folder: string,
  roots: readonly string[],
  real?: (p: string) => string,
): string | undefined {
  if (fixedClosureHolding(folder) || (real && fixedClosureHolding(real(folder))))
    return FIXED_CLOSURE_HOLD;
  if (closedRootIn(folder, SYSTEM_DATA_DENY_ROOTS, { holds: true, real })) return CLOSED_ROOT_HOLD;
  return closedRootHolding(folder, roots, real) ? CLOSED_ROOT_HOLD : undefined;
}

export const FIXED_CLOSURE_HOLD = CLOSED_ROOT_HOLD;

export function othersClosedPlaces(o: { owned?: readonly string[] } = {}): {
  system: readonly string[];
  owned: readonly string[];
} {
  return {
    system: SYSTEM_DATA_DENY_ROOTS,
    owned: o.owned ?? OTHERS_CLOSED_ROOTS,
  };
}

export function othersSeatbelt(
  o: {
    keep?: readonly string[];
    runFolders?: readonly string[];
    owned?: readonly string[];
    program?: string;
    PATH?: string | undefined;
    runtimeFiles?: (program: string, env: { PATH?: string | undefined }) => string[];
    tlsFiles?: () => string[];
  } = {},
): {
  denyRoots: string[];
  redenyRoots: true;
  reopen: string[];
  reopenFiles: string[];
  fixedDeny: string[];
  fixedAllow: string[];
  closeAppLaunch: true;
  closeReadProxies: true;
} {
  const places = othersClosedPlaces(o.owned ? { owned: o.owned } : {});
  const strip = (p: string): string => p.replace(/\/+$/, "") || "/";
  for (const f of o.runFolders ?? []) {
    const held = othersRunFolderHold(f, places.owned);
    if (held) throw new Error(held);
  }
  if (!o.runFolders)
    for (const f of o.keep ?? []) if (fixedClosureHolding(f)) throw new Error(FIXED_CLOSURE_HOLD);
  const owned = [...new Set(places.owned.map(strip))];
  const denyRoots = owned.filter((c) => !owned.some((u) => u !== c && isAncestorOrSelf(u, c)));
  const fixedDeny = places.system.map(strip);
  const inClosed = (p: string): boolean => denyRoots.some((r) => isAncestorOrSelf(r, p));
  const inFixed = (p: string): boolean => fixedDeny.some((r) => isAncestorOrSelf(r, p));
  const kept = (o.keep ?? [])
    .map(strip)
    .filter((k) => inClosed(k) && !denyRoots.includes(k) && !BROAD_KEEP.has(k))
    .filter((k) => !denyRoots.some((r) => r !== k && isAncestorOrSelf(k, r)));
  const files = o.program
    ? (o.runtimeFiles ?? programRuntimeFiles)(o.program, { PATH: o.PATH })
    : [];
  const reopenFiles = [...new Set(files.map(strip))].filter((f) => inClosed(f) && !inFixed(f));
  return {
    denyRoots,
    redenyRoots: true,
    reopen: [...new Set(kept)],
    reopenFiles,
    fixedDeny,
    fixedAllow: (o.tlsFiles ?? tlsRuntimeFiles)(),
    closeAppLaunch: true,
    closeReadProxies: true,
  };
}

export function othersReadClosed(
  deny: readonly string[],
  serverDeny: readonly string[],
  home: string,
): string[] {
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  return [
    ...new Set([
      ...deny,
      ...serverDeny.map((p) => real(expandHome(p, home))),
      ...SYSTEM_DATA_DENY_ROOTS,
    ]),
  ];
}

const BROAD_KEEP = new Set<string>([
  "/",
  "/usr",
  "/opt",
  ...HOMEBREW_PREFIXES,
  ...HOMEBREW_PREFIXES.map((p) => `${p}/bin`),
  ...HOMEBREW_PREFIXES.map((p) => `${p}/lib`),
  ...HOMEBREW_PREFIXES.map((p) => `${p}/Cellar`),
  ...HOMEBREW_PREFIXES.map((p) => `${p}/opt`),
  ...HOMEBREW_PREFIXES.map((p) => `${p}/lib/node_modules`),
  ...OTHERS_CLOSED_ROOTS,
]);

export function runKeepPaths(
  plan: {
    writable: readonly string[];
    readOnly: readonly string[];
    readOnlyFiles: readonly string[];
  },
  programRealPath: string,
): string[] {
  const binDir = path.dirname(programRealPath);
  const pkg = path.dirname(binDir);
  return [
    ...plan.writable,
    ...plan.readOnly,
    ...plan.readOnlyFiles,
    ...(BROAD_KEEP.has(binDir) ? [] : [binDir]),
    ...(path.basename(binDir) === "bin" && !BROAD_KEEP.has(pkg) ? [pkg] : []),
  ];
}

export const TLS_CONFIG_DIR = /^openssl(@\d+(\.\d+)*)?$/;
export const TLS_CONFIG_FILES = ["openssl.cnf", "cert.pem"] as const;
export const TLS_BUNDLE_FILES = ["ca-certificates/cert.pem"] as const;

export function tlsRuntimeFiles(prefixes: readonly string[] = HOMEBREW_PREFIXES): string[] {
  const out = new Set<string>();
  for (const p of prefixes) {
    const etc = `${p}/etc`;
    let names: string[];
    try {
      names = fs.readdirSync(etc).filter((n) => TLS_CONFIG_DIR.test(n));
    } catch {
      continue;
    }
    const wanted = [
      ...names.sort().flatMap((d) => TLS_CONFIG_FILES.map((f) => `${d}/${f}`)),
      ...TLS_BUNDLE_FILES,
    ];
    let realEtc: string;
    try {
      realEtc = `${fs.realpathSync(p)}/etc`;
    } catch {
      continue;
    }
    for (const n of wanted) {
      const f = `${etc}/${n}`;
      try {
        if (!fs.statSync(f).isFile()) continue;
        const real = fs.realpathSync(f);
        if (!isTlsRealFile(realEtc, real)) continue;
        out.add(f);
        out.add(real);
      } catch {
      }
    }
  }
  return [...out];
}

function isTlsRealFile(realEtc: string, real: string): boolean {
  if (TLS_BUNDLE_FILES.some((b) => real === `${realEtc}/${b}`)) return true;
  if (path.dirname(path.dirname(real)) !== realEtc) return false;
  return (
    TLS_CONFIG_DIR.test(path.basename(path.dirname(real))) &&
    (TLS_CONFIG_FILES as readonly string[]).includes(path.basename(real))
  );
}

export function tlsReopen(
  denyRead: readonly string[],
  files: readonly string[] = tlsRuntimeFiles(),
): string[] {
  return files.filter(
    (f) => f.startsWith("/") && denyRead.some((d) => d.startsWith("/") && isAncestorOrSelf(d, f)),
  );
}
