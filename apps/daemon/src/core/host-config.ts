// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { expandHome, hostContext } from "./host-paths.js";

export const HOST_CONFIG_KEYS = [
  "claudeCode",
  "claudeDesktop",
  "codex",
  "cursor",
  "windsurf",
  "vscode",
  "zed",
  "cline",
  "junie",
  "lmstudio",
  "warp",
  "codebuddy",
  "jan",
  "zcode",
  "kimi",
  "antigravity",
  "gemini",
  "opencode",
  "qwen",
] as const;
export type HostConfigKey = (typeof HOST_CONFIG_KEYS)[number];

interface Relocation {
  variable: string;
  file: (dir: string) => string;
  tilde: boolean;
  mustExist?: boolean;
}

interface Rule {
  template: string;
  linux?: string;
  relocation?: Relocation;
  measured: boolean;
  unmeasuredVars?: readonly string[];
}

const RULES: Record<HostConfigKey, Rule> = {
  claudeCode: {
    template: "~/.claude.json",
    relocation: {
      variable: "CLAUDE_CONFIG_DIR",
      file: (d) => path.join(d, ".claude.json"),
      tilde: false,
    },
    measured: true,
  },
  claudeDesktop: {
    template: "~/Library/Application Support/Claude/claude_desktop_config.json",
    linux: "~/.config/Claude/claude_desktop_config.json",
    measured: false,
  },
  codex: {
    template: "~/.codex/config.toml",
    relocation: {
      variable: "CODEX_HOME",
      file: (d) => path.join(d, "config.toml"),
      tilde: false,
      mustExist: true,
    },
    measured: true,
  },
  cursor: { template: "~/.cursor/mcp.json", measured: false },
  windsurf: { template: "~/.codeium/windsurf/mcp_config.json", measured: false },
  vscode: {
    template: "~/Library/Application Support/Code/User/mcp.json",
    linux: "~/.config/Code/User/mcp.json",
    measured: false,
    unmeasuredVars: ["VSCODE_PORTABLE"],
  },
  zed: {
    template: "~/.config/zed/settings.json",
    measured: false,
    unmeasuredVars: ["XDG_CONFIG_HOME"],
  },
  cline: {
    template: "~/.cline/data/settings/cline_mcp_settings.json",
    measured: false,
    unmeasuredVars: ["CLINE_MCP_SETTINGS_PATH"],
  },
  junie: { template: "~/.junie/mcp/mcp.json", measured: false },
  lmstudio: { template: "~/.lmstudio/mcp.json", measured: false },
  warp: { template: "~/.warp/.mcp.json", measured: false },
  codebuddy: { template: "~/.codebuddy/.mcp.json", measured: false },
  jan: {
    template: "~/Library/Application Support/Jan/data/mcp_config.json",
    linux: "~/.local/share/Jan/data/mcp_config.json",
    measured: false,
  },
  zcode: { template: "~/.zcode/cli/config.json", measured: false },
  kimi: { template: "~/.kimi-code/mcp.json", measured: false, unmeasuredVars: ["KIMI_CODE_HOME"] },
  antigravity: { template: "~/.gemini/config/mcp_config.json", measured: false },
  gemini: {
    template: "~/.gemini/settings.json",
    relocation: {
      variable: "GEMINI_CLI_HOME",
      file: (d) => path.join(d, ".gemini", "settings.json"),
      tilde: false,
    },
    measured: true,
  },
  opencode: {
    template: "~/.config/opencode/opencode.json",
    relocation: {
      variable: "XDG_CONFIG_HOME",
      file: (d) => path.join(d, "opencode", "opencode.json"),
      tilde: false,
    },
    measured: true,
  },
  qwen: {
    template: "~/.qwen/settings.json",
    relocation: { variable: "QWEN_HOME", file: (d) => path.join(d, "settings.json"), tilde: true },
    measured: true,
  },
};

export const HOST_CONFIG_VARS: readonly string[] = [
  ...new Set(
    Object.values(RULES).flatMap((r) => [
      ...(r.relocation ? [r.relocation.variable] : []),
      ...(r.unmeasuredVars ?? []),
    ]),
  ),
];

export interface HostLocation {
  key: HostConfigKey;
  file: string;
  dir?: string;
  via: "default" | "env" | "flag";
  variable?: string;
  measured: boolean;
  uncertain?: string[];
}

export interface LocateInput {
  env?: NodeJS.ProcessEnv;
  home?: string;
  cwd?: string;
  platform?: NodeJS.Platform;
  configDir?: string;
}

const nonEmpty = (v: string | undefined): string | undefined => (v && v.length > 0 ? v : undefined);

