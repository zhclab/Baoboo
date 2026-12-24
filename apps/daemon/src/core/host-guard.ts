// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import childProcess from "node:child_process";
import { channel } from "node:diagnostics_channel";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";
import os from "node:os";
import path from "node:path";
import { testOnlyEnv } from "./buildflags.js";
import { escapesUp } from "./paths.js";

export const REALHOST_VAR = "BAOBOO_REALHOST_CONFIG_DIR";

export class RealHomeWriteError extends Error {
  constructor(
    readonly op: string,
    readonly target: string,
    readonly resolved: string,
    readonly zone: string,
    readonly roots: readonly string[],
  ) {
    super(
      `test guard: ${op} of ${target} (real path ${resolved}) is inside ${zone} and outside the test's own folders ` +
        `[${roots.join(", ")}]. A test must write only below the folders it was given (decoy HOME, BAOBOO_HOME, temp folder).`,
    );
    this.name = "RealHomeWriteError";
  }
}

export interface GuardConfig {
  decoyEnv?: Readonly<Record<string, string>>;
  roots: readonly string[];
  protectedHomes: readonly string[];
  protectedTmps: readonly string[];
  measuring?: { dir: string };
}

const realpath = (p: string): string => {
  try {
    return orig.realpathSync(p);
  } catch {
    return p;
  }
};

function realish(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const r = orig.realpathSync(cur);
      return rest.length ? path.join(r, ...rest.reverse()) : r;
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}

const inside = (child: string, root: string): boolean => {
  const rel = path.relative(root, child);
  return rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel));
};

export const MEASURING_FORKS_FOLDER = "baoboo-ask-forks";

export function evaluateWrite(
  cfg: GuardConfig,
  op: string,
  target: string,
  noFollow = false,
): void {
  const abs = path.resolve(target);
  const resolved = noFollow
    ? path.join(realish(path.dirname(abs)), path.basename(abs))
    : realish(abs);
  const zone =
    cfg.protectedHomes.find((h) => inside(resolved, h)) ??
    cfg.protectedTmps.find((t) => inside(resolved, t));
  if (!zone) return;
  if (cfg.roots.some((r) => inside(resolved, r))) return;
  if (
    cfg.measuring &&
    inside(resolved, path.join(cfg.measuring.dir, "projects", MEASURING_FORKS_FOLDER))
  )
    return;
  throw new RealHomeWriteError(op, target, resolved, zone, cfg.roots);
}


const INSTALLED = Symbol.for("baoboo.host-guard.installed");
const orig = {
  realpathSync: fs.realpathSync.native.bind(fs) as (p: string) => string,
  statSync: fs.statSync.bind(fs) as (p: string) => fs.Stats,
  accessSync: fs.accessSync.bind(fs) as (p: string, mode?: number) => void,
  mkdirSync: fs.mkdirSync.bind(fs) as typeof fs.mkdirSync,
};
const installed = (): GuardConfig | undefined =>
  (fs as unknown as Record<symbol, GuardConfig | undefined>)[INSTALLED];

export const hostGuardActive = (): boolean => installed() !== undefined;
export const hostGuardConfig = (): GuardConfig | undefined => installed();

export function checkWritable(op: string, target: unknown, noFollow = false): void {
  const active = installed();
  if (!active || target === undefined || target === null || typeof target === "number") return;
  const p =
    typeof target === "string"
      ? target
      : Buffer.isBuffer(target)
        ? target.toString()
        : target instanceof URL
          ? target.protocol === "file:"
            ? decodeURIComponent(target.pathname)
            : undefined
          : undefined;
  if (p === undefined) return;
  evaluateWrite(active, op, p, noFollow);
}

type Fn = (...a: unknown[]) => unknown;

const WRITE_FNS: Array<[name: string, argIdx: number[], noFollow?: boolean]> = [
  ["writeFile", [0]],
  ["appendFile", [0]],
  ["mkdir", [0]],
  ["mkdtemp", [0]],
  ["rm", [0], true],
  ["rmdir", [0], true],
  ["unlink", [0], true],
  ["rename", [0, 1], true],
  ["copyFile", [1]],
  ["cp", [1]],
  ["symlink", [1], true],
  ["link", [1], true],
  ["truncate", [0]],
  ["chmod", [0]],
  ["chown", [0]],
  ["lchown", [0], true],
  ["lchmod", [0], true],
  ["utimes", [0]],
  ["lutimes", [0], true],
];

