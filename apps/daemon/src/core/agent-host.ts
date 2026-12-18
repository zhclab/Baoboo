// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "./host-spawn.js";
import { executablePaths } from "./proc.js";
import fs from "node:fs";
import path from "node:path";

export interface ProcRow {
  pid: number;
  ppid: number;
  sid?: number;
  tty?: string;
  command: string;
}

export const AI_SESSION_ENV = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_PID",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "OPENCODE",
  "AIDER_CHAT_HISTORY_FILE",
] as const;

export function aiSessionEnvMarker(env: NodeJS.ProcessEnv): string | undefined {
  return AI_SESSION_ENV.find((k) => env[k] !== undefined && env[k] !== "");
}

const HOST_NAMES = new Set([
  "claude",
  "claude-code",
  "codex",
  "gemini",
  "aider",
  "opencode",
  "goose",
  "amp",
  "cursor-agent",
  "qwen",
  "crush",
  "droid",
  "kiro",
  "kiro-cli",
  "cline",
  "openhands",
  "hermes",
  "openclaw",
  "copilot",
]);
const HOST_PATHS: Array<[RegExp, string]> = [
  [/[\\/]@anthropic-ai[\\/]claude-code[\\/]/i, "Claude Code"],
  [/[\\/]claude-code[\\/]/i, "Claude Code"],
  [/[\\/]\.claude[\\/]local[\\/]/i, "Claude Code"],
  [/[\\/]claude-agent-sdk[\\/]/i, "Claude Agent SDK"],
  [/[\\/]Claude\.app[\\/]/i, "Claude"],
  [/[\\/]@openai[\\/]codex[\\/]/i, "Codex"],
  [/[\\/]Codex\.app[\\/]/i, "Codex"],
  [/[\\/]@google[\\/]gemini-cli[\\/]/i, "Gemini CLI"],
  [/[\\/]Cursor\.app[\\/]|[\\/]\.cursor-server[\\/]/i, "Cursor"],
  [/[\\/]Windsurf\.app[\\/]|[\\/]\.windsurf-server[\\/]/i, "Windsurf"],
  [
    /[\\/]Visual Studio Code( - Insiders)?\.app[\\/]|[\\/]\.vscode-server(-insiders)?[\\/]/i,
    "VS Code",
  ],
  [/[\\/]Zed\.app[\\/]/i, "Zed"],
];
const INTERPRETERS = new Set([
  "node",
  "nodejs",
  "bun",
  "deno",
  "python",
  "python3",
  "tsx",
  "npx",
  "uv",
  "uvx",
]);

export function agentHostName(command: string): string | undefined {
  const cmd = String(command ?? "");
  for (const [re, name] of HOST_PATHS) if (re.test(cmd)) return name;
  const words = cmd.split(/\s+/).filter(Boolean);
  const base = (w: string | undefined): string =>
    path
      .basename(String(w ?? "").replace(/\\/g, "/"))
      .replace(/\.(exe|cmd|js|mjs|cjs|py)$/i, "")
      .toLowerCase();
  const first = base(words[0]);
  if (HOST_NAMES.has(first)) return first;
  if (INTERPRETERS.has(first) || /^python\d/.test(first)) {
    const script = words.slice(1).find((w) => !w.startsWith("-"));
    if (script && HOST_NAMES.has(base(script))) return base(script);
  }
  return undefined;
}

const PS = "/bin/ps";

function readPs(): ProcRow[] | undefined {
  try {
    const out = execFileSync(PS, ["-axo", "pid=,ppid=,tty=,command="], {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parsePs(out);
  } catch {
    return undefined;
  }
}

export function parsePs(out: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const tty = m[3]!;
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      ...(tty === "??" || tty === "?" || tty === "-" ? {} : { tty }),
      command: m[4]!,
    });
  }
  return rows;
}

function readProc(root = "/proc"): ProcRow[] | undefined {
  try {
    const rows: ProcRow[] = [];
    for (const d of fs.readdirSync(root)) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const stat = fs.readFileSync(path.join(root, d, "stat"), "utf8");
        const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        const cmdline = fs
          .readFileSync(path.join(root, d, "cmdline"), "utf8")
          .replace(/\0+$/, "")
          .replace(/\0/g, " ");
        const comm = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));
        const ttyNr = Number(rest[4]);
        rows.push({
          pid: Number(d),
          ppid: Number(rest[1]),
          sid: Number(rest[3]),
          ...(ttyNr ? { tty: String(ttyNr) } : {}),
          command: cmdline || comm,
        });
      } catch {
      }
    }
    return rows.length > 0 ? rows : undefined;
  } catch {
    return undefined;
  }
}

