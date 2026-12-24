// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installHostGuardFromEnv } from "./host-guard.js";
import { bakedTestStateDir } from "./buildflags.js";

export interface HostContext {
  readonly home: string;
  readonly accountHome: string | undefined;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly platform: NodeJS.Platform;
  readonly tmpdir: string;
}

export interface HostContextInput {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  accountHome?: string | undefined;
  tmpdir?: string;
}

export function accountUserName(): string | undefined {
  try {
    return os.userInfo().username || undefined;
  } catch {
    return undefined;
  }
}

function accountHomeOf(): string | undefined {
  try {
    return os.userInfo().homedir || undefined;
  } catch {
    return undefined;
  }
}

export function createHostContext(o: HostContextInput = {}): HostContext {
  const env = o.env ? { ...o.env } : process.env;
  const platform = o.platform ?? process.platform;
  const fromEnv = platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME;
  return {
    home: o.home ?? (fromEnv && fromEnv.length > 0 ? fromEnv : os.homedir()),
    accountHome: "accountHome" in o ? o.accountHome : accountHomeOf(),
    env,
    platform,
    tmpdir: o.tmpdir ?? os.tmpdir(),
  };
}

let current: HostContext | undefined;

export function hostContext(): HostContext {
  if (!current) {
    installHostGuardFromEnv(process.env);
    current = createHostContext();
  }
  return current;
}

export function initHostContext(): HostContext {
  return hostContext();
}

export function setHostContext(ctx: HostContext | undefined): void {
  current = ctx;
}


export const userHome = (ctx: HostContext = hostContext()): string => ctx.home;

export const HOME_PATH_MARKER = "~";

export const accountHome = (ctx: HostContext = hostContext()): string | undefined =>
  ctx.accountHome;

export const baobooHomeIn = (home: string): string => path.join(home, ".baoboo");
export const defaultBaobooHome = (ctx: HostContext = hostContext()): string =>
  baobooHomeIn(ctx.home);

export const defaultWorkspacesDir = (ctx: HostContext = hostContext()): string =>
  path.join(ctx.home, "Baoboo", "Workspaces");

export function expandHome(p: string, home: string = hostContext().home): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) return path.join(home, p.slice(2));
  return p;
}

export function expandTilde(
  p: string,
  home: string,
  plat: NodeJS.Platform = process.platform,
): string {
  if (p.startsWith("~/") || (plat === "win32" && p.startsWith("~\\")))
    return path.join(home, p.slice(2));
  return p;
}

export const tempDir = (ctx: HostContext = hostContext()): string => ctx.tmpdir;

export function makeTempDir(prefix: string, ctx: HostContext = hostContext()): string {
  return fs.mkdtempSync(path.join(ctx.tmpdir, prefix));
}

export function homeOfEnv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const v = platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME;
  return v && v.length > 0 ? v : undefined;
}


const TOOL_STATE = {
  hermes: ["~/.hermes"],
  openclaw: ["~/.openclaw"],
  qwen: ["~/.qwen"],
  cursor: ["~/.cursor"],
  kimi: ["~/.kimi-code"],
  copilot: ["~/.copilot"],
  goose: ["~/.config/goose", "~/.local/share/goose"],
  cline: ["~/.cline"],
  zcode: ["~/.zcode"],
  grok: ["~/.grok"],
  claude: ["~/.claude", "~/.claude.json"],
  gemini: ["~/.gemini"],
  antigravity: ["~/.gemini", "~/Library/Caches/antigravity-cli"],
  antigravity_print: ["~/Library/Caches/antigravity-cli"],
  opencode: ["~/.local/share/opencode", "~/.local/state/opencode", "~/.cache/opencode"],
} as const;
export type ToolStateKey = keyof typeof TOOL_STATE;

export const toolStateDirs = (k: ToolStateKey): string[] => [...TOOL_STATE[k]];

export const KEYCHAIN_DIR = "~/Library/Keychains";

