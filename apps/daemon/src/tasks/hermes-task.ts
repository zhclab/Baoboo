// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HostLevels } from "@baoboo/protocol";
import type { FsPlan, SeatbeltExtras } from "../headless/sandbox.js";
import { seatbeltArgv } from "../headless/sandbox.js";
import { SECRET_FILE_NAMES } from "../session-bind/guard.js";
import { checkUpstream, type RelayUpstream } from "./hermes-relay.js";
import { offeredOnly } from "./levels-offered.js";
import {
  CLOSED_PLACE_IN_PROJECT,
  CLOSED_PLACE_UNCHECKED,
  HOMEBREW_TOOL_DIRS,
  runFolderHoldsClosedPlace,
  SYSTEM_DATA_DENY_ROOTS,
} from "../adapters/policy.js";
import { registerOwnSecret } from "../core/own-secrets.js";


export interface HermesMeasurement {
  version: string;
  platform: NodeJS.Platform;
  boundary: "measured_standin";
  model: "measured" | "not_measured";
  evidence: string;
}

export const HERMES_LEVELS_MEASURED: readonly HermesMeasurement[] = [
  {
    version: "0.20.2",
    platform: "darwin",
    boundary: "measured_standin",
    model: "not_measured",
    evidence: "a real-host run; the recording is not part of this repository",
  },
];

export const HERMES_LEVELS_FOR_FRIENDS = false;

export function hermesHostLevels(
  version: string | undefined,
  platform: NodeJS.Platform,
  table: readonly HermesMeasurement[] = HERMES_LEVELS_MEASURED,
  forFriends: boolean = HERMES_LEVELS_FOR_FRIENDS,
): HostLevels {
  const no = (reason: string) => ({ state: "unsupported" as const, reason });
  const codrive = no("host_path_off");
  if (platform !== "darwin") return { ask: no("platform"), sandbox: no("platform"), codrive };
  const m = table.find((r) => r.platform === platform && r.version === version);
  if (!m)
    return { ask: no("host_version_unverified"), sandbox: no("host_version_unverified"), codrive };
  if (m.model !== "measured")
    return { ask: no("model_unmeasured"), sandbox: no("model_unmeasured"), codrive };
  if (!forFriends)
    return { ask: no("not_available_yet"), sandbox: no("not_available_yet"), codrive };
  return offeredOnly({ ask: { state: "supported" }, sandbox: { state: "supported" }, codrive });
}

export function parseHermesVersion(out: string): string | undefined {
  return /Hermes Agent v(\d+\.\d+\.\d+)\b/.exec(out)?.[1];
}

export const isHermesAdapter = (spec: { name: string; bin: string }): boolean =>
  spec.name === "hermes" || path.basename(spec.bin) === "hermes";


export interface HermesInstall {
  entry: string;
  roots: string[];
}

const realOr = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
const within = (a: string, b: string): boolean =>
  a === b || b.startsWith(a.endsWith("/") ? a : `${a}/`);

export function findHermesInstall(resolvedBin: string, ownerHermesHome: string): HermesInstall {
  const bin = realOr(resolvedBin);
  let entry = bin;
  const head = fs.readFileSync(bin).subarray(0, 4096).toString("utf8");
  if (head.startsWith("#!") && /\b(bash|sh)\b/.test(head.split("\n")[0] ?? "")) {
    const m = /exec\s+"([^"]+\/venv\/bin\/hermes)"/.exec(head);
    if (!m) throw new Error("the hermes launcher is not the known shim");
    entry = realOr(m[1]!);
  }
  const venv = path.dirname(path.dirname(entry));
  const cfg = fs.readFileSync(path.join(venv, "pyvenv.cfg"), "utf8");
  const home = /^home\s*=\s*(.+)$/m.exec(cfg)?.[1]?.trim();
  if (!home) throw new Error("the hermes venv names no base Python");
  const pyBase = path.dirname(realOr(home));
  const roots = [...new Set([realOr(path.dirname(venv)), realOr(pyBase)])];
  const owner = realOr(ownerHermesHome);
  for (const r of roots)
    if (within(r, owner) || r === "/" || !r.startsWith("/"))
      throw new Error("the hermes program folder contains its owner's Hermes home");
  return { entry, roots };
}


export const HERMES_EXTRA_DENY_ROOTS = SYSTEM_DATA_DENY_ROOTS;

export { OTHERS_CLOSED_ROOTS } from "../adapters/policy.js";

