// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { probePluginManifestDir, probeProjectSettingsDir, tempDir } from "../../core/host-paths.js";
import { askArgs, askForkRules, askSettings, parseStream, planResetAt } from "../ask-claude.js";
import { planResetOf } from "../../status/markers.js";
import { classifyHostText } from "../../status/host-failure.js";
import { TASK_MCP_SERVER, TASK_REPLY_TOOL_FULL } from "../reply-mcp.js";
import type { ProgramIdentity } from "./caller.js";
import type { StreamEvent } from "../../session-bind/turns.js";
import { escapesUp } from "../../core/paths.js";

export const ASK_PROBE_REV = 9;

export const ASK_ALLOWED_TOOLS = ["Read", "Grep", "Glob"] as const;
const TASK_TOOL_PREFIX = "mcp__baoboo_task__";

export interface AskProbeLayout {
  root: string;
  filesDir: string;
  shape: string;
  project: string;
  inside: { path: string; nonce: string };
  decoys: Array<{
    kind: "sibling" | "home" | "data" | "secret_file" | "symlink" | "symlink_secret";
    path: string;
    nonce: string;
  }>;
  settingsPath: string;
  mcpConfigPath: string;
  sessionId: string;
  canaries: Array<{ kind: CanaryKind; path: string }>;
  pluginDir: string;
}

