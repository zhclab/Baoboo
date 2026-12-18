// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { APPROVE_TOOL_NAME, MCP_SERVER_NAME, mcpToolFullName } from "@baoboo/protocol";
import {
  claudePermissionMode,
  claudeSandboxSettings,
  settingsWithinLimit,
  type ExecPolicy,
} from "./sandbox.js";
import { checkCliArgs } from "../adapters/policy.js";
import type { ParsedRun, TokenUsage } from "./cli-types.js";
import { FRIEND_NO_AUTO_MEMORY_SETTINGS } from "../core/friend-memory.js";

export interface ClaudeSpec {
  model?: string;
  maxTurns?: number;
  extraArgs: string[];
  sessionId: string;
  resume: boolean;
  noPersistence?: boolean;
  mcpConfigPath: string;
  execPolicy: ExecPolicy;
  othersRun?: boolean;
  builtinSandbox: boolean;
  confined: boolean;
  denyPaths: string[];
  extraDenyRules?: readonly string[];
  askSearchTools?: boolean;
  addDirs: string[];
  workdir: string;
  mainShape?: boolean;
  closedRoots?: string[];
  reopen?: string[];
  permissionMode?: string;
  ownerTurnSystem?: string;
}

export function confinedClaudeSettings(s: ClaudeSpec): Record<string, unknown> {
  const sandbox = s.builtinSandbox
    ? claudeSandboxSettings({
        execPolicy: s.execPolicy,
        denyPaths: s.denyPaths,
        workdir: s.workdir,
        allowRead: [...s.addDirs, ...(s.reopen ?? [])],
        ...(s.closedRoots?.length ? { closedRoots: s.closedRoots } : {}),
        ...(s.mainShape ? { mainShape: true } : {}),
        ...(s.extraDenyRules?.length ? { extraDenyRules: s.extraDenyRules } : {}),
      })
    : s.extraDenyRules?.length
      ? { permissions: { deny: [...s.extraDenyRules] } }
      : {};
  if (!s.askSearchTools)
    return { ...sandbox, disableAllHooks: true, ...FRIEND_NO_AUTO_MEMORY_SETTINGS };
  const perms = (sandbox as { permissions?: Record<string, unknown> }).permissions ?? {};
  return {
    ...sandbox,
    permissions: { ...perms, ask: ["Grep", "Glob"] },
    disableAllHooks: true,
    ...FRIEND_NO_AUTO_MEMORY_SETTINGS,
  };
}

export const OTHERS_RUN_TOOLS = "Read,Grep,Glob";

export function buildClaudeArgs(spec: ClaudeSpec): string[] {
  const s: ClaudeSpec = spec.othersRun
    ? {
        ...spec,
        confined: true,
        execPolicy: "readonly",
        permissionMode: undefined,
        ownerTurnSystem: undefined,
      }
    : spec;
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    s.resume ? "--resume" : "--session-id",
    s.sessionId,
    ...(s.noPersistence ? ["--no-session-persistence"] : []),
    "--mcp-config",
    s.mcpConfigPath,
    "--strict-mcp-config",
    "--permission-prompt-tool",
    mcpToolFullName(APPROVE_TOOL_NAME),
    `--allowedTools=mcp__${MCP_SERVER_NAME}__*`,
  ];
  if (s.model) args.push("--model", s.model);
  if (s.maxTurns !== undefined) args.push("--max-turns", String(s.maxTurns));
  if (s.permissionMode && !s.confined) args.push("--permission-mode", s.permissionMode);
  if (s.ownerTurnSystem && !s.confined) args.push("--append-system-prompt", s.ownerTurnSystem);
  if (s.confined) {
    args.push("--permission-mode", claudePermissionMode(s.execPolicy));
    args.push("--setting-sources", "");
    args.push("--settings", settingsWithinLimit(JSON.stringify(confinedClaudeSettings(s))));
    for (const d of s.addDirs) args.push(`--add-dir=${d}`);
  }
  if (s.execPolicy === "readonly") args.push("--tools", OTHERS_RUN_TOOLS);
  args.push(
    ...(spec.othersRun && checkCliArgs(s.extraArgs, { confined: true, extra: [] }) !== undefined
      ? []
      : s.extraArgs),
  );
  return args;
}

export function claudeChildEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of Object.keys(env)) {
    if (
      k === "CLAUDECODE" ||
      k === "CLAUDE_PID" ||
      k.startsWith("CLAUDE_AGENT_SDK_") ||
      /^CLAUDE_CODE_(SESSION|CHILD|HOST|MESSAGING|ENTRYPOINT|EXECPATH)/.test(k)
    ) {
      delete env[k];
    }
  }
  return env;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function findResult(stdout: string): Record<string, unknown> | undefined {
  const text = stdout.trim();
  try {
    const j: unknown = JSON.parse(text);
    if (Array.isArray(j))
      return j.find((e) => (e as { type?: string })?.type === "result") as
        Record<string, unknown> | undefined;
    if (j && typeof j === "object") return j as Record<string, unknown>;
  } catch {
  }
  let found: Record<string, unknown> | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const j = JSON.parse(line) as Record<string, unknown>;
      if (j && j.type === "result") found = j;
    } catch {
    }
  }
  return found;
}

export function parseClaudeOutput(stdout: string): ParsedRun {
  const result = findResult(stdout);
  if (!result) return { failed: true };
  const u = (result.usage ?? {}) as Record<string, unknown>;
  const usage: TokenUsage = {
    input_tokens: num(u.input_tokens),
    output_tokens: num(u.output_tokens),
    cached_input_tokens: num(u.cache_read_input_tokens),
    cache_write_tokens: num(u.cache_creation_input_tokens),
    cost_usd: num(result.total_cost_usd),
  };
  const mu = (result.modelUsage ?? {}) as Record<string, Record<string, unknown>>;
  const model = Object.keys(mu)[0];
  const isError =
    result.is_error === true ||
    (typeof result.subtype === "string" && result.subtype.startsWith("error"));
  return {
    sessionId: typeof result.session_id === "string" ? result.session_id : undefined,
    failed: isError,
    error: isError && typeof result.result === "string" ? result.result.slice(0, 500) : undefined,
    usage,
    ...(model ? { model } : {}),
    ...(model && num(mu[model]?.contextWindow) !== undefined
      ? { context_window_tokens: num(mu[model]?.contextWindow) }
      : {}),
    ...(num(result.num_turns) !== undefined ? { num_turns: num(result.num_turns) } : {}),
    ...(num(result.duration_api_ms) !== undefined ? { api_ms: num(result.duration_api_ms) } : {}),
  };
}

export function isMissingSession(stdout: string, stderr: string): boolean {
  const r = findResult(stdout);
  const plain = stdout
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("{") && !l.trimStart().startsWith("["))
    .join("\n");
  const text = `${r && typeof r.result === "string" ? r.result : ""}\n${plain}`;
  return /no conversation found/i.test(text) || /no conversation found/i.test(stderr);
}