const O_WRITE =
  (fs.constants.O_WRONLY |
    fs.constants.O_RDWR |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    fs.constants.O_APPEND) >>>
  0;
const opensForWrite = (flags: unknown): boolean => {
  if (flags !== null && typeof flags === "object") flags = (flags as { flags?: unknown }).flags;
  if (flags === undefined || flags === null) return false;
  if (typeof flags === "number") return (flags & O_WRITE) !== 0;
  return /[wa+]/.test(String(flags));
};

function wrap(
  host: Record<string, unknown>,
  name: string,
  idx: number[],
  prefix: string,
  noFollow = false,
  asPromise = false,
): void {
  const real = host[name] as Fn | undefined;
  if (typeof real !== "function") return;
  host[name] = function guarded(this: unknown, ...a: unknown[]) {
    try {
      for (const i of idx) checkWritable(`${prefix}${name}`, a[i], noFollow);
    } catch (e) {
      if (asPromise) return Promise.reject(e);
      throw e;
    }
    return real.apply(this, a);
  };
}

function wrapOpen(
  host: Record<string, unknown>,
  name: string,
  flagsIdx: number,
  prefix: string,
  asPromise = false,
): void {
  const real = host[name] as Fn | undefined;
  if (typeof real !== "function") return;
  host[name] = function guarded(this: unknown, ...a: unknown[]) {
    try {
      if (opensForWrite(a[flagsIdx])) checkWritable(`${prefix}${name}(write)`, a[0]);
    } catch (e) {
      if (asPromise) return Promise.reject(e);
      throw e;
    }
    return real.apply(this, a);
  };
}

const TEST_FLAGS = [
  "BAOBOO_TEST",
  REALHOST_VAR,
  "BAOBOO_TEST_ROOTS",
  "BAOBOO_TEST_REAL_HOME",
  "BAOBOO_TEST_REAL_TMP",
  "BAOBOO_TEST_STATE_DIR",
] as const;

export const FOLDER_VARS = [
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "LOCALAPPDATA",
  "APPDATA",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "GEMINI_CLI_HOME",
  "QWEN_HOME",
  "KIMI_CODE_HOME",
  "CLINE_MCP_SETTINGS_PATH",
  "VSCODE_PORTABLE",
  "BAOBOO_HOME",
  "BAOBOO_TEST_STATE_DIR",
] as const;
const ALWAYS_VARS = ["HOME", "USERPROFILE", "TMPDIR", "BAOBOO_TEST_STATE_DIR"] as const;
const CHILD_FLAGS = ["BAOBOO_NO_UPDATE_CHECK", "BAOBOO_NO_OPEN"] as const;

function packedCli(p: string): boolean {
  if (!/(^|[\\/])dist[\\/]cli\.mjs$/.test(p)) return false;
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(path.dirname(path.dirname(p)), "package.json"), "utf8"),
    ) as {
      name?: unknown;
    };
    return pkg.name === "baoboo-cli";
  } catch {
    return false;
  }
}

export function isBaobooCliChild(prog: string, args: readonly string[]): boolean {
  const entry = (p: string): boolean => {
    const n = p.replace(/\\/g, "/");
    return (
      /(^|\/)baoboo(\.(mjs|cjs|js))?$/.test(n) ||
      /(^|\/)apps\/daemon\/src\/cli\.ts$/.test(n) ||
      /(^|\/)sidecar\/main\.mjs$/.test(n) ||
      packedCli(p)
    );
  };
  return entry(prog) || args.some((a) => typeof a === "string" && entry(a));
}

const isProtectedPath = (cfg: GuardConfig, p: string): boolean => {
  try {
    evaluateWrite(cfg, "env", p);
    return false;
  } catch {
    return true;
  }
};