export const SECRET_DIR_TEMPLATES = [
  "~/.ssh",
  "~/.baoboo",
  "~/.aws",
  "~/.gnupg",
  "~/.config/gcloud",
  "~/.kube",
  "~/.docker",
] as const;

export const PROTECTED_LOCATION_TEMPLATES = [
  "~/.claude",
  "~/.codex",
  "~/.gemini",
  KEYCHAIN_DIR,
  ...SECRET_DIR_TEMPLATES,
] as const;

export const ASK_EXTRA_SECRET_DIRS = [
  "~/.azure",
  "~/.config/gh",
  "~/.config/gcloud",
  "~/.netrc",
  "~/.npmrc",
  "~/.pypirc",
  "~/.git-credentials",
  "~/.gitconfig",
  "~/.s3cfg",
  "~/.boto",
  "~/.passwd-s3fs",
  "~/.pgpass",
  "~/.my.cnf",
  "~/.vault-token",
  "~/.terraform.d",
  "~/.config/rclone",
  "~/.databrickscfg",
  "~/.authinfo",
  "~/.authinfo.gpg",
  "~/.m2/settings.xml",
  "~/.gradle/gradle.properties",
] as const;


export const LAUNCHD_LABEL = "com.heybaoboo.baoboo-daemon";
export const SYSTEMD_UNIT = "baoboo.service";

export const launchAgentPlist = (
  home: string = hostContext().home,
  label: string = LAUNCHD_LABEL,
): string => path.join(home, "Library", "LaunchAgents", `${label}.plist`);

export const systemdUserUnit = (
  home: string = hostContext().home,
  env: NodeJS.ProcessEnv = {},
): string =>
  path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "systemd", "user", SYSTEMD_UNIT);


export function stateFolder(
  home: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = hostContext().env,
): string {
  const testPack = bakedTestStateDir();
  if (testPack) return testPack;
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "Baoboo");
  if (platform === "win32")
    return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Baoboo");
  return path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "baoboo");
}

export function outsideAnchorFolder(
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
  ctx: HostContext = hostContext(),
): string | undefined {
  const home = "home" in o ? o.home : ctx.accountHome;
  return home ? stateFolder(home, o.platform ?? ctx.platform, o.env ?? ctx.env) : undefined;
}


export function envGet(
  env: NodeJS.ProcessEnv,
  name: string,
  p: NodeJS.Platform = process.platform,
): string | undefined {
  if (p !== "win32") return env[name];
  const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? undefined : env[k];
}

const hasSep = (bin: string, plat: NodeJS.Platform): boolean =>
  bin.includes("/") || (plat === "win32" && bin.includes("\\"));

