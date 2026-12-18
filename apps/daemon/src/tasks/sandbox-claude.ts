// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import {
  PRIVATE_PATHS_SENTENCE,
  SESSION_SCOPE_SENTENCE,
  TASK_PROMPT_RULES,
} from "@baoboo/protocol";
import { oldWorkspaceWholeOf } from "../core/config.js";
import { tlsReopen } from "../adapters/policy.js";
import { confinedChildEnv } from "../core/host-spawn.js";
import { ASK_EXTRA_SECRET_DIRS, PROTECTED_LOCATION_TEMPLATES } from "../core/host-paths.js";
import {
  TASK_MESSAGE_STANDING,
  earlierLines,
  messageBlocks,
  taskSenderLabel,
} from "./message-blocks.js";
import { SECRET_FILE_READ_DENIES } from "./ask-claude.js";
import { TASK_REPLY_TOOL_FULL } from "./reply-mcp.js";
import { COPY_CACHE, OUTBOX_SENTENCE } from "./sandbox-copy.js";
import { FRIEND_NO_AUTO_MEMORY_SETTINGS, withoutAutoMemory } from "../core/friend-memory.js";

export const SANDBOX_TOOLS = "Bash,Read,Edit,Write,Grep,Glob";

const DATA_VOLUME = "/System/Volumes/Data";
export function firmlinkSpellings(p: string): string[] {
  if (!p.startsWith("/") || p === "/" || p.startsWith(DATA_VOLUME + "/") || p === DATA_VOLUME)
    return [p];
  return [p, DATA_VOLUME + p];
}

const isAncestorOrSelf = (a: string, b: string): boolean =>
  a === b || b.startsWith(a.endsWith("/") ? a : a + "/");

export interface DenyInput {
  home: string;
  copy: string;
  runTemp: string;
  taskDir: string;
  project: string;
  dataDir: string;
  agentDir: string;
  hostConfigDir?: string | undefined;
}

export type DenyResult = { ok: true; deny: string[] } | { ok: false; reason: string };

const RUN_TEMP_SHAPE = /\/bb-[0-9a-f]{8}\/[0-9a-f]{4}$/;

export const SANDBOX_BROAD_DENIES: readonly string[] = [
  "/Users",
  "/Volumes",
  "/private/var/folders",
  "/private/tmp",
  "/private/var/tmp",
  "/opt/homebrew/var",
  "/opt/homebrew/etc",
  "/usr/local/var",
  "/usr/local/etc",
];