export function sanitizeChildEnv(
  cfg: GuardConfig,
  given: NodeJS.ProcessEnv | undefined,
  procEnv: NodeJS.ProcessEnv = process.env,
  child: { baobooCli: boolean; nodeChild?: boolean } = { baobooCli: false },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(given ?? procEnv) };
  const decoy = cfg.decoyEnv ?? {};
  if (cfg.measuring !== undefined) env.CLAUDE_CONFIG_DIR = cfg.measuring.dir;
  const measuring = cfg.measuring !== undefined;
  for (const k of FOLDER_VARS) {
    const v = env[k];
    if (k === "CLAUDE_CONFIG_DIR" && measuring) continue;
    if (v !== undefined && v !== "" && !isProtectedPath(cfg, v)) continue;
    const d = decoy[k];
    if (d) env[k] = d;
    else delete env[k];
  }
  for (const k of ALWAYS_VARS) if (!env[k] && decoy[k]) env[k] = decoy[k];
  if (child.baobooCli) {
    for (const k of CHILD_FLAGS) if (env[k] === undefined && decoy[k]) env[k] = decoy[k];
  } else {
    for (const k of CHILD_FLAGS) delete env[k];
  }
  for (const k of TEST_FLAGS) if (env[k] === undefined && procEnv[k]) env[k] = procEnv[k];
  env.BAOBOO_TEST = "1";
  if (child.nodeChild && !env.VITEST) env.VITEST = procEnv.VITEST || "1";
  return env;
}

const FORBIDDEN_TOOLS = new Set(["launchctl", "systemctl", "security", "npm"]);

const HOST_CLIS = new Set(["claude", "codex", "agy", "gemini", "cursor-agent", "opencode"]);
const HOST_CLI_MUTATIONS = new Set([
  "add",
  "add-json",
  "add-from-claude-desktop",
  "remove",
  "reset-project-choices",
]);
const HOST_CLI_ACCOUNT = new Set([
  "login",
  "logout",
  "setup-token",
  "install",
  "update",
  "upgrade",
]);

export function hostCliMutates(words: readonly string[]): boolean {
  const plain = words.filter((w) => !w.startsWith("-"));
  if (plain[0] !== undefined && HOST_CLI_ACCOUNT.has(plain[0])) return true;
  const i = plain.indexOf("mcp");
  return i >= 0 && plain[i + 1] !== undefined && HOST_CLI_MUTATIONS.has(plain[i + 1]!);
}