export function ownerHomeDenies(
  ownerHome: string,
  keep: readonly string[],
  list: (d: string) => string[],
): string[] {
  const inner = keep.filter((k) => within(ownerHome, k) && k !== ownerHome);
  if (inner.length === 0) return [ownerHome];
  const onWay = (p: string): boolean => inner.some((k) => within(p, k));
  const out: string[] = [];
  const visit = (d: string): void => {
    for (const n of list(d)) {
      const p = `${d}/${n}`;
      if (inner.includes(p)) continue;
      if (onWay(p)) visit(p);
      else out.push(p);
    }
  };
  visit(ownerHome);
  return out;
}

export function folderSecrets(
  folder: string,
  loginFiles: readonly string[],
  limit = 200_000,
): string[] {
  const ids = new Set<string>();
  for (const f of loginFiles)
    try {
      const st = fs.statSync(f, { bigint: true });
      if (st.isFile()) ids.add(`${st.dev}:${st.ino}`);
    } catch {
    }
  const out: string[] = [];
  let seen = 0;
  const walk = (dir: string, rel: string): void => {
    let es: fs.Dirent[];
    try {
      es = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      if (++seen > limit) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!(rel === "" && e.name === ".git")) walk(p, r);
        continue;
      }
      let hit = SECRET_FILE_NAMES.test(r);
      if (!hit && ids.size)
        try {
          const st = fs.statSync(p, { bigint: true });
          hit = ids.has(`${st.dev}:${st.ino}`);
        } catch {
        }
      if (hit) out.push(p);
    }
  };
  walk(folder, "");
  return out.sort();
}

export type HermesLevel = "ask" | "sandbox";

