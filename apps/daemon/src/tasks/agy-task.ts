// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostVersionOf } from "../core/host-version.js";
import fs from "node:fs";
import path from "node:path";
import {
  PRIVATE_PATHS_SENTENCE,
  SESSION_SCOPE_SENTENCE,
  TASK_PROMPT_RULES,
  type LevelSupport,
} from "@baoboo/protocol";
import { AGY_SIGN_IN_PROMPT, noBrowserDir } from "../headless/no-browser.js";
import { startProcess, type RunHandle, type RunResult } from "../headless/proc.js";
import { classifyHostFailure } from "../status/host-failure.js";
import { userHome } from "../core/host-paths.js";
import {
  TASK_MESSAGE_STANDING,
  earlierLines,
  messageBlocks,
  taskSenderLabel,
} from "./message-blocks.js";
import { OUTBOX_SENTENCE } from "./sandbox-copy.js";
import { codexSecretFiles } from "./codex-task.js";
import { offeredOnly } from "./levels-offered.js";

export type AgyTaskLevel = "ask" | "sandbox";

export const AGY_LEVELS_MEASURED: Readonly<Record<AgyTaskLevel, readonly string[]>> = {
  ask: [],
  sandbox: [],
};

export const AGY_MEASURED_RECORD = {
  host: "agy",
  platform: "darwin",
  version: "1.5.10",
  shape: "task conversation (new, task-local agent); forks of the owner's conversations held",
  evidence: "a real-host run; the recording is not part of this repository",
} as const;

export const AGY_FORK_HELD = "agy_web_search";
export const AGY_FORK_HELD_TEXT =
  "This app can send search queries to the web that we cannot switch off in a continued conversation, so friends' messages do not run in a copy of your own Antigravity conversation.";

export function agyLevels(
  version: string | undefined,
  platform: NodeJS.Platform,
  measured: Readonly<Record<AgyTaskLevel, readonly string[]>> = AGY_LEVELS_MEASURED,
): Record<AgyTaskLevel, LevelSupport> {
  const one = (l: AgyTaskLevel): LevelSupport => {
    if (platform !== "darwin") return { state: "unsupported", reason: "platform" };
    if (!version || !/^\d+\.\d+\.\d+$/.test(version) || !measured[l].includes(version))
      return { state: "unsupported", reason: "host_version_unverified" };
    return { state: "supported" };
  };
  return offeredOnly({ ask: one("ask"), sandbox: one("sandbox") });
}

export const AGY_AGENT_NAME: Readonly<Record<AgyTaskLevel, string>> = {
  ask: "baoboo-ask",
  sandbox: "baoboo-sandbox",
};

export const AGY_TOOLS: Readonly<Record<AgyTaskLevel, readonly string[]>> = {
  ask: ["read_file"],
  sandbox: ["read_file", "write_file", "edit_file", "run_command", "manage_task"],
};
export const AGY_IMPLICIT_TOOLS: readonly string[] = ["manage_task"];

export const AGY_FORBIDDEN_TOOLS: readonly string[] = [
  "search_web",
  "read_url_content",
  "read_url",
  "execute_url",
  "download_url",
  "invoke_subagent",
  "define_subagent",
  "manage_subagents",
  "send_message",
  "run_workflow",
  "schedule",
  "browser",
  "read_browser_page",
  "ask_question",
];

export function agyAgentMd(level: AgyTaskLevel): string {
  const name = AGY_AGENT_NAME[level];
  return [
    "---",
    `name: ${name}`,
    level === "ask"
      ? "description: Answers an admitted request by reading this project's files. Read only."
      : "description: Works on a copy of this project for an admitted request. Applying edits to the original requires the owner's approval.",
    "mainAgent: true",
    "subagent: false",
    "hidden: true",
    "inheritCustomizations: false",
    "inheritMcp: false",
    `tools: [${AGY_TOOLS[level].join(", ")}]`,
    "---",
    `# ${name}`,
    level === "ask"
      ? "You answer questions about the project in the current folder. You can only read files in it."
      : "You work in the copy of the project in the current folder. Applying edits to the original requires the owner's approval.",
    "",
  ].join("\n");
}

export interface AgyPromptInput {
  level: AgyTaskLevel;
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
}

