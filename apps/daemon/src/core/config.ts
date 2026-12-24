// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { formatBaobooId, HostNameSchema, IdSchema, parseBaobooId } from "@baoboo/protocol";
import { LockBusyError, LockUnsupportedError, withFileLock } from "./lock.js";
import {
  aiCliHome,
  aiConversationDir,
  aiWorkRoot,
  defaultWorkspacesDir,
  legacyCliHome,
  legacyCliHomesRoot,
  legacyConversationDir,
  DOWNLOADS_FOLDER,
} from "./host-paths.js";
import {
  ensureVerifiedFolder,
  judgeArea,
  PathRefused,
  sameIdent,
  trustedIdent,
  type AreaPins,
  type PinnedRoot,
  type Walk,
} from "./path-identity.js";
import {
  attributedFolderFor,
  migratedCliHomeMark,
  oldWorkspaceEntries,
  oldWorkspaceWhole,
  quarantineDir,
  readOwners,
  type OldWorkspaceEntries,
  type OldWorkspaceWhole,
} from "./workspace-owners.js";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { escapesUp, ensureDir, expandHome, homePaths, type HomePaths } from "./paths.js";
import { officialServerOnly } from "./buildflags.js";

export const DEFAULT_SERVER = "https://api.heybaoboo.com";