function runnable(p: string): boolean {
  try {
    if (!orig.statSync(p).isFile()) return false;
    if (process.platform !== "win32") orig.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function whereIs(file: string, env: NodeJS.ProcessEnv): string | undefined {
  if (file.includes("/") || file.includes("\\")) return path.resolve(file);
  for (const d of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!d || !path.isAbsolute(d)) continue;
    const p = path.join(d, file);
    if (runnable(p)) return p;
  }
  return undefined;
}

export function mapChildEnv(
  a: unknown[],
  shellString: boolean,
  fn: (given: NodeJS.ProcessEnv | undefined) => NodeJS.ProcessEnv,
): void {
  const oi = shellString ? 1 : Array.isArray(a[1]) ? 2 : 1;
  const cur = a[oi];
  const hasOpts = cur !== null && typeof cur === "object" && !Array.isArray(cur);
  const opts = (hasOpts ? cur : {}) as { env?: NodeJS.ProcessEnv };
  const env = fn(opts.env);
  if (hasOpts) a[oi] = { ...opts, env };
  else a.splice(oi, cur === undefined || cur === null ? 1 : 0, { env });
}

const CHILD_FNS: Array<[string, boolean]> = [
  ["spawn", false],
  ["spawnSync", false],
  ["execFile", false],
  ["execFileSync", false],
  ["fork", false],
  ["exec", true],
  ["execSync", true],
];

function patchChildProcess(): void {
  const cp = childProcess as unknown as Record<string, Fn>;
  for (const [name, shellString] of CHILD_FNS) {
    const real = cp[name];
    if (typeof real !== "function") continue;
    cp[name] = function guarded(this: unknown, ...a: unknown[]) {
      const cfg = installed()!;
      let env: NodeJS.ProcessEnv = {};
      const first = typeof a[0] === "string" ? a[0] : "";
      const prog = shellString ? (first.trim().split(/\s+/)[0] ?? "") : first;
      const words = shellString
        ? first.trim().split(/\s+/).slice(1)
        : Array.isArray(a[1])
          ? (a[1] as unknown[]).map(String)
          : [];
      const baobooCli = isBaobooCliChild(prog, name === "fork" ? [prog, ...words] : words);
      const nodeChild = name === "fork" || (!shellString && prog === process.execPath);
      mapChildEnv(
        a,
        shellString,
        (given) => (env = sanitizeChildEnv(cfg, given, process.env, { baobooCli, nodeChild })),
      );
      const base = path.basename(prog);
      if (name !== "fork" && FORBIDDEN_TOOLS.has(base)) {
        const at = whereIs(prog, env);
        const fake = at !== undefined && cfg.roots.some((r) => inside(realish(at), r));
        if (!fake)
          throw new RealHomeWriteError(
            `${name}(${base})`,
            prog,
            at ?? prog,
            "the owner's login services, keychain or global installs",
            cfg.roots,
          );
      }
      if (name !== "fork" && HOST_CLIS.has(base)) {
        const words = shellString
          ? first.trim().split(/\s+/).slice(1)
          : Array.isArray(a[1])
            ? (a[1] as unknown[]).map(String)
            : [];
        const at = whereIs(prog, env);
        const fake = at !== undefined && cfg.roots.some((r) => inside(realish(at), r));
        if (!fake && hostCliMutates(words))
          throw new RealHomeWriteError(
            `${name}(${base} ${words.slice(0, 3).join(" ")})`,
            prog,
            at ?? prog,
            "the owner's AI app configuration (a host CLI that edits its own settings)",
            cfg.roots,
          );
      }
      return real.apply(this, a);
    };
  }
}

function guardFixtureApi(): void {
  const publicName = (host: unknown) =>
    typeof host === "string" && host.toLowerCase().replace(/\.$/, "") === "api.heybaoboo.com";
  const publicUrl = (v: unknown) =>
    v instanceof URL
      ? publicName(v.hostname)
      : typeof v === "string" && URL.canParse(v) && publicName(new URL(v).hostname);
  const refused = () => new Error("fixture API guard: refusing the public Baoboo API before DNS");
  type Address = {
    host?: string;
    hostname?: string;
    servername?: string;
    origin?: string | URL;
    method?: string;
    path?: string;
  };
  const blocked = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return publicName(value) || publicUrl(value);
    const o = value as Address;
    return (
      publicName(o.hostname) ||
      publicName(o.host?.split(":")[0]) ||
      publicName(o.servername) ||
      publicUrl(o.origin) ||
      publicUrl(o.path) ||
      (o.method?.toUpperCase() === "CONNECT" && publicName(o.path?.split(":")[0]))
    );
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (publicUrl(typeof input === "string" || input instanceof URL ? input : input?.url))
      throw refused();
    return realFetch(input, init);
  };
  for (const [holder, method] of [
    [http, "request"],
    [http, "get"],
    [https, "request"],
    [https, "get"],
    [net.Socket.prototype, "connect"],
    [tls, "connect"],
  ] as const) {
    const methods = holder as unknown as Record<string, Fn>;
    const real = methods[method]!;
    methods[method] = function (...args) {
      if ((Array.isArray(args[0]) ? args[0] : args).some(blocked)) throw refused();
      return real.apply(this, args);
    };
  }
  channel("undici:client:sendHeaders").subscribe((message) => {
    const { request, socket } = message as { request: Address; socket: net.Socket };
    if (blocked(request)) socket.destroy(refused());
  });
}

export function installHostGuard(cfg: GuardConfig): void {
  const fsAny = fs as unknown as Record<symbol, unknown>;
  const norm: GuardConfig = {
    roots: cfg.roots.map(realish),
    protectedHomes: cfg.protectedHomes.map(realish),
    protectedTmps: cfg.protectedTmps.map(realish),
    decoyEnv: cfg.decoyEnv,
    ...(cfg.measuring ? { measuring: { dir: realish(cfg.measuring.dir) } } : {}),
  };
  if (fsAny[INSTALLED]) return;
  fsAny[INSTALLED] = norm;
  guardFixtureApi();
  const f = fs as unknown as Record<string, unknown>;
  const p = fs.promises as unknown as Record<string, unknown>;
  for (const [name, idx, nf] of WRITE_FNS) {
    wrap(f, name, idx, "fs.", nf);
    wrap(f, `${name}Sync`, idx, "fs.", nf);
    wrap(p, name, idx, "fs.promises.", nf, true);
  }
  wrapOpen(f, "open", 1, "fs.");
  wrapOpen(f, "openSync", 1, "fs.");
  wrapOpen(p, "open", 1, "fs.promises.", true);
  wrap(f, "createWriteStream", [0], "fs.");
  patchChildProcess();
  syncBuiltinESMExports();
}