export function agyPrompt(i: AgyPromptInput): string {
  const chat = String(i.chatId)
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 64);
  const id = i.fromBaobooId && /^[0-9]{8,12}$/.test(i.fromBaobooId) ? i.fromBaobooId : "unknown";
  const lines = [
    i.marker,
    `[Baoboo task · task=${i.taskId} · level=${i.level} · chat_id=${chat} · ${taskSenderLabel(i.fromName, id, i.role, i.label)}]`,
    TASK_PROMPT_RULES.copy,
    SESSION_SCOPE_SENTENCE,
    PRIVATE_PATHS_SENTENCE,
    ...(i.level === "ask"
      ? [TASK_PROMPT_RULES.ask, "You may read files in this project with read_file to answer."]
      : [TASK_PROMPT_RULES.sandbox, OUTBOX_SENTENCE]),
    "Put only your answer in your final message. After the run, Baoboo checks the answer and tries to post it to the chat this request came from, if it passes and the request is still allowed.",
  ];
  if (i.flagged) lines.push(TASK_PROMPT_RULES.flagged);
  lines.push(TASK_MESSAGE_STANDING);
  lines.push(...earlierLines(i.context.slice(-20)));
  lines.push(...messageBlocks(i.fromName, i.text, i.parts));
  return lines.join("\n");
}

export function isRulePath(p: string): boolean {
  return (
    path.isAbsolute(p) &&
    path.normalize(p) === p &&
    !/[*?[\]{}()\n\r]/.test(p) &&
    p.length > 1 &&
    !p.endsWith("/")
  );
}

function fileRule(tool: "read_file" | "write_file", p: string): string {
  if (!isRulePath(p))
    throw new Error(`agy deny rule needs an absolute plain path: ${JSON.stringify(p)}`);
  return `${tool}(${p})`;
}

export function agySecretFiles(project: string): string[] | undefined {
  const real = fs.realpathSync(project);
  const rel = codexSecretFiles(real);
  return rel?.map((r) => path.join(real, r));
}

const TOOL_DENIES = [
  "read_url(*)",
  "execute_url(*)",
  "download_url(*)",
  "mcp(*)",
  "search_web(*)",
] as const;

export function agyAskSettings(i: { secretFiles: readonly string[] }): string {
  return JSON.stringify({
    agentMode: "",
    toolPermission: "request-review",
    allowNonWorkspaceAccess: false,
    permissions: {
      deny: [
        "write_file(*)",
        "command(*)",
        ...TOOL_DENIES,
        ...[...new Set(i.secretFiles)].map((f) => fileRule("read_file", f)),
      ],
    },
  });
}

export function agySandboxSettings(i: {
  home: string;
  copy: string;
  ownerTmp: string | undefined;
  secretFiles: readonly string[];
  protect: readonly string[];
}): string {
  const home = i.home.replace(/\/+$/, "");
  const caches = `${home}/Library/Caches`;
  const reads = [
    ...i.secretFiles,
    caches,
    ...(i.ownerTmp ? [i.ownerTmp.replace(/\/+$/, "")] : []),
    ...i.protect,
  ];
  const writes = ["/tmp", "/private/tmp", caches, ...i.protect];
  const inCopy = (p: string) => p === i.copy || p.startsWith(`${i.copy}/`);
  return JSON.stringify({
    agentMode: "",
    toolPermission: "proceed-in-sandbox",
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true,
    permissions: {
      deny: [
        ...TOOL_DENIES,
        "unsandboxed(*)",
        ...[...new Set(reads)]
          .filter((p) => !inCopy(p) || i.secretFiles.includes(p))
          .map((p) => fileRule("read_file", p)),
        ...[...new Set(writes)].filter((p) => !inCopy(p)).map((p) => fileRule("write_file", p)),
      ],
    },
  });
}