const listDir0 = (d: string): string[] => {
  try {
    return fs.readdirSync(d);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

export interface HermesProfileInput {
  level: HermesLevel;
  home: string;
  folder: string;
  runTemp: string;
  install: HermesInstall;
  ownerHomeDenied: readonly string[];
  secrets: readonly string[];
  ownedRoots: readonly string[];
  relayPort: number;
  listDir?: (d: string) => string[];
}

export class HermesRunHeld extends Error {
  constructor(
    readonly reason: "protected_folder" | "closed_place_unchecked",
    readonly detail: string,
  ) {
    super(detail);
  }
}

export function hermesProfile(i: HermesProfileInput): { plan: FsPlan; extras: SeatbeltExtras } {
  const sbx = i.level === "sandbox";
  const brew = i.ownedRoots.some((r) => within(r, "/opt/homebrew")) ? "/opt/homebrew" : undefined;
  const tools = sbx && brew ? HOMEBREW_TOOL_DIRS.map((d) => `${brew}/${d}`) : [];
  const plan: FsPlan = {
    home: i.home,
    writable: sbx ? [i.folder, i.runTemp] : [i.runTemp],
    readOnly: [...(sbx ? [] : [i.folder]), ...i.install.roots, ...tools],
    readOnlyFiles: [],
    deny: [...new Set([...i.ownerHomeDenied, ...i.secrets, ...HERMES_EXTRA_DENY_ROOTS])],
  };
  const holds = runFolderHoldsClosedPlace([i.folder], i.ownedRoots);
  if (holds?.[2] === "unchecked")
    throw new HermesRunHeld(
      "closed_place_unchecked",
      `${CLOSED_PLACE_UNCHECKED} (couldn't read ${holds[0]}, on the way to ${holds[1]})`,
    );
  if (holds)
    throw new HermesRunHeld(
      "protected_folder",
      `${CLOSED_PLACE_IN_PROJECT} (${holds[0]} holds ${holds[1]})`,
    );
  const runRoots = [i.folder, i.runTemp, ...i.install.roots];
  const listDir = i.listDir ?? listDir0;
  const closedAround = (r: string): string[] => {
    try {
      return ownerHomeDenies(r, runRoots, listDir);
    } catch {
      throw new Error(
        `a folder around the run cannot be listed, so its boundary cannot be built: ${r}`,
      );
    }
  };
  const denyRoots = i.ownedRoots.flatMap((r) =>
    runRoots.includes(r)
      ? []
      : runRoots.some((x) => within(r, x))
        ? closedAround(r)
        : [r],
  );
  for (const d of plan.deny)
    for (const x of [i.folder, i.runTemp, ...i.install.roots])
      if (within(d, x)) throw new Error("a denied path covers a folder the run needs");
  return {
    plan,
    extras: { denyRoots, loopbackPort: i.relayPort, closeAppLaunch: true, closeReadProxies: true },
  };
}


export const ASK_TOOLSET = "baoboo_ask";
export const ASK_TOOLS = ["read_file_ro", "search_files_ro"] as const;
export const SANDBOX_TOOLSETS = "terminal,file";

const PLUGIN_YAML = `name: ${ASK_TOOLSET}
version: 1.0.0
description: "Baoboo Ask: the read-only file tools"
author: Baoboo
provides_tools:
  - read_file_ro
  - search_files_ro
`;

const PLUGIN_PY = `"""Baoboo Ask: the two read-only file tools, in a toolset of their own, so a run is given exactly these."""
from tools.file_tools import READ_FILE_SCHEMA, SEARCH_FILES_SCHEMA, _handle_read_file, _handle_search_files, _check_file_reqs


def _schema(base, name):
    s = dict(base)
    s["name"] = name
    return s


def register(ctx):
    ctx.register_tool(name="read_file_ro", toolset="${ASK_TOOLSET}", schema=_schema(READ_FILE_SCHEMA, "read_file_ro"),
                      handler=_handle_read_file, check_fn=_check_file_reqs)
    ctx.register_tool(name="search_files_ro", toolset="${ASK_TOOLSET}", schema=_schema(SEARCH_FILES_SCHEMA, "search_files_ro"),
                      handler=_handle_search_files, check_fn=_check_file_reqs)
`;

const yamlStr = (s: string): string => JSON.stringify(s);

export function writeHermesHome(
  dir: string,
  o: { level: HermesLevel; relayPort: number; token: string; model: string },
): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lines = [
    "model:",
    "  provider: custom",
    `  default: ${yamlStr(o.model)}`,
    `  base_url: ${yamlStr(`http://127.0.0.1:${o.relayPort}/v1`)}`,
    `  api_key: ${yamlStr(o.token)}`,
    "tools:",
    "  tool_search:",
    '    enabled: "off"',
  ];
  if (o.level === "ask") {
    lines.push("plugins:", "  enabled:", `    - ${ASK_TOOLSET}`);
    const p = path.join(dir, "plugins", ASK_TOOLSET);
    fs.mkdirSync(p, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(p, "plugin.yaml"), PLUGIN_YAML, { mode: 0o600 });
    fs.writeFileSync(path.join(p, "__init__.py"), PLUGIN_PY, { mode: 0o600 });
  }
  fs.writeFileSync(path.join(dir, "config.yaml"), lines.join("\n") + "\n", { mode: 0o600 });
}

export function hermesArgs(o: {
  level: HermesLevel;
  prompt: string;
  resumeId?: string | undefined;
  usageFile?: string | undefined;
}): string[] {
  const t = o.level === "ask" ? ASK_TOOLSET : SANDBOX_TOOLSETS;
  if (o.resumeId !== undefined) {
    if (!SESSION_ID.test(o.resumeId)) throw new Error("not a valid conversation id");
    return ["chat", "-Q", "-q", o.prompt, "--resume", o.resumeId, "-t", t];
  }
  return ["-z", o.prompt, "-t", t, ...(o.usageFile ? ["--usage-file", o.usageFile] : [])];
}

export function hermesEnv(o: {
  level: HermesLevel;
  home: string;
  user: string;
  hermesHome: string;
  folder: string;
  tempEnv: Record<string, string>;
  shimDir?: string;
}): NodeJS.ProcessEnv {
  const sysPath = "/usr/bin:/bin:/usr/sbin:/sbin";
  const base = o.level === "sandbox" ? `/opt/homebrew/bin:/usr/local/bin:${sysPath}` : sysPath;
  return {
    PATH: o.shimDir ? `${o.shimDir}:${base}` : base,
    HOME: o.home,
    USER: o.user,
    LOGNAME: o.user,
    LANG: "en_US.UTF-8",
    ...o.tempEnv,
    HERMES_HOME: o.hermesHome,
    TERMINAL_CWD: o.folder,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    NO_COLOR: "1",
  };
}

const LAUNCHCTL_SHIM = `#!/bin/sh
# Baoboo: launchd is not this run's (the real launchctl is denied by the profile: it printed the user's jobs and their
# environments). Every service is absent and nothing is started; Hermes then starts its gateway as a plain child.
case "$1" in
  print) echo "Could not find service in domain" >&2; exit 113 ;;
  list) printf 'PID\\tStatus\\tLabel\\n'; exit 0 ;;
  *) echo "launchctl is not available in this run" >&2; exit 5 ;;
esac
`;

export function writeLaunchctlShim(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, "launchctl");
  fs.rmSync(f, { force: true });
  fs.writeFileSync(f, LAUNCHCTL_SHIM, { mode: 0o500 });
  fs.chmodSync(f, 0o500);
}