export function guardSwitchOn(env: NodeJS.ProcessEnv, release?: boolean): boolean {
  return !!env.VITEST || testOnlyEnv(env, "BAOBOO_TEST", release) === "1";
}

export function installHostGuardFromEnv(env: NodeJS.ProcessEnv): void {
  if (installed()) return;
  if (!guardSwitchOn(env)) return;
  const split = (v: string | undefined): string[] =>
    (v ?? "").split(path.delimiter).filter(Boolean);
  const roots = split(env.BAOBOO_TEST_ROOTS);
  const homes = new Set<string>();
  const account = (() => {
    try {
      return os.userInfo().homedir;
    } catch {
      return undefined;
    }
  })();
  if (account) homes.add(realpath(account));
  for (const h of split(env.BAOBOO_TEST_REAL_HOME)) homes.add(realpath(h));
  for (const h of split(env.BAOBOO_TEST_REAL_HOST_PLACES)) homes.add(realpath(h));
  const tmps = new Set<string>();
  if (roots.length > 0) {
    for (const t of [...split(env.BAOBOO_TEST_REAL_TMP), os.tmpdir(), "/tmp", "/var/tmp"])
      if (t) tmps.add(realpath(t));
  }
  const protectedHomes = [...homes];
  const cfg: GuardConfig = { roots, protectedHomes, protectedTmps: [...tmps] };
  const realHome = split(env.BAOBOO_TEST_REAL_HOME)[0] ?? account;
  const named = testOnlyEnv(env, REALHOST_VAR);
  if (named && realHome) {
    const m = checkMeasuringFolder(named, {
      realHome,
      scratchRoots: [...roots, ...tmps, ...machineTempRoots(env)],
    });
    if (m.ok) cfg.measuring = { dir: m.dir };
  }
  const decoyEnv: Record<string, string> = {};
  for (const k of ALWAYS_VARS) {
    const v = env[k];
    if (v && !isProtectedPath(cfg, v)) decoyEnv[k] = v;
  }
  if (!decoyEnv.HOME && roots[0]) {
    const d = path.join(roots[0], ".decoy-home");
    orig.mkdirSync(d, { recursive: true });
    decoyEnv.HOME = d;
    decoyEnv.USERPROFILE = d;
  }
  for (const k of CHILD_FLAGS) decoyEnv[k] = "1";
  const injected = CHILD_FLAGS.filter((k) => env[k] === undefined);
  for (const k of injected) env[k] = "1";
  installHostGuard({ ...cfg, decoyEnv });
}

export function machineTempRoots(env: NodeJS.ProcessEnv): string[] {
  const out = new Set<string>(["/tmp", "/private/tmp", "/var/tmp", "/private/var/folders"]);
  for (const t of [env.BAOBOO_TEST_REAL_TMP, os.tmpdir()]) if (t) out.add(t);
  return [...out];
}

export type MeasuringFolder = { ok: true; dir: string } | { ok: false; reason: string };

const realOf = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const sameBytes = (a: string, b: string): boolean => {
  try {
    const x = fs.readFileSync(a);
    const y = fs.readFileSync(b);
    return x.length > 0 && x.equals(y);
  } catch {
    return false;
  }
};

export interface MeasuringFolderContext {
  realHome: string;
  scratchRoots?: readonly string[];
}