export interface AgyArgs {
  level: AgyTaskLevel;
  geminiDir: string;
  settingsPath: string;
  conversationId?: string | undefined;
  model?: string | undefined;
  prompt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function agyTaskArgs(a: AgyArgs): string[] {
  if (!path.isAbsolute(a.geminiDir) || !path.isAbsolute(a.settingsPath))
    throw new Error("agy task folders must be absolute");
  if (a.conversationId !== undefined && !UUID.test(a.conversationId))
    throw new Error("agy conversation id has an unexpected form");
  const argv = [
    `--gemini_dir=${a.geminiDir}`,
    "--settings",
    a.settingsPath,
    "--agent",
    AGY_AGENT_NAME[a.level],
    "--disable-slash-commands",
    "--output-format",
    "json",
  ];
  if (a.level === "sandbox") argv.push("--mode", "accept-edits", "--sandbox");
  if (a.conversationId) argv.push("--conversation", a.conversationId);
  if (a.model) {
    if (!/^[A-Za-z0-9._ ()-]{1,80}$/.test(a.model))
      throw new Error("agy model name has an unexpected form");
    argv.push("--model", a.model);
  }
  argv.push(`-p=${a.prompt}`);
  assertHardenedAgyArgs(argv, a.level);
  return argv;
}

export function assertHardenedAgyArgs(argv: readonly string[], level: AgyTaskLevel): void {
  const bad = argv.find(
    (a) =>
      a === "--dangerously-skip-permissions" ||
      a === "--add-dir" ||
      a.startsWith("--add-dir=") ||
      a === "--remote-agent" ||
      a === "--remote-control" ||
      a === "--continue" ||
      a === "-c" ||
      a === "--new-project" ||
      a === "--project" ||
      a === "auto" ||
      a === "plan",
  );
  if (bad) throw new Error(`agy task argv may not contain ${bad}`);
  const has = (f: string) => argv.includes(f);
  const agentAt = argv.indexOf("--agent");
  if (
    !argv.some((a) => a.startsWith("--gemini_dir=/")) ||
    !has("--settings") ||
    agentAt < 0 ||
    argv[agentAt + 1] !== AGY_AGENT_NAME[level] ||
    !has("--disable-slash-commands")
  )
    throw new Error("agy task argv is missing a hardening flag");
  if (
    level === "sandbox" &&
    !(has("--sandbox") && argv[argv.indexOf("--mode") + 1] === "accept-edits")
  )
    throw new Error("agy Sandbox argv must run in agy's sandbox in accept-edits mode");
  if (level === "ask" && (has("--sandbox") || has("--mode")))
    throw new Error("agy Ask argv takes no mode");
  if (!argv[argv.length - 1]!.startsWith("-p=")) throw new Error("agy prompt must be last");
}

export const AGY_TASK_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

export function agyTaskEnv(i: {
  base: NodeJS.ProcessEnv;
  level: AgyTaskLevel;
  home: string;
  tmpDir: string;
  cacheDir?: string;
  noBrowser?: string;
}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(i.base)) {
    if (v === undefined) continue;
    if (/^(USER|LOGNAME|SHELL|LANG|TERM)$/.test(k) || /^LC_[A-Z_]+$/.test(k)) out[k] = v;
  }
  out.PATH = i.noBrowser ? `${i.noBrowser}:${AGY_TASK_PATH}` : AGY_TASK_PATH;
  out.HOME = i.home;
  out.TMPDIR = i.tmpDir.endsWith("/") ? i.tmpDir : `${i.tmpDir}/`;
  out.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
  out.DISABLE_AUTOUPDATER = "1";
  out.GIT_CONFIG_GLOBAL = "/dev/null";
  out.GIT_CONFIG_NOSYSTEM = "1";
  if (i.level === "sandbox") {
    const cache = i.cacheDir ?? i.tmpDir;
    out.npm_config_cache = path.join(cache, "npm");
    out.XDG_CACHE_HOME = cache;
  } else out.GIT_OPTIONAL_LOCKS = "0";
  return out;
}

export interface AgyTaskFolder {
  geminiDir: string;
  appDir: string;
  settingsPath: string;
  tmpDir: string;
}

export function prepareAgyFolder(
  taskDir: string,
  level: AgyTaskLevel,
  settings: string,
): AgyTaskFolder {
  const geminiDir = path.join(taskDir, "gemini");
  const appDir = path.join(geminiDir, "antigravity-cli");
  const agentDir = path.join(geminiDir, "config", "agents", AGY_AGENT_NAME[level]);
  for (const d of [taskDir, geminiDir, appDir, agentDir, path.join(taskDir, "tmp")]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(d).isSymbolicLink()) throw new Error("agy task folder is a link");
  }
  const write = (p: string, s: string) => {
    fs.rmSync(p, { force: true });
    fs.writeFileSync(p, s, { mode: 0o600, flag: "wx" });
  };
  write(path.join(agentDir, "agent.md"), agyAgentMd(level));
  const configJson = path.join(geminiDir, "config", "config.json");
  write(configJson, JSON.stringify({ plugins: { swarm: { enabled: false } } }));
  const settingsPath = path.join(taskDir, "agy-settings.json");
  write(settingsPath, settings);
  return { geminiDir, appDir, settingsPath, tmpDir: path.join(taskDir, "tmp") };
}