export const AgentConfigSchema = z.object({
  handle: z.string(),
  actor_id: z.string(),
  device_id: z.string(),
  driver: z.enum(["claude-code", "codex", "builtin", "other"]).default("claude-code"),
  workdir: z.string().optional(),
  wake: z.array(z.enum(["channel", "headless"])).default(["channel", "headless"]),
  file_roots: z.array(z.string()).default([]),
  cli: z.string().optional(),
  model: z.string().optional(),
  cli_args: z.array(z.string()).optional(),
  cli_bin: z.string().optional(),
  persona: z.string().optional(),
  persona_style: z.enum(["on", "off"]).optional(),
  sandbox_extra_read: z.array(z.string()).optional(),
  ask_concurrent: z.number().int().min(1).max(10).optional(),
  wake_timeout_minutes: z.number().positive().optional(),
  app: z.string().optional(),
  nudge: z.record(z.string(), z.unknown()).optional(),
  owner: z
    .object({ actor_id: z.string(), baoboo_id: z.string().optional(), name: z.string().optional() })
    .optional(),
  desired: z.enum(["running", "stopped", "away"]).optional(),
  host: HostNameSchema.max(64).optional(),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export function claudeProgram(
  agent: { cli_bin?: string | undefined },
  env: { BAOBOO_CLAUDE_BIN?: string | undefined },
): string {
  return agent.cli_bin ?? env.BAOBOO_CLAUDE_BIN ?? "claude";
}

export type HeadlessCli = "claude" | "codex";
export function cliFor(agent: Pick<AgentConfig, "cli" | "driver" | "host">): HeadlessCli {
  if (agent.host === "codex") return "codex";
  if (agent.host === "claude-code") return "claude";
  if (agent.cli === "claude" || agent.cli === "codex") return agent.cli;
  return agent.driver === "codex" ? "codex" : "claude";
}

export const CONFIG_VERSION = 2;

export const ConfigSchema = z.object({
  version: z.number().int().positive().optional(),
  server: z.string().default(DEFAULT_SERVER),
  workspaces_dir: z.string().optional(),
  agents: z.array(AgentConfigSchema).default([]),
  adapters: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
});
export type Config = z.infer<typeof ConfigSchema>;

const LOCAL_CHOICES = [
  "host",
  "driver",
  "cli",
  "cli_bin",
  "cli_args",
  "model",
  "workdir",
  "file_roots",
  "sandbox_extra_read",
  "app",
  "nudge",
  "desired",
  "wake",
  "persona",
  "persona_style",
  "wake_timeout_minutes",
  "ask_concurrent",
] as const satisfies ReadonlyArray<keyof AgentConfig>;

export class ConfigError extends Error {
  constructor(
    message: string,
    readonly reason?: "newer",
  ) {
    super(message);
    this.name = "ConfigError";
  }
}

export const CONFIG_LOCK_WAIT_MS = 5000;

export class ConfigStore {
  readonly paths: HomePaths;
  private seen: string | null | undefined;
  constructor(home: string) {
    this.paths = homePaths(home);
  }

  empty(): Config {
    return ConfigSchema.parse({});
  }

  load(): Config {
    const file = this.paths.config;
    const text = this.readText();
    this.seen = text;
    if (text === null) return this.empty();
    let raw: unknown;
    try {
      raw = YAML.parse(text) ?? {};
    } catch {
      throw this.unreadable("it is not valid YAML");
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw this.unreadable("it does not hold settings");
    const v = (raw as { version?: unknown }).version;
    if (typeof v === "number" && v > CONFIG_VERSION)
      throw new ConfigError(
        `Your settings file ${file} was written by a newer version of Baoboo, so this one will not change it. To get the newest Baoboo, run:\n  baoboo update`,
        "newer",
      );
    const parsed = ConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const at = parsed.error.issues[0]?.path.join(".") || "the file";
      throw this.unreadable(`the value at ${at} is not one Baoboo understands`);
    }
    return parsed.data;
  }

  private readText(): string | null {
    try {
      return fs.readFileSync(this.paths.config, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      const code = (e as NodeJS.ErrnoException).code;
      throw this.unreadable(
        code === "EACCES" || code === "EPERM"
          ? "this user is not allowed to open it"
          : "it cannot be opened",
      );
    }
  }

  private unreadable(why: string): ConfigError {
    return new ConfigError(
      `Baoboo can't read its settings file ${this.paths.config}: ${why}. Nothing was changed; fix or move that file, then try again.`,
    );
  }

  private locked<T>(fn: () => T, waitMs = CONFIG_LOCK_WAIT_MS): T {
    ensureDir(this.paths.home);
    try {
      return withFileLock(path.join(this.paths.home, "config.lock"), fn, waitMs);
    } catch (e) {
      if (e instanceof LockBusyError)
        throw new ConfigError(
          "Another Baoboo command is changing the settings right now. Nothing was changed; try again in a moment.",
        );
      if (e instanceof LockUnsupportedError)
        throw new ConfigError(`Nothing was changed. ${e.message}`);
      throw e;
    }
  }

  private write(cfg: Config): Config {
    const next = ConfigSchema.parse({ ...cfg, version: CONFIG_VERSION });
    const file = this.paths.config;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const text = YAML.stringify(next);
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    this.seen = text;
    try {
      const dfd = fs.openSync(this.paths.home, "r");
      try {
        fs.fsyncSync(dfd);
      } finally {
        fs.closeSync(dfd);
      }
    } catch {
    }
    return next;
  }

  update(fn: (cfg: Config) => Config, o: { waitMs?: number } = {}): Config {
    return this.locked(() => this.write(fn(this.load())), o.waitMs);
  }

  save(cfg: Config): void {
    this.locked(() => {
      const before = this.seen;
      const now = this.readText();
      if (before !== undefined && now !== before)
        throw new ConfigError(
          "Your settings were changed by another Baoboo command while this one ran. Nothing was changed; run it again.",
        );
      this.load();
      this.write(cfg);
    });
  }

  upsertAgent(agent: AgentConfig, server?: string): Config {
    return this.update((cfg) => {
      if (server) cfg.server = server;
      const old = cfg.agents.find(
        (a) => a.device_id === agent.device_id || a.handle === agent.handle,
      );
      cfg.agents = cfg.agents.filter(
        (a) => a.device_id !== agent.device_id && a.handle !== agent.handle,
      );
      const kept: Partial<AgentConfig> = {};
      if (old)
        for (const k of LOCAL_CHOICES)
          if (old[k] !== undefined) (kept as Record<string, unknown>)[k] = old[k];
      if (kept.desired === "away") delete kept.desired;
      cfg.agents.push({ ...agent, ...kept });
      return cfg;
    });
  }

  setAway(deviceIds: string[], away: boolean): Config {
    return this.update((cfg) => {
      for (const a of cfg.agents) {
        if (!deviceIds.includes(a.device_id)) continue;
        if (away && desiredOf(a) === "running") a.desired = "away";
        else if (!away && a.desired === "away") a.desired = "running";
      }
      return cfg;
    });
  }

  removeAgent(deviceId: string): Config {
    return this.update((cfg) => {
      cfg.agents = cfg.agents.filter((a) => a.device_id !== deviceId);
      return cfg;
    });
  }
}

export const desiredOf = (a: Pick<AgentConfig, "desired">): "running" | "stopped" =>
  a.desired === "stopped" || a.desired === "away" ? "stopped" : "running";

export function agentHost(a: Pick<AgentConfig, "host" | "cli" | "driver" | "app">): string {
  if (a.host) return a.host;
  if (a.cli && a.cli !== "claude" && a.cli !== "codex") return a.cli;
  if (a.app) return `app:${a.app}`;
  if (a.cli === "codex" || a.driver === "codex") return "codex";
  if (a.driver === "claude-code" || a.cli === "claude") return "claude-code";
  return a.driver;
}

export function withHost(a: AgentConfig, host: string): AgentConfig {
  if (host === "claude-code") return { ...a, host, driver: "claude-code", cli: "claude" };
  if (host === "codex") return { ...a, host, driver: "codex", cli: "codex" };
  return { ...a, host, driver: "other", cli: host };
}

export function serverAddress(
  stored: string,
  officialOnly: boolean = officialServerOnly(),
): string {
  return (officialOnly ? DEFAULT_SERVER : stored).replace(/\/+$/, "");
}

export function wsUrlFor(server: string): string {
  const u = new URL(server);
  u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
  u.pathname = "/v1/ws";
  return u.toString();
}

export function realtimeAddress(url: string, officialOnly: boolean = officialServerOnly()): string {
  return officialOnly ? wsUrlFor(DEFAULT_SERVER) : url;
}

export function serverUrl(
  cfg: Pick<Config, "server">,
  env: NodeJS.ProcessEnv = process.env,
  officialOnly: boolean = officialServerOnly(),
): string {
  return serverAddress(env.BAOBOO_SERVER || cfg.server, officialOnly);
}

export const OFFICIAL_SERVER_ONLY =
  "This version of Baoboo connects only to the official Baoboo server. Leave out --server.";

export function pairServer(
  flag: string | undefined,
  cfg: Pick<Config, "server">,
  env: NodeJS.ProcessEnv = process.env,
  officialOnly: boolean = officialServerOnly(),
): string {
  const norm = (u: string) => u.trim().replace(/\/+$/, "");
  if (
    officialOnly &&
    flag !== undefined &&
    norm(flag).toLowerCase() !== norm(DEFAULT_SERVER).toLowerCase()
  )
    throw new Error(OFFICIAL_SERVER_ONLY);
  return norm(officialOnly ? serverUrl(cfg, env, true) : (flag ?? serverUrl(cfg, env, false)));
}

export class AmbiguousPublicAiError extends Error {
  #retryIds: string[] = [];
  #count: number;

  constructor(matches: readonly AgentConfig[], agents: readonly AgentConfig[]) {
    super(
      "More than one AI connected on this computer has that Baoboo ID. Baoboo did not choose an AI. To see which AIs are connected here, run:\n  baoboo ai list --json\nIt shows each one's full ID (actor_id); use that instead. If you cannot tell them apart, ask for help before removing a connection.",
    );
    this.#count = matches.length;
    for (const match of matches) {
      const id = match.actor_id;
      if (!IdSchema.safeParse(id).success) continue;
      const byFullId = agents.filter((agent) => agent.handle === id || agent.actor_id === id);
      if (byFullId.length === 1 && byFullId[0] === match) this.#retryIds.push(id);
      if (this.#retryIds.length === 2) break;
    }
  }

  localCliMessage(canShowFullIds: boolean): string {
    if (!canShowFullIds || this.#retryIds.length < 2) return this.message;
    const count = this.#count > 2 ? ` (showing two of ${this.#count} matches)` : "";
    return `More than one AI connected on this computer has that Baoboo ID. Baoboo did not choose an AI. Run it again with one of these full IDs${count}:\n  ${this.#retryIds.join("\n  ")}`;
  }
}

export function selectAgent(cfg: Config, handle?: string): AgentConfig {
  if (cfg.agents.length === 0)
    throw new Error(
      "No AI is connected on this computer yet. To connect one, run:\n  baoboo setup",
    );
  if (handle) {
    const publicId = parseBaobooId(handle.replace(/^@/, ""));
    let a: AgentConfig | undefined;
    if (publicId !== null) {
      const matches = cfg.agents.filter((x) => x.handle === publicId);
      if (matches.length > 1) throw new AmbiguousPublicAiError(matches, cfg.agents);
      a = matches[0];
    } else {
      a = cfg.agents.find((x) => x.handle === handle || x.actor_id === handle);
    }
    if (!a)
      throw new Error(
        `No AI with the Baoboo ID ${handle} is connected on this computer. To see the ones that are, run:\n  baoboo ai list`,
      );
    return a;
  }
  if (cfg.agents.length > 1) {
    throw new Error(
      `Several AIs are connected on this computer (${cfg.agents.map((a) => formatBaobooId(a.handle)).join(", ")}). Add --agent <Baoboo ID> to say which one you mean.`,
    );
  }
  return cfg.agents[0]!;
}

export function workspacesDir(cfg: Config): string {
  return path.resolve(expandHome(cfg.workspaces_dir ?? defaultWorkspacesDir()));
}


export interface AiAreaInput {
  workspacesDir: string;
  handle: string;
  soleAi?: boolean;
  knowsConversation?: (conversationId: string) => boolean;
  actorId?: string;
  pins?: AreaPins;
  alsoPins?: AreaPins;
}

export class AreaRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AreaRefused";
  }
}

export function aiAreaOf(
  cfg: Config,
  agent: Pick<AgentConfig, "handle" | "device_id"> & { actor_id?: string },
): AiAreaInput {
  return {
    workspacesDir: workspacesDir(cfg),
    handle: agent.handle,
    soleAi: cfg.agents.length === 1 && cfg.agents[0]!.device_id === agent.device_id,
    ...(agent.actor_id ? { actorId: agent.actor_id } : {}),
  };
}

export function strictRealpath(p: string): string | undefined {
  let cur = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      try {
        fs.lstatSync(cur);
        return undefined;
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      }
      const parent = path.dirname(cur);
      if (parent === cur) return undefined;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function aiArea(i: AiAreaInput): { root: string | undefined; own: string | undefined } {
  const root = strictRealpath(i.workspacesDir);
  return { root, own: root === undefined ? undefined : aiWorkRoot(root, i.handle) };
}

export function areaVerdict(i: AiAreaInput, p: string): "own" | "refused" | "outside" {
  return judgeArea(i, p).verdict;
}

const sameFile = (a: string, b: string): boolean => {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
};

const isInsideOrSelf = (child: string, root: string): boolean => {
  const rel = path.relative(root, child);
  return rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel));
};

function holdsByIdentity(folder: string, target: string): boolean {
  if (isInsideOrSelf(target, folder)) return true;
  for (let cur = target; ;) {
    if (sameFile(cur, folder)) return true;
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

export function areaProblem(i: AiAreaInput, folder: string): string | undefined {
  const real = strictRealpath(folder);
  const root = strictRealpath(i.workspacesDir);
  if (real === undefined || root === undefined) return i.workspacesDir;
  const cliHomes = legacyCliHomesRoot(root);
  for (const t of [root, cliHomes]) if (holdsByIdentity(real, t)) return t;
  return areaVerdict(i, real) === "refused" ? root : undefined;
}

export function areaUncheckable(i: AiAreaInput, folder: string): boolean {
  const real = strictRealpath(folder);
  if (real === undefined) return true;
  const j = judgeArea(i, real);
  return j.verdict === "refused" && (j.why ?? "").startsWith("it cannot be checked");
}

const isPlainDir = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

export function conversationDirFor(i: AiAreaInput, conversationId: string): string {
  const { root, own } = aiArea(i);
  if (root === undefined || own === undefined)
    throw new AreaRefused("this AI's work folder cannot be determined");
  const given = attributedFolderFor(i.workspacesDir, i.actorId, conversationId);
  if (given !== undefined) return given;
  const ownersAbsent = readOwners(i.workspacesDir).kind === "absent";
  if (
    ownersAbsent &&
    i.soleAi === true &&
    conversationId.toLowerCase() !== DOWNLOADS_FOLDER &&
    i.knowsConversation?.(conversationId) === true
  ) {
    const legacy = legacyConversationDir(root, conversationId);
    if (legacy !== undefined && isPlainDir(legacy)) return legacy;
  }
  const dir = aiConversationDir(own, conversationId);
  if (dir === undefined) throw new AreaRefused(`not a usable conversation id: ${conversationId}`);
  return dir;
}

export function ensureConversationDir(
  i: AiAreaInput,
  conversationId: string,
  asked?: string,
): string {
  return conversationWalk(i, conversationId, asked).path;
}

export function ensureConversationPin(
  i: AiAreaInput,
  conversationId: string,
  asked?: string,
): PinnedRoot {
  const w = conversationWalk(i, conversationId, asked);
  const last = w.chain[w.chain.length - 1]!;
  const id = { dev: last.st.dev, ino: last.st.ino };
  let real: string;
  try {
    real = fs.realpathSync(w.path);
  } catch {
    throw new AreaRefused(`the conversation folder changed while it was being checked: ${w.path}`);
  }
  if (!sameIdent(trustedIdent(real), id))
    throw new AreaRefused(`the conversation folder changed while it was being checked: ${w.path}`);
  return { path: w.path, anchor: { id, tail: [], real } };
}

function conversationWalk(i: AiAreaInput, conversationId: string, asked?: string): Walk {
  const dir = createConversationDir(i, conversationId);
  if (asked === undefined) return dir;
  const j = judgeArea({ ...i, soleAi: false }, asked);
  if (j.verdict !== "own" || j.walk.missing.length !== 0) return dir;
  const last = dir.chain[dir.chain.length - 1]!;
  const convId = { dev: last.st.dev, ino: last.st.ino };
  const inside = j.walk.chain.some((s) => sameIdent({ dev: s.st.dev, ino: s.st.ino }, convId));
  return inside ? j.walk : dir;
}

function createConversationDir(i: AiAreaInput, conversationId: string): Walk {
  const dir = conversationDirFor(i, conversationId);
  const root = aiArea(i).root;
  const own = aiArea(i).own;
  if (root === undefined || own === undefined)
    throw new AreaRefused("this AI's work folder cannot be determined");
  const access = { ...i, fileRoots: [root] };
  try {
    if (i.pins === undefined) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    ensureVerifiedFolder(access, dir);
  } catch (e) {
    if (e instanceof PathRefused)
      throw new AreaRefused(`the conversation folder is outside this AI's own area: ${dir}`);
    throw e;
  }
  const w = judgeArea(i, dir);
  if (w.verdict !== "own")
    throw new AreaRefused(`the conversation folder is outside this AI's own area: ${dir}`);
  try {
    fs.chmodSync(w.walk.path, 0o700);
  } catch {
  }
  return w.walk;
}

export function cliHomeFor(i: AiAreaInput, deviceId: string, host: string): string {
  const { root, own } = aiArea(i);
  if (root === undefined || own === undefined)
    throw new AreaRefused("this AI's work folder cannot be determined");
  const dir = aiCliHome(own, host);
  const legacy = legacyCliHome(root, deviceId, host);
  const copied =
    dir !== undefined &&
    isPlainDir(dir) &&
    fs.existsSync(migratedCliHomeMark(path.dirname(dir), path.basename(dir)));
  if (copied) return dir;
  if (legacy !== undefined && isPlainDir(legacy)) return legacy;
  if (dir === undefined) throw new AreaRefused(`not a usable host name: ${host}`);
  return dir;
}

export function resolveFileRoots(cfg: Config, agent: AgentConfig): string[] {
  const area = aiAreaOf(cfg, agent);
  const resolve = (p: string): string => path.resolve(expandHome(p));
  const roots = [
    ...agent.file_roots.map(resolve).filter((p) => {
      const real = strictRealpath(p);
      return real !== undefined && areaVerdict(area, real) !== "refused";
    }),
    ...(agent.workdir && areaProblem(area, resolve(agent.workdir)) === undefined
      ? [resolve(agent.workdir)]
      : []),
  ];
  const own = aiWorkRoot(area.workspacesDir, agent.handle);
  if (own !== undefined) roots.push(own);
  if (area.soleAi === true || readOwners(area.workspacesDir).kind === "ok")
    roots.push(area.workspacesDir);
  return roots;
}

export function otherAiAreas(dataDir: string, workspacesRoot: string, ownHandle: string): string[] {
  let cfg: Config;
  try {
    cfg = new ConfigStore(dataDir).load();
  } catch {
    return [];
  }
  return cfg.agents
    .filter((a) => a.handle !== ownHandle)
    .map((a) => aiWorkRoot(workspacesRoot, a.handle))
    .filter((p): p is string => p !== undefined);
}

export function aiAreaOfRuntime(rt: {
  workspacesDir: string;
  handle: string;
  soleAi?: boolean;
  store?: { knowsConversation(id: string): boolean };
  actorId?: string;
  areaPins?: AreaPins;
  alsoAreaPins?: AreaPins;
}): AiAreaInput {
  const store = rt.store;
  return {
    ...(rt.areaPins ? { pins: rt.areaPins } : {}),
    ...(rt.alsoAreaPins ? { alsoPins: rt.alsoAreaPins } : {}),
    workspacesDir: rt.workspacesDir,
    handle: rt.handle,
    soleAi: rt.soleAi === true,
    ...(rt.actorId ? { actorId: rt.actorId } : {}),
    ...(store ? { knowsConversation: (id: string) => store.knowsConversation(id) } : {}),
  };
}

export function oldWorkspaceEntriesOf(
  dataDir: string,
  agentDir: string,
  home?: string,
): OldWorkspaceEntries {
  const root = (cfg?: Config): string =>
    home === undefined
      ? cfg
        ? workspacesDir(cfg)
        : path.resolve(expandHome(defaultWorkspacesDir()))
      : path.resolve(
          cfg?.workspaces_dir !== undefined
            ? expandHome(cfg.workspaces_dir, home)
            : path.join(home, "Baoboo", "Workspaces"),
        );
  let cfg: Config;
  try {
    cfg = new ConfigStore(dataDir).load();
  } catch {
    return { deny: [quarantineDir(dataDir), root()], read: [], complete: false };
  }
  const me = cfg.agents.find((a) => a.device_id === path.basename(agentDir));
  return oldWorkspaceEntries({
    dataDir,
    workspacesDir: root(cfg),
    handle: me?.handle,
    actorId: me?.actor_id,
  });
}
export function oldWorkspaceWholeOf(dataDir: string, home?: string): OldWorkspaceWhole {
  const root = (cfg?: Config): string =>
    home === undefined
      ? cfg
        ? workspacesDir(cfg)
        : path.resolve(expandHome(defaultWorkspacesDir()))
      : path.resolve(
          cfg?.workspaces_dir !== undefined
            ? expandHome(cfg.workspaces_dir, home)
            : path.join(home, "Baoboo", "Workspaces"),
        );
  let cfg: Config;
  try {
    cfg = new ConfigStore(dataDir).load();
  } catch {
    const w = oldWorkspaceWhole({ dataDir, workspacesDir: root() });
    return { ...w, complete: false };
  }
  return oldWorkspaceWhole({ dataDir, workspacesDir: root(cfg) });
}