export function isRunnableFile(f: string, plat: NodeJS.Platform = process.platform): boolean {
  try {
    if (!fs.statSync(f).isFile()) return false;
    if (plat !== "win32") fs.accessSync(f, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutable(
  bin: string,
  env: NodeJS.ProcessEnv,
  plat: NodeJS.Platform = process.platform,
  exists: (f: string) => boolean = (f) => isRunnableFile(f, plat),
): string | undefined {
  const win = plat === "win32";
  const exts = win
    ? ["", ...(envGet(env, "PATHEXT", plat) ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)]
    : [""];
  const join = win ? path.win32.join : path.join;
  const tryIn = (base: string): string | undefined => {
    for (const e of exts) if (exists(base + e)) return base + e;
    return undefined;
  };
  if (hasSep(bin, plat)) return tryIn(bin);
  const delim = win ? ";" : path.delimiter;
  for (const d of (envGet(env, "PATH", plat) ?? "").split(delim)) {
    if (!d || !(win ? path.win32.isAbsolute(d) : path.isAbsolute(d))) continue;
    const hit = tryIn(join(d, bin));
    if (hit) return hit;
  }
  return undefined;
}

export function claudeHomeFolders(env: NodeJS.ProcessEnv): string[] {
  const home = homeOfEnv(env);
  return home ? [path.join(home, ".local", "bin"), path.join(home, ".claude", "local")] : [];
}

export function onPath(bin: string, env: NodeJS.ProcessEnv): boolean {
  return resolveExecutable(bin, env) !== undefined;
}

export function whichExecutable(bin: string, env: NodeJS.ProcessEnv): string | undefined {
  return resolveExecutable(bin, env);
}


const AI_FOLDER_RE = /^[1-9][0-9]{7,11}$/;
export const aiFolderName = (handle: string): string | undefined =>
  AI_FOLDER_RE.test(handle) ? handle : undefined;
export const isAiFolderName = (name: string): boolean => AI_FOLDER_RE.test(name);

export const probeProjectSettingsDir = (scratchProject: string): string =>
  path.join(scratchProject, ".claude");
export const probePluginManifestDir = (scratchPlugin: string): string =>
  path.join(scratchPlugin, ".claude-plugin");
export const CLI_HOMES_FOLDER = "cli-homes";
export const DOWNLOADS_FOLDER = "_downloads";

const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
export const conversationFolderName = (id: string): string | undefined =>
  SEGMENT_RE.test(id) && !isAiFolderName(id) && id.toLowerCase() !== CLI_HOMES_FOLDER
    ? id
    : undefined;
export const hostFolderName = (host: string): string | undefined =>
  /^[a-z0-9][a-z0-9_-]{0,63}$/.test(host) ? host : undefined;

export function aiWorkRoot(workspacesRoot: string, handle: string): string | undefined {
  const n = aiFolderName(handle);
  return n === undefined ? undefined : path.join(workspacesRoot, n);
}

export function aiConversationDir(aiRoot: string, conversationId: string): string | undefined {
  const n = conversationFolderName(conversationId);
  return n === undefined ? undefined : path.join(aiRoot, n);
}

export function aiCliHome(aiRoot: string, host: string): string | undefined {
  const n = hostFolderName(host);
  return n === undefined ? undefined : path.join(aiRoot, CLI_HOMES_FOLDER, n);
}

export const legacyCliHomesRoot = (workspacesRoot: string): string =>
  path.join(path.dirname(workspacesRoot), "CliHomes");

export function legacyCliHome(
  workspacesRoot: string,
  deviceId: string,
  host: string,
): string | undefined {
  const d = SEGMENT_RE.test(deviceId) ? deviceId : undefined;
  const h = hostFolderName(host);
  return d === undefined || h === undefined
    ? undefined
    : path.join(legacyCliHomesRoot(workspacesRoot), d, h);
}

export function legacyConversationDir(
  workspacesRoot: string,
  conversationId: string,
): string | undefined {
  const n = conversationFolderName(conversationId);
  return n === undefined ? undefined : path.join(workspacesRoot, n);
}

export const HOST_LOGIN_FILES_IN_HOME: readonly string[] = [
  ".codex/auth.json",
  ".claude.json",
  ".claude/.credentials.json",
  ".gemini/oauth_creds.json",
  ".gemini/google_accounts.json",
  ".gemini/mcp-oauth-tokens.json",
  ".qwen/oauth_creds.json",
  ".local/share/opencode/auth.json",
];
export const HOST_LOGIN_FILES_IN_CLI_HOME: readonly string[] = [
  "auth.json",
  ".claude.json",
  ".credentials.json",
  "oauth_creds.json",
];

export const HOST_LOGIN_FILE_GLOBS: readonly string[] = [
  "auth.json",
  ".claude.json",
  ".credentials.json",
  "oauth_creds.json",
  "google_accounts.json",
  "mcp-oauth-tokens*.json",
];
export const TOOL_SECRET_FILE_PATHS: readonly string[] = [".docker/config.json", ".kube/config"];

export const MACOS_PROTECTED_HOME_PLACES = [
  "Desktop",
  "Documents",
  "Downloads",
  "Library/Mobile Documents",
  "Library/CloudStorage",
  "Pictures",
  "Movies",
  "Music",
  "Library",
] as const;

export const MOUNT_BIN = "/sbin/mount";
export const DISKUTIL_BIN = "/usr/sbin/diskutil";
export const PLUTIL_BIN = "/usr/bin/plutil";