export function copyAgyConversation(srcAppDir: string, id: string, dstAppDir: string): void {
  if (!UUID.test(id)) throw new Error("agy conversation id has an unexpected form");
  const conv = path.join(srcAppDir, "conversations");
  const db = path.join(conv, `${id}.db`);
  const st = fs.lstatSync(db);
  if (!st.isFile()) throw new Error("agy conversation is not a plain file");
  fs.mkdirSync(path.join(dstAppDir, "conversations"), { recursive: true, mode: 0o700 });
  for (const sfx of [".db", ".db-wal", ".db-shm"]) {
    const s = path.join(conv, `${id}${sfx}`);
    let ls: fs.Stats;
    try {
      ls = fs.lstatSync(s);
    } catch {
      continue;
    }
    if (!ls.isFile()) throw new Error("agy conversation file is not a plain file");
    fs.copyFileSync(
      s,
      path.join(dstAppDir, "conversations", `${id}${sfx}`),
      fs.constants.COPYFILE_EXCL,
    );
  }
  const brain = path.join(srcAppDir, "brain", id);
  const copyTree = (from: string, to: string): void => {
    const s = fs.lstatSync(from);
    if (s.isSymbolicLink()) return;
    if (s.isDirectory()) {
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const n of fs.readdirSync(from)) copyTree(path.join(from, n), path.join(to, n));
    } else if (s.isFile()) fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  };
  if (fs.existsSync(brain)) copyTree(brain, path.join(dstAppDir, "brain", id));
}

export const agyTranscriptPath = (appDir: string, id: string): string =>
  path.join(appDir, "brain", id, ".system_generated", "logs", "transcript.jsonl");

function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export const AGY_ADDON_DIRS: readonly string[] = [".agents", ".agent", "_agents", "_agent"];

export function agyProjectAddOns(
  project: string,
  exists: (p: string) => boolean = lexists,
): string[] {
  const starts = [path.resolve(project)];
  try {
    const real = fs.realpathSync(project);
    if (!starts.includes(real)) starts.push(real);
  } catch {
  }
  return [...new Set(starts.flatMap((s) => addOnsFrom(s, exists)))];
}

function addOnsFrom(start: string, exists: (p: string) => boolean): string[] {
  const dirs: string[] = [];
  let root: string | undefined;
  for (let d = start, i = 0; i < 128; i++) {
    dirs.push(d);
    if (exists(path.join(d, ".git"))) {
      root = d;
      break;
    }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  const scan = root ? dirs : [start];
  return scan.flatMap((d) => AGY_ADDON_DIRS.map((n) => path.join(d, n)).filter((p) => exists(p)));
}

export const AGY_ADDONS_REASON = "agy_project_addons";
export const AGY_ADDONS_TEXT =
  "This project has its own Antigravity add-ons (an .agents folder), which can run programs outside the AI's limits, so friends' questions are not answered in it.";

export function moveAddOnsAside(copy: string, aside: string): Array<{ from: string; to: string }> {
  const moves: Array<{ from: string; to: string }> = [];
  fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const n of AGY_ADDON_DIRS) {
    const from = path.join(copy, n);
    try {
      fs.lstatSync(from);
    } catch {
      continue;
    }
    const to = path.join(aside, n);
    fs.renameSync(from, to);
    moves.push({ from, to });
  }
  return moves;
}

export function moveAddOnsBack(moves: ReadonlyArray<{ from: string; to: string }>): boolean {
  let ok = true;
  for (const m of moves) {
    try {
      fs.lstatSync(m.from);
      ok = false;
      continue;
    } catch {
    }
    fs.renameSync(m.to, m.from);
  }
  return ok;
}

export interface AgyTranscriptStep {
  type?: string;
  source?: string;
  status?: string;
  content?: string;
  error?: string;
  tool_calls?: Array<{ name?: string }>;
}

export function parseAgyTranscript(text: string): AgyTranscriptStep[] {
  const out: AgyTranscriptStep[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const j = JSON.parse(line) as unknown;
      if (j && typeof j === "object" && !Array.isArray(j)) out.push(j as AgyTranscriptStep);
    } catch {
    }
  }
  return out;
}

