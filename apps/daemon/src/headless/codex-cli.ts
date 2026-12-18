// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { confinedChildEnv } from "../core/host-spawn.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MCP_SERVER_NAME } from "@baoboo/protocol";
import { codexHomeDir } from "../core/host-config.js";
import type { ExecPolicy } from "./sandbox.js";
import { CODEX_FEATURES } from "../tasks/codex-features.js";
import type { ParsedRun, TokenUsage } from "./cli-types.js";

export const MCP_TOKEN_ENV = "BAOBOO_MCP_TOKEN";

export interface CodexSpec {
  model?: string;
  extraArgs: string[];
  threadId?: string;
  cwd: string;
  mcpUrl: string;
  sandbox: "outer" | "own";
  execPolicy: ExecPolicy;
  confined?: boolean;
}

const EXTENSIONS_OFF: readonly string[] = CODEX_FEATURES.flatMap((f) =>
  f.task === "off" ? ["--disable", f.name] : f.task === "on" ? ["--enable", f.name] : [],
);

const toml = (s: string): string => JSON.stringify(s);

export function buildCodexArgs(s: CodexSpec): string[] {
  const overrides = [
    `approval_policy=${toml("never")}`,
    `sandbox_mode=${toml(s.sandbox === "outer" ? "danger-full-access" : s.execPolicy === "allow" ? "workspace-write" : "read-only")}`,
    `mcp_servers.${MCP_SERVER_NAME}.url=${toml(s.mcpUrl)}`,
    `mcp_servers.${MCP_SERVER_NAME}.bearer_token_env_var=${toml(MCP_TOKEN_ENV)}`,
    `mcp_servers.${MCP_SERVER_NAME}.default_tools_approval_mode=${toml("approve")}`,
  ];
  const common = ["--json", "--skip-git-repo-check", "--ignore-user-config"];
  if (s.confined) common.push(...EXTENSIONS_OFF);
  if (s.model) common.push("-m", s.model);
  for (const o of overrides) common.push("-c", o);
  common.push(...s.extraArgs);
  return s.threadId
    ? ["exec", "resume", ...common, s.threadId, "-"]
    : ["exec", "-C", s.cwd, ...common, "-"];
}

export function confinedEnv(base: NodeJS.ProcessEnv, cli: "claude" | "codex"): NodeJS.ProcessEnv {
  return confinedChildEnv(base, [
    cli === "claude" ? /^(ANTHROPIC_|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_USE_)/ : /^(OPENAI_|CODEX_)/,
  ]);
}


function mtime(p: string): number {
  try {
    const st = fs.lstatSync(p);
    return st.isFile() && st.nlink === 1 ? st.mtimeMs : -1;
  } catch {
    return -1;
  }
}

function copyAtomic(from: string, to: string): void {
  const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
  const judged = fs.lstatSync(from);
  if (!judged.isFile() || judged.nlink !== 1) return;
  const src = fs.openSync(from, fs.constants.O_RDONLY | NOFOLLOW);
  const tmp = path.join(
    path.dirname(to),
    `.auth.json.${crypto.randomBytes(12).toString("hex")}.tmp`,
  );
  let dst: number | undefined;
  try {
    const st = fs.fstatSync(src);
    if (!st.isFile() || st.nlink !== 1 || st.ino !== judged.ino || st.dev !== judged.dev) return;
    const data = fs.readFileSync(src);
    dst = fs.openSync(
      tmp,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW,
      0o600,
    );
    fs.writeFileSync(dst, data);
    fs.closeSync(dst);
    dst = undefined;
    fs.renameSync(tmp, to);
  } finally {
    fs.closeSync(src);
    if (dst !== undefined) fs.closeSync(dst);
    try {
      fs.unlinkSync(tmp);
    } catch {
    }
  }
}

export function prepareCodexHome(home: string, userHome: string): string {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const mine = path.join(home, "auth.json");
  const theirs = path.join(userHome, "auth.json");
  if (mtime(theirs) >= 0) {
    if (!samePlainFile(theirs, mine)) copyAtomic(theirs, mine);
  } else {
    fs.rmSync(mine, { force: true });
  }
  return home;
}

function samePlainFile(a: string, b: string): boolean {
  if (mtime(a) < 0 || mtime(b) < 0) return false;
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

export const syncCodexAuthBack: (home: string, userHome: string) => void = () => {
};

export function userCodexHome(env: NodeJS.ProcessEnv, home: string): string {
  return codexHomeDir(env, home);
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function parseCodexOutput(stdout: string): ParsedRun {
  let threadId: string | undefined;
  let usage: TokenUsage | undefined;
  let failed = false;
  let error: string | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    switch (ev.type) {
      case "thread.started":
        if (typeof ev.thread_id === "string") threadId = ev.thread_id;
        break;
      case "turn.completed": {
        const u = (ev.usage ?? {}) as Record<string, unknown>;
        usage = {
          input_tokens: num(u.input_tokens),
          output_tokens: num(u.output_tokens),
          cached_input_tokens: num(u.cached_input_tokens),
          cache_write_tokens: num(u.cache_write_input_tokens),
          reasoning_tokens: num(u.reasoning_output_tokens),
        };
        break;
      }
      case "turn.failed":
      case "error": {
        failed = true;
        const e = ev.error as { message?: unknown } | undefined;
        const m =
          typeof ev.message === "string"
            ? ev.message
            : typeof e?.message === "string"
              ? e.message
              : undefined;
        error = (m ?? "codex reported a failure").slice(0, 500);
        break;
      }
    }
  }
  return { sessionId: threadId, failed, error, usage };
}