export function checkMeasuringFolder(
  given: string | undefined,
  ctx: MeasuringFolderContext,
): MeasuringFolder {
  if (given === undefined || given.trim() === "")
    return { ok: false, reason: `${REALHOST_VAR} is not set (no test login named)` };
  if (!path.isAbsolute(given))
    return { ok: false, reason: `${REALHOST_VAR} must be an absolute path (got "${given}")` };
  let st: fs.Stats;
  try {
    st = fs.lstatSync(given);
  } catch {
    return { ok: false, reason: `${REALHOST_VAR} names a folder that does not exist: ${given}` };
  }
  if (st.isSymbolicLink())
    return {
      ok: false,
      reason: `${REALHOST_VAR} is a symbolic link; name the login's real folder`,
    };
  if (!st.isDirectory()) return { ok: false, reason: `${REALHOST_VAR} is not a folder: ${given}` };
  const dir = realOf(given);
  const home = realOf(ctx.realHome);
  const ownClaude = realOf(path.join(ctx.realHome, ".claude"));
  if (dir === home) return { ok: false, reason: `${REALHOST_VAR} is the real home itself` };
  if (inside(dir, ownClaude) || inside(ownClaude, dir))
    return {
      ok: false,
      reason: `${REALHOST_VAR} is (or contains) the owner's own ~/.claude; real-host tests never use the owner's login`,
    };
  for (const s of ctx.scratchRoots ?? [])
    if (s && inside(dir, realOf(s)))
      return {
        ok: false,
        reason: `${REALHOST_VAR} is inside a temp or test folder (${s}): a copied login is refused, use the login's own folder`,
      };
  for (const f of [".credentials.json", ".claude.json"]) {
    const p = path.join(dir, f);
    let fst: fs.Stats;
    try {
      fst = fs.lstatSync(p);
    } catch {
      continue;
    }
    if (fst.isSymbolicLink())
      return {
        ok: false,
        reason: `${f} in the measuring folder is a symbolic link (a linked login is refused)`,
      };
    if (fst.isFile() && fst.nlink > 1)
      return {
        ok: false,
        reason: `${f} in the measuring folder has ${fst.nlink} hard links (a linked login is refused)`,
      };
  }
  if (sameBytes(path.join(dir, ".credentials.json"), path.join(ownClaude, ".credentials.json")))
    return {
      ok: false,
      reason: "the measuring folder's .credentials.json is a copy of the owner's login",
    };
  if (sameBytes(path.join(dir, ".claude.json"), path.join(ctx.realHome, ".claude.json")))
    return {
      ok: false,
      reason: "the measuring folder's .claude.json is a copy of the owner's ~/.claude.json",
    };
  const installId = (folder: string): string | undefined => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(folder, ".claude.json"), "utf8")) as {
        userID?: unknown;
      };
      return typeof j.userID === "string" && j.userID ? j.userID : undefined;
    } catch {
      return undefined;
    }
  };
  let names: string[] = [];
  try {
    names = fs.readdirSync(home).filter((n) => n === ".claude" || /^\.claude-./.test(n));
  } catch {
  }
  const mine = installId(dir);
  for (const n of names) {
    const other = realOf(path.join(home, n));
    if (other === dir) continue;
    try {
      if (!fs.statSync(other).isDirectory()) continue;
    } catch {
      continue;
    }
    if (
      (mine !== undefined && installId(other) === mine) ||
      sameBytes(path.join(dir, ".credentials.json"), path.join(other, ".credentials.json"))
    )
      return {
        ok: false,
        reason: `the measuring folder is a copy of the login ~/${n} (same install id or credentials); use that login's own folder`,
      };
  }
  return { ok: true, dir };
}

export function linkDecoyKeychains(decoyHome: string, realHome: string): boolean {
  const real = realOf(realHome);
  const decoyAbs = path.resolve(decoyHome);
  const rel = path.relative(
    real,
    realOf(fs.existsSync(decoyAbs) ? decoyAbs : path.dirname(decoyAbs)),
  );
  if (rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel)))
    throw new Error(`refusing to link keychains into the real home: ${decoyHome}`);
  const target = path.join(realHome, "Library", "Keychains");
  if (!fs.existsSync(target)) return false;
  const link = path.join(decoyAbs, "Library", "Keychains");
  try {
    if (fs.readlinkSync(link) === target) return true;
    throw new Error(`${link} exists and is not the keychain link`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link);
  return true;
}