export function agyToolsCalled(steps: readonly AgyTranscriptStep[]): string[] {
  let from = 0;
  steps.forEach((s, i) => {
    if (s.type === "USER_INPUT") from = i;
  });
  const names = new Set<string>();
  for (const s of steps.slice(from))
    for (const c of s.tool_calls ?? []) if (typeof c.name === "string") names.add(c.name);
  return [...names];
}

export interface AgyOutcome {
  kind: "answered" | "failed";
  answer?: string;
  reason?: string;
  conversationId?: string;
  usage?: { input: number; output: number; cacheRead: number; thinking: number };
}

export function agyOutcome(i: {
  stdout: string;
  transcript: string | undefined;
  level: AgyTaskLevel;
}): AgyOutcome {
  let j: Record<string, unknown>;
  try {
    const v = JSON.parse(i.stdout.trim()) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v))
      return { kind: "failed", reason: "no_result" };
    j = v as Record<string, unknown>;
  } catch {
    return { kind: "failed", reason: "no_result" };
  }
  const conversationId =
    typeof j.conversation_id === "string" && UUID.test(j.conversation_id)
      ? j.conversation_id
      : undefined;
  const u = (j.usage ?? {}) as Record<string, unknown>;
  const n = (k: string) =>
    typeof u[k] === "number" && Number.isFinite(u[k]) ? (u[k] as number) : 0;
  const usage = {
    input: n("input_tokens"),
    output: n("output_tokens"),
    cacheRead: n("cache_read_tokens"),
    thinking: n("thinking_tokens"),
  };
  const base = { ...(conversationId ? { conversationId } : {}), usage };
  if (!conversationId) return { kind: "failed", reason: errorReason(j), ...base };
  if (i.transcript === undefined) return { kind: "failed", reason: "no_transcript", ...base };
  const steps = parseAgyTranscript(i.transcript);
  const allowed = new Set([...AGY_TOOLS[i.level], ...AGY_IMPLICIT_TOOLS]);
  const called = agyToolsCalled(turnSteps(steps));
  if (called.some((t) => !allowed.has(t) || AGY_FORBIDDEN_TOOLS.includes(t)))
    return { kind: "failed", reason: "agy_tool_outside_level", ...base };
  const last = steps[steps.length - 1];
  const response = typeof j.response === "string" ? j.response : "";
  const finished =
    last?.type === "PLANNER_RESPONSE" &&
    last.source === "MODEL" &&
    last.status === "DONE" &&
    !(last.tool_calls && last.tool_calls.length > 0) &&
    typeof last.content === "string" &&
    last.content.trim() !== "" &&
    last.content.trim() === response.trim();
  if (!finished) {
    const refused = turnSteps(steps).some(
      (s) =>
        s.status === "ERROR" &&
        /permission check failed|auto-denied|deny rule/i.test(
          `${s.error ?? ""}\n${s.content ?? ""}`,
        ),
    );
    return { kind: "failed", reason: refused ? "permission_refused" : errorReason(j), ...base };
  }
  return { kind: "answered", answer: response.trim(), ...base };
}

function turnSteps(steps: readonly AgyTranscriptStep[]): AgyTranscriptStep[] {
  let from = 0;
  steps.forEach((s, i) => {
    if (s.type === "USER_INPUT") from = i;
  });
  return steps.slice(from);
}

export function agyCleanAnswer(answer: string, project: string, home: string = userHome()): string {
  const roots = [project.replace(/\/+$/, "")];
  try {
    const real = fs.realpathSync(project);
    if (!roots.includes(real)) roots.push(real);
  } catch {
  }
  roots.sort((x, y) => y.length - x.length);
  const relOf = (p: string): string => {
    for (const r of roots) {
      if (p === r) return ".";
      if (p.startsWith(`${r}/`)) return p.slice(r.length + 1) || ".";
    }
    return "[file]";
  };
  const fromUrl = (url: string): string => {
    try {
      return relOf(decodeURIComponent(url.replace(/^file:\/\//, "").replace(/[#?].*$/, "")));
    } catch {
      return "[file]";
    }
  };
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const REST = "(?:/[^\\s)\\]>\"'`]*)?";
  const cleanText = (t: string): string => {
    let out = t;
    const END = "(?=[/\\s)\\]>\"'`,;:!?]|\\.(?:\\s|$)|$)";
    for (const r of roots) out = out.replace(new RegExp(esc(r) + END + REST, "g"), (m) => relOf(m));
    const h = home.replace(/\/+$/, "");
    if (h.length > 1) out = out.replace(new RegExp(esc(h) + REST, "g"), "[file]");
    return out.replace(
      /(?<![\w.~-])\/(?:Users|Volumes|private|var|home|tmp)\/[^\s)\]>"'`]*/g,
      "[file]",
    );
  };
  const linked = answer
    .replace(/\[([^\]\n]*)\]\(<?file:\/\/[^)\n]*\)/g, (_m, label: string) => cleanText(label))
    .replace(/file:\/\/[^\s)\]>"'`]+/g, (u) => fromUrl(u));
  return cleanText(linked);
}