export function readProcessTable(
  platform: NodeJS.Platform = process.platform,
): ProcRow[] | undefined {
  if (platform === "linux") return readProc() ?? readPs();
  if (platform === "win32") return undefined;
  return readPs();
}

export interface AgentHostFinding {
  why: "environment" | "ancestor" | "terminal" | "daemon" | "unknown";
  detail: string;
}

export interface AgentHostQuery {
  env?: NodeJS.ProcessEnv;
  pid?: number;
  table?: ProcRow[] | null;
  daemonPids?: number[];
  platform?: NodeJS.Platform;
  exes?: (pids: number[]) => Map<number, string>;
}

export function ancestorsOf(pid: number, table: ProcRow[]): ProcRow[] {
  const byPid = new Map(table.map((r) => [r.pid, r] as const));
  const out: ProcRow[] = [];
  const seen = new Set<number>([pid]);
  let cur = byPid.get(pid);
  while (cur && cur.ppid > 0 && !seen.has(cur.ppid)) {
    seen.add(cur.ppid);
    const parent = byPid.get(cur.ppid);
    if (!parent) break;
    out.push(parent);
    cur = parent;
  }
  return out;
}

export function ancestrySummary(pid: number, table: ProcRow[] | null | undefined): string {
  if (!table) return "unknown";
  return (
    ancestorsOf(pid, table)
      .slice(0, 8)
      .map((r) =>
        path
          .basename((r.command.split(/\s+/)[0] ?? "").replace(/\\/g, "/"))
          .replace(/[^\w.@+-]/g, "_")
          .slice(0, 32),
      )
      .join(" < ") || "none"
  );
}

export function findAgentHost(q: AgentHostQuery = {}): AgentHostFinding | undefined {
  const env = q.env ?? process.env;
  const marker = aiSessionEnvMarker(env);
  if (marker) return { why: "environment", detail: marker };
  const platform = q.platform ?? process.platform;
  const table = q.table === undefined ? readProcessTable(platform) : q.table;
  if (!table) {
    return platform === "win32"
      ? undefined
      : { why: "unknown", detail: "this computer wouldn't say" };
  }
  const pid = q.pid ?? process.pid;
  const self = table.find((r) => r.pid === pid);
  if (!self) return { why: "unknown", detail: "it lost track of this window" };
  const daemons = new Set(q.daemonPids ?? []);
  const exesOf =
    q.exes ??
    (q.table === undefined ? (pids: number[]) => executablePaths(pids, { platform }) : undefined);
  const judge = (rows: ProcRow[], why: "ancestor" | "terminal"): AgentHostFinding | undefined => {
    const exe = exesOf?.(rows.map((r) => r.pid));
    for (const r of rows) {
      const host = agentHostName(r.command) ?? agentHostName(exe?.get(r.pid) ?? "");
      if (host) return { why, detail: host };
    }
    return undefined;
  };
  const up = ancestorsOf(pid, table);
  const d = up.find((r) => daemons.has(r.pid));
  if (d) return { why: "daemon", detail: "the Baoboo daemon" };
  const a = judge(up, "ancestor");
  if (a) return a;
  if (self.tty !== undefined) {
    const sameTty = table.filter((r) => r.pid !== pid && r.tty === self.tty);
    const t = judge(sameTty, "terminal");
    if (t) return t;
  }
  if (self.sid !== undefined && self.sid !== pid) {
    const leader = table.find((r) => r.pid === self.sid);
    if (leader) {
      const t = judge([leader, ...ancestorsOf(leader.pid, table)], "terminal");
      if (t) return t;
      if ([leader, ...ancestorsOf(leader.pid, table)].some((r) => daemons.has(r.pid)))
        return { why: "daemon", detail: "the Baoboo daemon" };
    }
  }
  return undefined;
}

export const AI_SESSION_REFUSAL =
  "Baoboo won't let friends in from here: this was started from a place an AI can drive too, and allowing friends is your call. Open Terminal yourself and run:\n  baoboo allow";

export function refusalMessage(f: AgentHostFinding): string {
  if (f.why === "unknown")
    return `Baoboo can't tell where this was started from (${f.detail}), so it won't let friends in from here. Open Terminal yourself and run this there, or click Allow when the Baoboo window asks:\n  baoboo allow`;
  if (f.why === "ancestor" || f.why === "terminal")
    return `Baoboo won't let friends in from here: this was started from ${f.detail}, which an AI can drive too, and allowing friends is your call. Open Terminal yourself and run:\n  baoboo allow`;
  return AI_SESSION_REFUSAL;
}