export function locateHostConfig(key: HostConfigKey, o: LocateInput = {}): HostLocation {
  const rule = RULES[key];
  const env = o.env ?? hostContext().env;
  const home = o.home ?? hostContext().home;
  const cwd = o.cwd ?? process.cwd();
  const rel = rule.relocation;
  if (o.configDir !== undefined && !rel)
    throw new Error(
      "This app keeps its settings in one place only, so --config-dir does not work with it. Run the command again without --config-dir.",
    );
  const raw = o.configDir ?? (rel ? nonEmpty(env[rel.variable]) : undefined);
  if (rel && raw !== undefined) {
    const value = rel.tilde || o.configDir !== undefined ? expandHome(raw, home) : raw;
    const dir = path.resolve(cwd, value);
    return {
      key,
      file: rel.file(dir),
      dir,
      via: o.configDir !== undefined ? "flag" : "env",
      variable: rel.variable,
      measured: rule.measured,
    };
  }
  const uncertain = (rule.unmeasuredVars ?? []).filter((v) => nonEmpty(env[v]) !== undefined);
  return {
    key,
    file: expandHome(
      (o.platform ?? process.platform) === "linux" ? (rule.linux ?? rule.template) : rule.template,
      home,
    ),
    via: "default",
    ...(rel ? { variable: rel.variable } : {}),
    measured: rule.measured,
    ...(uncertain.length ? { uncertain } : {}),
  };
}

export const defaultHostConfig = (key: HostConfigKey, home?: string): HostLocation =>
  locateHostConfig(key, { env: {}, ...(home !== undefined ? { home } : {}) });

export const relocationMustExist = (key: HostConfigKey): boolean =>
  !!RULES[key].relocation?.mustExist;

export const relocationVariable = (key: HostConfigKey): string | undefined =>
  RULES[key].relocation?.variable;

export const isHostConfigKey = (x: unknown): x is HostConfigKey =>
  typeof x === "string" && (HOST_CONFIG_KEYS as readonly string[]).includes(x);

export const sameLocation = (a: HostLocation, b: HostLocation): boolean =>
  a.key === b.key && canonicalPath(a.file) === canonicalPath(b.file);

export function canonicalPath(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}


export function claudeConfigDir(
  env: NodeJS.ProcessEnv = hostContext().env,
  home: string = hostContext().home,
): string {
  const l = locateHostConfig("claudeCode", { env, home });
  return l.dir ?? path.join(path.dirname(l.file), ".claude");
}

export function sessionClaudeEnv(
  base: NodeJS.ProcessEnv,
  hostDir: string | undefined,
  home: string = hostContext().home,
): NodeJS.ProcessEnv {
  if (!hostDir || canonicalPath(hostDir) === canonicalPath(claudeConfigDir(base, home)))
    return base;
  const env = { ...base };
  if (movedClaudeDir(hostDir, home)) env.CLAUDE_CONFIG_DIR = hostDir;
  else delete env.CLAUDE_CONFIG_DIR;
  return env;
}

export const movedClaudeDir = (
  hostDir: string | undefined,
  home: string = hostContext().home,
): string | undefined =>
  hostDir && canonicalPath(hostDir) !== canonicalPath(claudeConfigDir({}, home))
    ? hostDir
    : undefined;

export function codexHomeDir(
  env: NodeJS.ProcessEnv = hostContext().env,
  home: string = hostContext().home,
): string {
  return path.dirname(locateHostConfig("codex", { env, home }).file);
}

export const claudeStateFile = (
  env: NodeJS.ProcessEnv = hostContext().env,
  home: string = hostContext().home,
): string => locateHostConfig("claudeCode", { env, home }).file;

export function realHostConfigPlaces(env: NodeJS.ProcessEnv, home: string): string[] {
  const out = new Set<string>();
  for (const k of HOST_CONFIG_KEYS) {
    const l = locateHostConfig(k, { env, home, cwd: home });
    out.add(l.dir ?? l.file);
    out.add(defaultHostConfig(k, home).file);
  }
  for (const v of HOST_CONFIG_VARS) {
    const x = nonEmpty(env[v]);
    if (x) out.add(path.resolve(home, expandHome(x, home)));
  }
  return [...out];
}

export function relocatedHostStateFolders(
  env: NodeJS.ProcessEnv = hostContext().env,
  home: string = hostContext().home,
): string[] {
  const out = new Set<string>();
  for (const k of ["claudeCode", "codex", "gemini", "qwen"] as const) {
    const l = locateHostConfig(k, { env, home });
    if (l.via === "default") continue;
    out.add(k === "claudeCode" || k === "codex" ? l.dir! : path.dirname(l.file));
    if (k === "claudeCode") out.add(l.file);
  }
  return [...out];
}

export type DirSource = string | (() => string);
export const dirNow = (d: DirSource): string => (typeof d === "function" ? d() : d);