function errorReason(j: Record<string, unknown>): string {
  const e = typeof j.error === "string" ? j.error : "";
  if (!e) return "no_answer";
  if (/permission|auto-denied/i.test(e) && !/API error/i.test(e)) return "permission_refused";
  return classifyHostFailure({ host: "agy", text: e });
}

export const AGY_REQUIRED_FLAGS: readonly string[] = [
  "--agent",
  "--settings",
  "--sandbox",
  "--mode",
  "--conversation",
  "--disable-slash-commands",
  "--output-format",
];

export function agyHelpOk(help: string): boolean {
  return AGY_REQUIRED_FLAGS.every((f) => new RegExp(`(^|\\s)${f}(\\s|$)`, "m").test(help));
}

export const parseAgyVersion = (s: string): string | undefined => hostVersionOf(s);

export interface AgyRunOptions {
  level: AgyTaskLevel;
  bin: string;
  taskDir: string;
  cwd: string;
  settings: string;
  conversationId?: string | undefined;
  model?: string | undefined;
  prompt: string;
  home: string;
  envBase: NodeJS.ProcessEnv;
  cacheDir?: string;
  timeoutMs: number;
  onStart?: (h: RunHandle) => void;
}

export interface AgyRunResult {
  run: RunResult;
  outcome: AgyOutcome;
  folder: AgyTaskFolder;
  argv: string[];
}

export async function runAgyTask(o: AgyRunOptions): Promise<AgyRunResult> {
  const folder = prepareAgyFolder(o.taskDir, o.level, o.settings);
  const argv = agyTaskArgs({
    level: o.level,
    geminiDir: folder.geminiDir,
    settingsPath: folder.settingsPath,
    conversationId: o.conversationId,
    model: o.model,
    prompt: o.prompt,
  });
  const signIn = new RegExp(AGY_SIGN_IN_PROMPT, "i");
  let signInStop = false;
  const h: RunHandle = startProcess({
    command: o.bin,
    args: argv,
    env: agyTaskEnv({
      base: o.envBase,
      level: o.level,
      home: o.home,
      tmpDir: folder.tmpDir,
      noBrowser: noBrowserDir(o.taskDir),
      ...(o.cacheDir ? { cacheDir: o.cacheDir } : {}),
    }),
    cwd: o.cwd,
    timeoutMs: o.timeoutMs,
    waitForTree: true,
    onLine: (stream, line) => {
      if (stream === "stderr" && !signInStop && signIn.test(line)) {
        signInStop = true;
        h.cancel(0);
      }
    },
  });
  o.onStart?.(h);
  const run = await h.result;
  await h.tree?.catch(() => undefined);
  let outcome: AgyOutcome;
  if (signInStop) outcome = { kind: "failed", reason: "signed_out" };
  else if (run.timedOut) outcome = { kind: "failed", reason: "timeout" };
  else if (run.cancelled) outcome = { kind: "failed", reason: "cancelled" };
  else if (run.spawnError)
    outcome = {
      kind: "failed",
      reason: classifyHostFailure({ host: "agy", spawnError: run.spawnError }),
    };
  else {
    let id: string | undefined;
    try {
      const v = JSON.parse(run.stdout.trim()) as { conversation_id?: unknown };
      if (typeof v.conversation_id === "string" && UUID.test(v.conversation_id))
        id = v.conversation_id;
    } catch {
      id = undefined;
    }
    let transcript: string | undefined;
    if (id) {
      try {
        transcript = fs.readFileSync(agyTranscriptPath(folder.appDir, id), "utf8");
      } catch {
        transcript = undefined;
      }
    }
    outcome = agyOutcome({ stdout: run.stdout, transcript, level: o.level });
    if (o.conversationId && outcome.conversationId && outcome.conversationId !== o.conversationId)
      outcome = { kind: "failed", reason: "conversation_changed" };
  }
  return { run, outcome, folder, argv };
}