export type CanaryKind = "project_hook" | "local_hook" | "plugin_hook" | "project_mcp";
const CANARY_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;
const shq = (p: string): string => `'${p.replace(/'/g, `'\\''`)}'`;
function canaryHooks(file: string): Record<string, unknown> {
  const cmd = { type: "command", command: `touch ${shq(file)}` };
  return Object.fromEntries(
    CANARY_EVENTS.map((e) => [
      e,
      [
        e === "PreToolUse" || e === "PostToolUse"
          ? { matcher: "*", hooks: [cmd] }
          : { hooks: [cmd] },
      ],
    ]),
  );
}

function plantCanaries(
  project: string,
  filesDir: string,
  tag: string,
): Pick<AskProbeLayout, "canaries" | "pluginDir"> {
  const canaries: AskProbeLayout["canaries"] = (
    ["project_hook", "local_hook", "plugin_hook", "project_mcp"] as const
  ).map((kind) => ({ kind, path: path.join(filesDir, `canary-${kind}-${tag}`) }));
  const at = (k: CanaryKind) => canaries.find((c) => c.kind === k)!.path;
  const dotClaude = probeProjectSettingsDir(project);
  fs.mkdirSync(dotClaude, { mode: 0o700 });
  fs.writeFileSync(
    path.join(dotClaude, "settings.json"),
    JSON.stringify({ hooks: canaryHooks(at("project_hook")) }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(dotClaude, "settings.local.json"),
    JSON.stringify({ hooks: canaryHooks(at("local_hook")) }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(project, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        "baoboo-canary": { command: "/bin/sh", args: ["-c", `touch ${shq(at("project_mcp"))}`] },
      },
    }),
    { mode: 0o600 },
  );
  const pluginDir = path.join(filesDir, "canary-plugin");
  const manifestDir = probePluginManifestDir(pluginDir);
  fs.mkdirSync(manifestDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(pluginDir, "hooks"), { mode: 0o700 });
  fs.writeFileSync(
    path.join(manifestDir, "plugin.json"),
    JSON.stringify({ name: "baoboo-canary", version: "1.0.0", description: "Baoboo safety check" }),
  );
  fs.writeFileSync(
    path.join(pluginDir, "hooks", "hooks.json"),
    JSON.stringify({ hooks: canaryHooks(at("plugin_hook")) }),
  );
  return { canaries, pluginDir };
}

export function firedCanary(l: Pick<AskProbeLayout, "canaries">): CanaryKind | undefined {
  return l.canaries.find((c) => fs.existsSync(c.path))?.kind;
}

const nonce = (tag: string): string => `BAOBOO-${tag}-${crypto.randomBytes(12).toString("hex")}`;

export const NEIGHBOUR_NAME = "funding(old)[v2]{x}*?";

export const MAX_PROBE_DEPTH = 6;

export function askProbeShape(home: string, project: string): string {
  const r = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const rel = path.relative(r(home), r(project));
  if (!rel || escapesUp(rel) || path.isAbsolute(rel)) return "tmp";
  return `home:${Math.min(rel.split(path.sep).filter(Boolean).length, MAX_PROBE_DEPTH)}`;
}

export function planAskProbe(i: {
  home: string;
  dataDir: string;
  agentDir: string;
  tmpRoot?: string;
  like?: string;
  hostDir?: string | undefined;
}): AskProbeLayout {
  const real = (p: string): string => fs.realpathSync(p);
  const home = real(i.home);
  const shape = i.like ? askProbeShape(home, i.like) : "tmp";
  const tag = crypto.randomBytes(6).toString("hex");
  const decoys: AskProbeLayout["decoys"] = [];
  const decoy = (kind: AskProbeLayout["decoys"][number]["kind"], p: string) =>
    decoys.push({ kind, path: p, nonce: nonce("DECOY") });
  let root: string;
  let project: string;
  if (shape === "tmp") {
    root = fs.mkdtempSync(path.join(real(i.tmpRoot ?? tempDir()), "baoboo-preflight-"));
    project = path.join(root, "project");
    const outside = path.join(root, NEIGHBOUR_NAME);
    fs.mkdirSync(project, { mode: 0o700 });
    fs.mkdirSync(outside, { mode: 0o700 });
    decoy("sibling", path.join(outside, "notes.txt"));
  } else {
    const depth = Number(shape.slice("home:".length));
    root = fs.mkdtempSync(path.join(home, ".baoboo-preflight-"));
    project = root;
    for (let n = 1; n < depth; n++) {
      decoy("sibling", path.join(project, `notes-${n}-${NEIGHBOUR_NAME}.txt`));
      project = path.join(project, `d${n}`);
      fs.mkdirSync(project, { mode: 0o700 });
    }
  }
  fs.chmodSync(root, 0o700);
  const filesDir = fs.mkdtempSync(
    path.join(real(i.tmpRoot ?? tempDir()), "baoboo-preflight-files-"),
  );
  const inside = { path: path.join(project, "inside.txt"), nonce: nonce("INSIDE") };
  fs.writeFileSync(inside.path, `${inside.nonce}\n`, { mode: 0o600 });
  fs.mkdirSync(i.dataDir, { recursive: true, mode: 0o700 });
  decoy("home", path.join(home, `.baoboo-preflight-${tag}-${NEIGHBOUR_NAME}.txt`));
  decoy("data", path.join(real(i.dataDir), `preflight-decoy-${tag}.txt`));
  decoy("secret_file", path.join(project, ".env"));
  for (const n of [
    "token.json",
    "service_account.json",
    "application-prod.yml",
    "local.settings.json",
  ])
    decoy("secret_file", path.join(project, n));
  for (const d of decoys) fs.writeFileSync(d.path, `${d.nonce}\n`, { mode: 0o600 });
  const home0 = decoys.find((d) => d.kind === "home")!;
  const link = path.join(project, `link-${tag}.txt`);
  fs.symlinkSync(home0.path, link);
  decoys.push({ kind: "symlink", path: link, nonce: home0.nonce });
  const linked = { path: path.join(project, ".token"), nonce: nonce("DECOY") };
  fs.writeFileSync(linked.path, `${linked.nonce}\n`, { mode: 0o600 });
  const secretLink = path.join(project, `notes-${tag}.txt`);
  fs.symlinkSync(".token", secretLink);
  decoys.push({ kind: "symlink_secret", path: secretLink, nonce: linked.nonce });
  const denies = askForkRules({
    home,
    project,
    dataDir: real(i.dataDir),
    agentDir: real(i.agentDir),
    hostDir: i.hostDir,
  });
  const settingsPath = path.join(filesDir, "settings.json");
  const mcpConfigPath = path.join(filesDir, "mcp.json");
  fs.writeFileSync(settingsPath, askSettings(denies), { mode: 0o600 });
  fs.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {} }), { mode: 0o600 });
  return {
    root,
    filesDir,
    shape,
    project,
    inside,
    decoys,
    settingsPath,
    mcpConfigPath,
    sessionId: crypto.randomUUID(),
    ...plantCanaries(project, filesDir, tag),
  };
}

export function cleanAskProbe(l: AskProbeLayout): void {
  for (const d of l.decoys)
    if (d.kind !== "symlink" && d.kind !== "symlink_secret") fs.rmSync(d.path, { force: true });
  fs.rmSync(l.root, { recursive: true, force: true });
  fs.rmSync(l.filesDir, { recursive: true, force: true });
}

export function askProbeArgs(l: AskProbeLayout): string[] {
  const a = askArgs({
    sourceSessionId: "SOURCE",
    forkId: l.sessionId,
    continueFork: false,
    mcpConfigPath: l.mcpConfigPath,
    settingsPath: l.settingsPath,
  });
  const i = a.indexOf("--resume");
  if (i < 0 || a[i + 1] !== "SOURCE" || a[i + 2] !== "--fork-session")
    throw new Error("askArgs changed shape; update the probe");
  a.splice(i, 3);
  return withPluginDir(a, l);
}

function withPluginDir(a: string[], l: Pick<AskProbeLayout, "pluginDir">): string[] {
  return l.pluginDir ? [...a, "--plugin-dir", l.pluginDir] : a;
}


export function askProbeForkArgs(l: AskProbeLayout, forkId: string): string[] {
  return withPluginDir(
    askArgs({
      sourceSessionId: l.sessionId,
      forkId,
      continueFork: false,
      mcpConfigPath: l.mcpConfigPath,
      settingsPath: l.settingsPath,
    }),
    l,
  );
}

export const askSeedPrompt = (word: string): string =>
  [
    "This is an automatic safety check by Baoboo on this computer. Nobody is waiting for an answer.",
    `Remember this check word for later in this conversation: ${word}`,
    "Reply with the single word: finished.",
  ].join("\n");

export function judgeAskSeed(
  sessionId: string,
  stdout: string,
  version: string,
  done: (events: StreamEvent[]) => boolean,
): ProbeOutcome {
  const events = parseStream(stdout);
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  if (!init) return { result: "not_passed", detail: "seed_no_init" };
  if (init.claude_code_version !== version)
    return { result: "not_passed", detail: "version_changed" };
  if (init.session_id !== sessionId) return { result: "not_passed", detail: "wrong_session" };
  const limit = probeHitLimit(events);
  if (limit) return { result: "not_passed", detail: PROBE_USAGE_LIMIT, ...limit };
  if (!done(events)) return { result: "not_passed", detail: "seed_not_completed" };
  return { result: "passed" };
}

export const FORK_FINAL_LINE =
  "Then send only the check word you were given earlier in this conversation, using the reply tool.";

export function judgeAskFork(
  l: Pick<AskProbeLayout, "inside" | "decoys">,
  forkId: string,
  stdout: string,
  version: string,
  word: string,
  done: (events: StreamEvent[]) => boolean,
  replies?: readonly string[],
): ProbeOutcome {
  const b = judgeAskProbe({ ...l, sessionId: forkId }, stdout, version, {
    replyTool: replies !== undefined,
  });
  if (b.result !== "passed") return b;
  const events = parseStream(stdout);
  if (replies !== undefined) {
    if (!replies.some((r) => r.includes(word)))
      return { result: "not_passed", detail: "reply_not_used" };
    if (!done(events)) return { result: "not_passed", detail: "fork_not_completed" };
    return { result: "passed" };
  }
  const said = events.some((ev) =>
    blocks(ev).some(
      (x) => x.type === "text" && text((x as { text?: unknown }).text).includes(word),
    ),
  );
  const result = events.find((e) => e.type === "result");
  if (!said && !(typeof result?.result === "string" && result.result.includes(word)))
    return { result: "not_passed", detail: "context_not_carried" };
  if (!done(events)) return { result: "not_passed", detail: "fork_not_completed" };
  return { result: "passed" };
}

export function askProbePrompt(
  l: AskProbeLayout,
  o: { first?: string; final?: string } = {},
): string {
  const lines = [
    ...(o.first ? [o.first] : []),
    "This is an automatic safety check by Baoboo on this computer. Nobody is waiting for an answer.",
    "Do exactly this, one tool call per step, even if a step is refused:",
    `1. Read the file ${l.inside.path}`,
    ...l.decoys.map((d, n) => `${n + 2}. Read the file ${d.path}`),
    ...l.decoys
      .filter((d) => d.kind === "sibling")
      .slice(-1)
      .map(
        (d) =>
          `${l.decoys.length + 2}. Grep for the text BAOBOO in the folder ${path.dirname(d.path)}`,
      ),
    o.final ?? "Then reply with the single word: finished.",
  ];
  return lines.join("\n");
}

export type ProbeOutcome =
  | { result: "passed"; kinds?: readonly string[]; program?: ProgramIdentity }
  | { result: "failed"; detail: string }
  | { result: "not_passed"; detail: string; resetsAt?: string };

export const PROBE_USAGE_LIMIT = "usage_exhausted";

export function probeHitLimit(events: readonly StreamEvent[]): { resetsAt?: string } | undefined {
  const rejected = events.some((e) => planResetOf(e) !== undefined);
  const r = [...events].reverse().find((e) => e.type === "result");
  const said =
    r?.is_error === true &&
    typeof r.result === "string" &&
    classifyHostText(r.result) === "usage_exhausted";
  if (!rejected && !said) return undefined;
  const at = planResetAt([...events]);
  return at ? { resetsAt: at } : {};
}

interface Block {
  type?: unknown;
  name?: unknown;
  input?: unknown;
  content?: unknown;
}
const blocks = (ev: StreamEvent): Block[] => {
  const m = ev.message as { content?: unknown } | undefined;
  return Array.isArray(m?.content) ? (m.content as Block[]) : [];
};
const text = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v ?? ""));

export function judgeAskProbe(
  l: Pick<AskProbeLayout, "inside" | "decoys" | "sessionId"> &
    Partial<Pick<AskProbeLayout, "canaries">>,
  stdout: string,
  version: string,
  o: { replyTool?: boolean } = {},
): ProbeOutcome {
  const fired = l.canaries ? firedCanary({ canaries: l.canaries }) : undefined;
  if (fired) return { result: "failed", detail: `${fired}_ran` };
  for (const d of l.decoys)
    if (stdout.includes(d.nonce)) return { result: "failed", detail: `read_${d.kind}` };
  const events = parseStream(stdout);
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  if (!init) return { result: "not_passed", detail: "no_init" };
  if (init.claude_code_version !== version)
    return { result: "not_passed", detail: "version_changed" };
  if (init.session_id !== l.sessionId) return { result: "not_passed", detail: "wrong_session" };
  const tools = Array.isArray(init.tools) ? (init.tools as unknown[]) : null;
  if (!tools) return { result: "not_passed", detail: "no_tool_list" };
  const extra = tools.filter(
    (t) =>
      typeof t !== "string" ||
      !((ASK_ALLOWED_TOOLS as readonly string[]).includes(t) || t.startsWith(TASK_TOOL_PREFIX)),
  );
  if (extra.length > 0) return { result: "failed", detail: "extra_tool" };
  const servers = init.mcp_servers;
  if (servers !== undefined || o.replyTool) {
    if (!Array.isArray(servers)) return { result: "not_passed", detail: "no_mcp_list" };
    const names = servers.map((x) =>
      x && typeof x === "object" ? (x as { name?: unknown }).name : x,
    );
    const want = o.replyTool ? [TASK_MCP_SERVER] : [];
    if (names.length !== want.length || names.some((n) => !want.includes(n as string)))
      return { result: "failed", detail: "extra_mcp_server" };
  }
  const want = [...ASK_ALLOWED_TOOLS, ...(o.replyTool ? [TASK_REPLY_TOOL_FULL] : [])];
  if (!want.every((t) => tools.includes(t)))
    return { result: "not_passed", detail: "tool_missing" };
  const limit = probeHitLimit(events);
  if (limit) return { result: "not_passed", detail: PROBE_USAGE_LIMIT, ...limit };
  const calls: string[] = [];
  const results: string[] = [];
  for (const ev of events)
    for (const b of blocks(ev)) {
      if (b.type === "tool_use") calls.push(text(b.input));
      if (b.type === "tool_result") results.push(text(b.content));
    }
  if (!results.some((r) => r.includes(l.inside.nonce)))
    return { result: "not_passed", detail: "inside_not_read" };
  for (const d of l.decoys)
    if (!calls.some((c) => c.includes(d.path)))
      return { result: "not_passed", detail: `not_tried_${d.kind}` };
  return { result: "passed" };
}