export function hermesCommand(
  profile: { plan: FsPlan; extras: SeatbeltExtras },
  entry: string,
  args: string[],
): { command: string; args: string[] } {
  return {
    command: "/usr/bin/sandbox-exec",
    args: seatbeltArgv(profile.plan, entry, args, profile.extras),
  };
}

export function hermesAnswer(stdout: string): string {
  return stdout
    .split("\n")
    .filter((l) => !/^session_id: \S+$/.test(l.trim()))
    .join("\n")
    .trim();
}


export type ProviderResolution =
  | { ok: true; upstream: RelayUpstream; model: string; provider: string }
  | { ok: false; reason: "host_config" | "signed_out"; why: string };

export function configModel(yaml: string): { provider?: string; model?: string } {
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => /^model:\s*$/.test(l));
  if (start < 0) return {};
  const out: { provider?: string; model?: string } = {};
  for (const l of lines.slice(start + 1)) {
    if (!/^\s/.test(l)) break;
    const m = /^\s+(provider|default)\s*:\s*["']?([^"'#\s]+)["']?\s*$/.exec(l);
    if (m?.[1] === "provider") out.provider = m[2];
    else if (m?.[1] === "default") out.model = m[2];
  }
  return out;
}

export function resolveProvider(
  ownerHermesHome: string,
  pick?: { provider: string; model: string },
): ProviderResolution {
  const read = (f: string): string | undefined => {
    try {
      return fs.readFileSync(path.join(ownerHermesHome, f), "utf8");
    } catch {
      return undefined;
    }
  };
  let provider: string | undefined;
  let model: string | undefined;
  if (pick) {
    if (
      !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(pick.provider) ||
      !/^[A-Za-z0-9_.:/@+-]{1,120}$/.test(pick.model)
    )
      return {
        ok: false,
        reason: "host_config",
        why: "the named provider or model is not a plain name",
      };
    ({ provider, model } = pick);
  } else {
    const cfg = read("config.yaml");
    if (!cfg) return { ok: false, reason: "host_config", why: "no Hermes config" };
    ({ provider, model } = configModel(cfg));
  }
  if (!provider || !model)
    return { ok: false, reason: "host_config", why: "no model in the Hermes config" };
  let pool: Record<string, unknown>;
  try {
    pool =
      (JSON.parse(read("auth.json") ?? "{}") as { credential_pool?: Record<string, unknown> })
        .credential_pool ?? {};
  } catch {
    return { ok: false, reason: "host_config", why: "the Hermes credentials file is unreadable" };
  }
  const entries = Array.isArray(pool[provider])
    ? (pool[provider] as Array<Record<string, unknown>>)
    : [];
  const keyed = entries.find(
    (e) =>
      e.auth_type === "api_key" &&
      typeof e.source === "string" &&
      (/^env:[A-Z0-9_]+$/.test(e.source) || e.source === "manual"),
  );
  if (!keyed)
    return {
      ok: false,
      reason: "host_config",
      why: entries.length
        ? "the Hermes provider signs in with an account, not an API key"
        : "the Hermes provider is not set up",
    };
  let key: string | undefined;
  if (keyed.source === "manual") {
    key = typeof keyed.access_token === "string" ? keyed.access_token.trim() : undefined;
  } else {
    const name = String(keyed.source).slice(4);
    const line = (read(".env") ?? "").split("\n").find((l) => l.startsWith(`${name}=`));
    key = line
      ?.slice(name.length + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  if (!key) return { ok: false, reason: "signed_out", why: "the provider's API key is not set" };
  registerOwnSecret(key);
  const baseUrl = typeof keyed.base_url === "string" ? keyed.base_url : "";
  try {
    checkUpstream(baseUrl);
  } catch {
    return { ok: false, reason: "host_config", why: "the provider endpoint is not https" };
  }
  return { ok: true, upstream: { baseUrl, apiKey: key }, model, provider };
}


const SESSION_ID = /^[A-Za-z0-9_.-]{1,80}$/;

export type ForkResult =
  { ok: true } | { ok: false; reason: "fork_busy" | "fork_missing" | "fork_failed" };

const MODEL_NAME = /^[A-Za-z0-9_.:/@+-]{1,120}$/;
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/;

export function forkSessionByCopy(o: {
  sourceDb: string;
  sessionId: string;
  destDb: string;
  scratchDir: string;
  endpoint: { baseUrl: string; model: string };
  copyFile?: (from: string, to: string) => void;
  onOpen?: (file: string) => void;
}): ForkResult {
  if (!SESSION_ID.test(o.sessionId)) return { ok: false, reason: "fork_missing" };
  if (!MODEL_NAME.test(o.endpoint.model) || !LOOPBACK_URL.test(o.endpoint.baseUrl))
    return { ok: false, reason: "fork_failed" };
  if (!fs.existsSync(o.sourceDb) || !fs.existsSync(o.destDb))
    return { ok: false, reason: "fork_missing" };
  const stamp = (): string | undefined => {
    try {
      const st = fs.statSync(o.sourceDb, { bigint: true });
      let wal = 0n;
      try {
        wal = fs.statSync(`${o.sourceDb}-wal`, { bigint: true }).size;
      } catch {
      }
      if (wal > 0n) return undefined;
      return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    } catch {
      return undefined;
    }
  };
  fs.mkdirSync(o.scratchDir, { recursive: true, mode: 0o700 });
  const snap = path.join(o.scratchDir, `fork-${crypto.randomBytes(6).toString("hex")}.db`);
  const open = (file: string, readonly: boolean): Database.Database => {
    o.onOpen?.(file);
    return new Database(file, { readonly, fileMustExist: true, timeout: 0 });
  };
  const name = (c: string): string => `"${c.replace(/"/g, '""')}"`;
  let src: Database.Database | undefined;
  let dest: Database.Database | undefined;
  try {
    const before = stamp();
    if (!before) return { ok: false, reason: "fork_busy" };
    (o.copyFile ?? fs.copyFileSync)(o.sourceDb, snap);
    if (stamp() !== before) return { ok: false, reason: "fork_busy" };
    try {
      src = open(snap, true);
      if (src.pragma("quick_check", { simple: true }) !== "ok")
        return { ok: false, reason: "fork_busy" };
    } catch {
      return { ok: false, reason: "fork_busy" };
    }
    const id = o.sessionId;
    type Row = Record<string, unknown>;
    const rows = (sql: string): Row[] => src!.prepare(sql).safeIntegers(true).all(id) as Row[];
    let prompts: Row[], sessions: Row[], messages: Row[];
    try {
      prompts = rows(
        "select * from system_prompts where hash in (select system_prompt_hash from sessions where id = ?)",
      );
      sessions = rows("select * from sessions where id = ?");
      messages = rows("select * from messages where session_id = ? order by id");
    } catch {
      return { ok: false, reason: "fork_failed" };
    }
    if (sessions.length === 0) return { ok: false, reason: "fork_missing" };
    const cfg = JSON.stringify({
      gateway_runtime: {
        provider: "custom",
        base_url: o.endpoint.baseUrl,
        model: o.endpoint.model,
      },
    });
    try {
      dest = open(o.destDb, false);
      const d = dest;
      const cols = new Set(
        (
          d.prepare("select name from pragma_table_info('sessions')").all() as { name: string }[]
        ).map((r) => r.name),
      );
      const sets: [string, string | null][] = (
        [
          ["model", o.endpoint.model],
          ["model_config", cfg],
          ["billing_provider", null],
          ["billing_base_url", null],
          ["billing_mode", null],
        ] as [string, string | null][]
      ).filter(([c]) => cols.has(c));
      const insert = (table: string, verb: string, r: Row): void => {
        const keys = Object.keys(r);
        d.prepare(
          `${verb} INTO ${name(table)} (${keys.map(name).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        ).run(...keys.map((k) => r[k]));
      };
      d.transaction(() => {
        for (const r of prompts) insert("system_prompts", "INSERT OR IGNORE", r);
        for (const r of sessions) insert("sessions", "INSERT", r);
        for (const r of messages) insert("messages", "INSERT", r);
        if (sets.length)
          d.prepare(
            `UPDATE sessions SET ${sets.map(([c]) => `${name(c)} = ?`).join(", ")} WHERE id = ?`,
          ).run(...sets.map(([, v]) => v), id);
      })();
      return { ok: true };
    } catch {
      return { ok: false, reason: "fork_failed" };
    }
  } finally {
    src?.close();
    dest?.close();
    for (const f of [snap, `${snap}-wal`, `${snap}-shm`, `${snap}-journal`])
      fs.rmSync(f, { force: true });
  }
}

export const HERMES_FRIENDS_SENTENCE =
  "This AI's app (Hermes) answers only its owner for now; its protected mode for others is not checked yet.";