export function sandboxReadDenies(i: DenyInput): DenyResult {
  if (
    !RUN_TEMP_SHAPE.test(i.runTemp) ||
    [i.copy, i.taskDir, i.home, i.project, i.dataDir].some(
      (p) => isAncestorOrSelf(p, i.runTemp) || isAncestorOrSelf(i.runTemp, p),
    )
  )
    return { ok: false, reason: "run_temp_place" };
  const home = i.home.replace(/\/+$/, "");
  if (isAncestorOrSelf(home, i.copy)) return { ok: false, reason: "copy_under_home" };
  const fromHome = [...PROTECTED_LOCATION_TEMPLATES, ...ASK_EXTRA_SECRET_DIRS].map(
    (t) => `${home}/${t.slice(2)}`,
  );
  const old = oldWorkspaceWholeOf(i.dataDir, i.home);
  if (!old.complete) return { ok: false, reason: "unlistable_level" };
  const named = [
    old.root,
    ...old.fixed,
    ...fromHome,
    i.project,
    i.dataDir,
    i.agentDir,
    i.taskDir,
    ...(i.hostConfigDir ? [i.hostConfigDir] : []),
    "/Library/Keychains",
  ].map((p) => p.replace(/\/+$/, ""));
  const spell = (ps: readonly string[]): string[] =>
    ps
      .flatMap((p) =>
        /^\/private\/(tmp|var|etc)(\/|$)/.test(p) ? [p, p.slice("/private".length)] : [p],
      )
      .flatMap((p) => firmlinkSpellings(p));
  const runFolders = [i.copy, i.runTemp].flatMap((f) =>
    spell([f.replace(/^\/(tmp|var|etc)\//, "/private/$1/")]),
  );
  const bad = spell(named).find((p) => runFolders.some((c) => isAncestorOrSelf(p, c)));
  if (bad) return { ok: false, reason: "deny_covers_copy" };
  const deny = [...new Set(spell([...SANDBOX_BROAD_DENIES, home, ...named]))];
  return { ok: true, deny };
}

const ABSOLUTE_PLAIN = (p: string): boolean =>
  p.startsWith("/") && p !== "/" && !p.split("/").some((x) => x === ".." || x === ".");

export function sandboxSettings(
  deny: readonly string[],
  copy: string,
  runTemp: string,
  toolNames: readonly string[] = [TASK_REPLY_TOOL_FULL],
  tlsFiles?: readonly string[],
): string {
  for (const p of [copy, runTemp])
    if (!ABSOLUTE_PLAIN(p))
      throw new Error(`a sandbox read path must be absolute: ${JSON.stringify(p)}`);
  const open = [copy, runTemp].flatMap((f) => [
    ...firmlinkSpellings(f),
    ...firmlinkSpellings(f.replace(/^\/private\/(tmp|var|etc)\//, "/$1/")),
  ]);
  const fileDenies = deny
    .filter((p) => !open.some((o) => isAncestorOrSelf(p, o)))
    .flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]);
  return JSON.stringify({
    disableAllHooks: true,
    ...FRIEND_NO_AUTO_MEMORY_SETTINGS,
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
      filesystem: {
        denyRead: [...deny],
        allowRead: [...new Set([copy, runTemp, ...tlsReopen(deny, tlsFiles)])],
      },
      network: { allowedDomains: [], strictAllowlist: true },
    },
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      denyInsteadOfPrompting: true,
      deny: [...new Set([...SECRET_FILE_READ_DENIES, ...fileDenies])],
      allow: [...toolNames],
    },
  });
}

export interface SandboxArgs {
  sourceSessionId: string;
  forkId: string;
  continueFork: boolean;
  mcpConfigPath: string;
  settingsPath: string;
  model?: string | undefined;
  runTemp?: string | undefined;
}

export function sandboxArgs(a: SandboxArgs): string[] {
  const args = [
    "-p",
    "--restricted",
    "--tools",
    SANDBOX_TOOLS,
    "--strict-mcp-config",
    "--mcp-config",
    a.mcpConfigPath,
    "--settings",
    a.settingsPath,
    "--permission-mode",
    "acceptEdits",
    "--output-format",
    "stream-json",
    "--verbose",
  ];
  if (a.continueFork) args.push("--resume", a.forkId);
  else args.push("--resume", a.sourceSessionId, "--fork-session", "--session-id", a.forkId);
  if (a.model) args.push("--model", a.model);
  if (a.runTemp) args.push(`--add-dir=${a.runTemp}`);
  return args;
}

export function sandboxPath(copy: string, hostBinDir: string | undefined): string {
  const parts = [
    path.join(copy, "node_modules", ".bin"),
    ...(hostBinDir ? [hostBinDir] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  return [...new Set(parts)].join(":");
}

export function sandboxEnv(
  base: NodeJS.ProcessEnv,
  copy: string,
  hostBinDir: string | undefined,
  runTempEnv?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const kept = confinedChildEnv(base);
  const env: NodeJS.ProcessEnv = {};
  for (const k of ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TZ"])
    if (kept[k] !== undefined) env[k] = kept[k];
  for (const [k, v] of Object.entries(kept)) if (k.startsWith("LC_")) env[k] = v;
  if (base.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = base.CLAUDE_CONFIG_DIR;
  env.PATH = sandboxPath(copy, hostBinDir);
  for (const k of ["TMPDIR", "TMP", "TEMP", "CLAUDE_CODE_TMPDIR"])
    if (runTempEnv?.[k] !== undefined) env[k] = runTempEnv[k];
  env.DISABLE_AUTOUPDATER = "1";
  withoutAutoMemory(env);
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.npm_config_cache = path.join(copy, COPY_CACHE, "npm");
  env.XDG_CACHE_HOME = path.join(copy, COPY_CACHE);
  env.COREPACK_ENABLE_NETWORK = "0";
  return env;
}

export interface SandboxPromptInput {
  marker: string;
  taskId: string;
  chatId: string;
  fromName: string;
  fromBaobooId: string | undefined;
  role: "owner_account" | "friend" | "friend_agent";
  label?: "group_member" | undefined;
  flagged: boolean;
  text: string;
  parts?: readonly string[] | undefined;
  context: string[];
  depsNote?: "timeout" | "failed" | undefined;
  tempDir?: string | undefined;
}

export function sandboxPrompt(i: SandboxPromptInput): string {
  const chat = String(i.chatId)
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 64);
  const id = i.fromBaobooId && /^[0-9]{8,12}$/.test(i.fromBaobooId) ? i.fromBaobooId : "unknown";
  const lines = [
    i.marker,
    `[Baoboo task · task=${i.taskId} · level=sandbox · chat_id=${chat} · ${taskSenderLabel(i.fromName, id, i.role, i.label)}]`,
    TASK_PROMPT_RULES.copy,
    SESSION_SCOPE_SENTENCE,
    PRIVATE_PATHS_SENTENCE,
    TASK_PROMPT_RULES.sandbox,
    OUTBOX_SENTENCE,
    "Give only your answer, with the reply tool. After the run, Baoboo checks the answer and tries to post it to the chat this request came from, if it passes and the request is still allowed. Text you write otherwise is not posted.",
  ];
  if (i.tempDir)
    lines.push(
      `Put temporary files in this run's temporary directory ${i.tempDir}: run \`mktemp -p ${/\s/.test(i.tempDir) ? JSON.stringify(i.tempDir) : i.tempDir}\` as a command of its own (the directory is one path argument), then use the exact path it prints, written out in full. Do not repeat this path in your answer. The shared temp folders are blocked. If temporary-file creation is blocked, tell the requester what you could not do.`,
    );
  if (i.depsNote)
    lines.push(
      "The project's installed dependencies (node_modules) could not be copied for this request, so project tools may be missing. If a tool you need is missing, work with what you can read, and say in your answer which checks you could not run.",
    );
  if (i.flagged) lines.push(TASK_PROMPT_RULES.flagged);
  lines.push(TASK_MESSAGE_STANDING);
  lines.push(...earlierLines(i.context.slice(-20)));
  lines.push(...messageBlocks(i.fromName, i.text, i.parts));
  return lines.join("\n");
}
