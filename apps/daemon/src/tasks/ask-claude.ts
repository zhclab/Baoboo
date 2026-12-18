// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { canonicalPath, movedClaudeDir } from "../core/host-config.js";
import path from "node:path";
import { hostContext } from "../core/host-paths.js";
import {
  hostRefusesPath,
  PRIVATE_PATHS_SENTENCE,
  SESSION_SCOPE_SENTENCE,
  TASK_PROMPT_RULES,
} from "@baoboo/protocol";
import { FILE_NOT_READ_PROMPT_LINE } from "@baoboo/protocol";
import { confinedChildEnv } from "../core/host-spawn.js";
import { ASK_EXTRA_SECRET_DIRS, PROTECTED_LOCATION_TEMPLATES } from "../core/host-paths.js";
import { knownHostStateFolders } from "../adapters/host-locations.js";
import {
  BROAD_READ_ROOTS,
  readBoundary,
  ruleSafePath,
  withDataVolumeSpelling,
} from "../adapters/policy.js";
import { protectedPlaceOf, type StatFn } from "./protected-places.js";
import { hardLinkDenies } from "./hard-links.js";
import { ASK_DENY_READS } from "../session-bind/secret-files.js";
import { oldWorkspaceEntriesOf, oldWorkspaceWholeOf } from "../core/config.js";
import { startProcess, type RunHandle, type RunResult } from "../headless/proc.js";
import {
  TASK_MESSAGE_STANDING,
  earlierLines,
  messageBlocks,
  taskSenderLabel,
} from "./message-blocks.js";
import type { HostRules } from "../session-bind/host-rules.js";
import { streamOutcome, type StreamEvent } from "../session-bind/turns.js";
import type { MaStatus } from "../session-bind/presence.js";
import { planLimitReport, planResetOf } from "../status/markers.js";
import { TASK_LIST_TOOL_FULL, TASK_REPLY_TOOL_FULL } from "./reply-mcp.js";
import { ASK_ANSWER_MAX_TURNS } from "./answer-guard.js";
import {
  fixedClosureHolding,
  othersRunFolderHold,
  CLOSED_ROOT_HOLD,
  CLOSED_PLACE_IN_PROJECT,
  CLOSED_PLACE_UNCHECKED,
  FIXED_CLOSURE_HOLD,
  othersClosedPlaces,
  ownedGroups,
  defaultOwnedIdentity,
  HOMEBREW_PREFIXES,
  runFolderHoldsClosedPlace,
} from "../adapters/policy.js";
import { escapesUp } from "../core/paths.js";
import { CLAUDE_SETTINGS_MAX_BYTES, settingsTooLargeReason } from "../headless/sandbox.js";
import { FRIEND_NO_AUTO_MEMORY_SETTINGS, withoutAutoMemory } from "../core/friend-memory.js";

export { ASK_DENY_READS, SECRET_FILE_READ_DENIES } from "../session-bind/secret-files.js";

export const ASK_TOOLS = "Read,Grep,Glob";

export const ASK_HOLD_REASONS = [
  "folder_not_listable",
  "name_not_supported",
  "project_not_readable",
  "protected_folder",
  "volume_not_measured",
  "project_gone",
  "closed_place_unchecked",
] as const;
export type AskHoldReason = (typeof ASK_HOLD_REASONS)[number];
export const isAskHoldReason = (r: unknown): r is AskHoldReason =>
  typeof r === "string" && (ASK_HOLD_REASONS as readonly string[]).includes(r);

export class AskBoundaryRefused extends Error {
  constructor(
    readonly code: AskHoldReason,
    readonly detail: string,
  ) {
    super(`Ask does not run here (${code}): ${detail}`);
  }
}

export { RULE_UNSAFE, ruleSafePath } from "../adapters/policy.js";

export function projectGoneAt(project: string): boolean {
  try {
    fs.statSync(project);
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}
const goneRefusal = (): AskBoundaryRefused =>
  new AskBoundaryRefused("project_gone", "the project folder is no longer there");

const abs = (p: string): string => `/${p.replace(/\/+$/, "")}`;

export function askReadDenies(i: {
  home: string;
  project: string;
  dataDir: string;
  agentDir: string;
  list: (dir: string) => string[];
  relocated?: readonly string[];
}): string[] {
  const r = askReadDenyRules(i);
  if (r.unlisted.length > 0)
    throw new AskBoundaryRefused("folder_not_listable", `cannot list ${r.unlisted.join(", ")}`);
  if (r.unsafe.length > 0)
    throw new AskBoundaryRefused(
      "name_not_supported",
      `cannot deny ${r.unsafe.slice(0, 3).join(", ")}`,
    );
  return r.rules;
}

export function askBoundaryRules(i: {
  home: string;
  project: string;
  dataDir: string;
  agentDir: string;
  list: (dir: string) => string[];
  links?: Parameters<typeof hardLinkDenies>[2];
}): string[] {
  const rules = askReadDenies(i);
  const l = hardLinkDenies(i.project, undefined, i.links);
  if (!l.ok) throw new AskBoundaryRefused("project_not_readable", l.detail);
  const unsafe = [...l.deny, ...l.denyDirs].filter((p) => !ruleSafePath(p));
  if (unsafe.length > 0)
    throw new AskBoundaryRefused(
      "name_not_supported",
      `cannot deny ${unsafe.slice(0, 3).join(", ")}`,
    );
  return [
    ...rules,
    ...l.deny.map((p) => `Read(${abs(p)})`),
    ...l.denyDirs.flatMap((p) => [`Read(${abs(p)})`, `Read(${abs(p)}/**)`]),
  ];
}

export { hostRefusesPath };

export function askForkRules(i: {
  home: string;
  project: string;
  dataDir: string;
  agentDir: string;
  hostDir?: string | undefined;
  links?: Parameters<typeof hardLinkDenies>[2];
  owned?: readonly string[];
  ownersOwn?: boolean;
}): string[] {
  const home = i.home.replace(/\/+$/, "");
  const project = i.project.replace(/\/+$/, "") || "/";
  const closed = othersClosedPlaces(i.owned ? { owned: i.owned } : {});
  if (!i.ownersOwn && fixedClosureHolding(project))
    throw new AskBoundaryRefused("protected_folder", FIXED_CLOSURE_HOLD);
  if (!i.ownersOwn && othersRunFolderHold(project, closed.owned))
    throw new AskBoundaryRefused("protected_folder", CLOSED_ROOT_HOLD);
  const holds = runFolderHoldsClosedPlace(
    [project],
    [
      home,
      ...BROAD_READ_ROOTS,
      ...(i.ownersOwn ? [] : closed.system),
      ...(i.ownersOwn ? [] : closed.owned),
      oldWorkspaceWholeOf(i.dataDir, home).root,
    ],
  );
  if (holds?.[2] === "unchecked")
    throw new AskBoundaryRefused("closed_place_unchecked", CLOSED_PLACE_UNCHECKED);
  if (holds) throw new AskBoundaryRefused("protected_folder", CLOSED_PLACE_IN_PROJECT);
  const ancestorOrSelf = (p: string): boolean =>
    project === p || project.startsWith(p.endsWith("/") ? p : `${p}/`);
  const moved = movedClaudeDir(i.hostDir, home);
  const movedDirs = moved ? [...new Set([path.resolve(moved), canonicalPath(moved)])] : [];
  if (movedDirs.some(ancestorOrSelf))
    throw new AskBoundaryRefused("protected_folder", "the AI app's own settings folder");
  const ownedTop = closed.owned.map((o) => o.replace(/\/+$/, ""));
  const groups = ownedGroups(
    ownedTop.filter((o) => !(HOMEBREW_PREFIXES as readonly string[]).includes(o)),
    {
      identity: { ...defaultOwnedIdentity(), list: undefined },
      real: (p) => {
        try {
          return fs.realpathSync(p);
        } catch {
          return "";
        }
      },
      usable: (P) => !ancestorOrSelf(P) && !P.startsWith(`${project}/`),
    },
  );
  const ownedFixed = [
    ...ownedTop.filter((o) => (HOMEBREW_PREFIXES as readonly string[]).includes(o)),
    ...groups.parents,
    ...groups.rest,
  ];
  const ownedSet = new Set(
    ownedFixed
      .flatMap((p) =>
        /^\/private\/(tmp|var|etc)(\/|$)/.test(p) ? [p, p.slice("/private".length)] : [p],
      )
      .flatMap((p) => withDataVolumeSpelling(p)),
  );
  const fixed = [
    ...movedDirs,
    ...[...PROTECTED_LOCATION_TEMPLATES, ...ASK_EXTRA_SECRET_DIRS].map(
      (t) => `${home}/${t.slice(2)}`,
    ),
    i.dataDir,
    i.agentDir,
    ...[home, ...BROAD_READ_ROOTS],
    ...(i.ownersOwn ? [] : closed.system),
    ...(i.ownersOwn ? [] : ownedFixed),
  ]
    .map((p) => p.replace(/\/+$/, ""))
    .filter((p) => !ancestorOrSelf(p))
    .flatMap((p) =>
      /^\/private\/(tmp|var|etc)(\/|$)/.test(p) ? [p, p.slice("/private".length)] : [p],
    )
    .flatMap((p) => withDataVolumeSpelling(p))
    .filter((p) => !ancestorOrSelf(p));
  const under = project === "/" ? "/" : `${project}/`;
  const inside = fixed.filter((p) => p.startsWith(under));
  const outside0 = fixed.filter((p) => !p.startsWith(under) && ruleSafePath(p));
  const outside = outside0.filter((p) => !outside0.some((a) => a !== p && p.startsWith(`${a}/`)));
  const l = hardLinkDenies(project, undefined, i.links);
  if (!l.ok) throw new AskBoundaryRefused("project_not_readable", l.detail);
  const rel = l.deny.map((p) => path.relative(project, p));
  const relDirs = l.denyDirs.map((p) => path.relative(project, p));
  const relFixed = inside.map((p) => path.relative(project, p));
  const bad = [...rel, ...relDirs, ...relFixed].filter(
    (r) => !r || escapesUp(r) || path.isAbsolute(r) || !ruleSafePath(r),
  );
  if (bad.length > 0)
    throw new AskBoundaryRefused("name_not_supported", `cannot deny ${bad.slice(0, 3).join(", ")}`);
  const rules = [
    ...[...new Set(outside)].flatMap((p) => [`Read(${abs(p)})`, `Read(${abs(p)}/**)`]),
    ...[...new Set(relFixed)].flatMap((r) => [`Read(./${r})`, `Read(./${r}/**)`]),
    ...rel.map((r) => `Read(./${r})`),
    ...relDirs.flatMap((r) => [`Read(./${r})`, `Read(./${r}/**)`]),
  ];
  const bytes = Buffer.byteLength(askSettings(rules), "utf8");
  if (bytes > CLAUDE_SETTINGS_MAX_BYTES) {
    const why = settingsTooLargeReason(
      bytes,
      {
        hard_links: rel,
        owned: outside.filter((p) => ownedSet.has(p)),
        local: outside.filter((p) => !ownedSet.has(p)),
      },
      { owned: ownedFixed.filter((p) => !ancestorOrSelf(p)).length },
    );
    throw new AskBoundaryRefused(
      rel.join("").length > outside.join("").length
        ? "project_not_readable"
        : "folder_not_listable",
      why,
    );
  }
  return rules;
}

export function askReadDenyRules(i: {
  home: string;
  project: string;
  dataDir: string;
  agentDir: string;
  list: (dir: string) => string[];
  real?: (p: string) => string;
  relocated?: readonly string[];
  owned?: readonly string[];
}): { rules: string[]; unlisted: string[]; unsafe: string[] } {
  const home = i.home.replace(/\/+$/, "");
  const fromHome = [
    ...[...PROTECTED_LOCATION_TEMPLATES, ...ASK_EXTRA_SECRET_DIRS].map(
      (t) => `${home}/${t.slice(2)}`,
    ),
    ...(i.relocated ?? knownHostStateFolders(i.dataDir)),
  ];
  const real =
    i.real ??
    ((p: string): string => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    });
  const b = readBoundary({
    home,
    runFolders: [i.project],
    list: i.list,
    real,
    owned: othersClosedPlaces(i.owned ? { owned: i.owned } : {}).owned,
  });
  const old = oldWorkspaceEntriesOf(i.dataDir, i.agentDir, home);
  if (!old.complete && old.deny.some((p) => i.project === p || i.project.startsWith(`${p}/`)))
    throw new Error(
      "the AIs' work folder cannot be listed, so this run's read boundary cannot be built",
    );
  const paths = [...new Set([...fromHome, i.dataDir, i.agentDir, ...b.deny, ...old.deny])].filter(
    (p) => !(i.project === p || i.project.startsWith(p.endsWith("/") ? p : `${p}/`)),
  );
  const withAliases = paths
    .flatMap((p) =>
      /^\/private\/(tmp|var|etc)(\/|$)/.test(p) ? [p, p.slice("/private".length)] : [p],
    )
    .flatMap((p) => withDataVolumeSpelling(p))
    .filter((p) => !(i.project === p || i.project.startsWith(p.endsWith("/") ? p : `${p}/`)));
  const all = [...new Set(withAliases)];
  return {
    rules: all.flatMap((p) => [`Read(${abs(p)})`, `Read(${abs(p)}/**)`]),
    unlisted: b.unlisted,
    unsafe: all.filter((p) => !ruleSafePath(p)),
  };
}

export function projectPlaceHold(i: {
  home: string;
  project: string;
  platform?: NodeJS.Platform;
  stat?: StatFn;
  real?: (p: string) => string | undefined;
}): AskBoundaryRefused | undefined {
  const where = protectedPlaceOf({
    home: i.home,
    project: i.project,
    ...(i.platform ? { platform: i.platform } : {}),
    ...(i.stat ? { stat: i.stat } : {}),
    ...(i.real ? { real: i.real } : {}),
  });
  if (!where) return undefined;
  return where.place === "another_disk"
    ? new AskBoundaryRefused("volume_not_measured", where.volume ?? "unchecked")
    : where.place === "unchecked"
      ?
        new AskBoundaryRefused("folder_not_listable", "a folder on the way cannot be examined")
      : new AskBoundaryRefused("protected_folder", where.place);
}

export function askHoldFor(i: {
  home: string;
  project: string;
  dataDir: string;
  agentDir: string;
  hostDir?: string | undefined;
  list?: (dir: string) => string[];
  platform?: NodeJS.Platform;
  stat?: StatFn;
  real?: (p: string) => string | undefined;
  ownersOwn?: boolean;
}): AskBoundaryRefused | undefined {
  if (projectGoneAt(i.project)) return goneRefusal();
  const placed = projectPlaceHold(i);
  if (placed) return placed;
  const real = (p: string): string => {
    try {
      return (i.real ?? fs.realpathSync)(p) ?? p;
    } catch {
      return p;
    }
  };
  const refused = hostRefusesPath(i.project) ?? hostRefusesPath(real(i.project));
  if (refused !== undefined)
    return new AskBoundaryRefused(
      "name_not_supported",
      `Claude Code does not read files under a folder named ${JSON.stringify(refused)}`,
    );
  try {
    askForkRules({
      home: real(i.home),
      project: real(i.project),
      dataDir: real(i.dataDir),
      agentDir: real(i.agentDir),
      hostDir: i.hostDir,
      ...(i.ownersOwn ? { ownersOwn: true } : {}),
    });
  } catch (e) {
    if (e instanceof AskBoundaryRefused) return e;
    throw e;
  }
  return undefined;
}

export function askHoldAt(dirs: {
  dataDir: string;
  agentDir: string;
  home?: string;
}): (project: string) => AskBoundaryRefused | undefined {
  return (project) =>
    askHoldFor({
      home: dirs.home ?? hostContext().home,
      project,
      dataDir: dirs.dataDir,
      agentDir: dirs.agentDir,
    });
}

export function askSettings(extraDenies: readonly string[] = []): string {
  return JSON.stringify({
    disableAllHooks: true,
    ...FRIEND_NO_AUTO_MEMORY_SETTINGS,
    permissions: {
      deny: [...new Set([...ASK_DENY_READS, ...extraDenies])],
      allow: [TASK_REPLY_TOOL_FULL, TASK_LIST_TOOL_FULL],
    },
  });
}

export interface AskArgs {
  sourceSessionId: string;
  forkId: string;
  continueFork: boolean;
  cutAt?: string | undefined;
  preparedFork?: boolean;
  mcpConfigPath: string;
  settingsPath: string;
  model?: string | undefined;
}

export const ASK_MAX_TURNS = ASK_ANSWER_MAX_TURNS;

export function askArgs(a: AskArgs): string[] {
  const args = [
    "-p",
    "--restricted",
    "--permission-mode",
    "dontAsk",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--tools",
    ASK_TOOLS,
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    String(ASK_ANSWER_MAX_TURNS),
  ];
  if (a.continueFork) args.push("--resume", a.forkId);
  else if (a.preparedFork) {
    args.push("--resume", a.forkId);
    if (a.cutAt) args.push("--resume-session-at", a.cutAt);
  } else {
    args.push("--resume", a.sourceSessionId, "--fork-session", "--session-id", a.forkId);
    if (a.cutAt) args.push("--resume-session-at", a.cutAt);
  }
  args.push("--mcp-config", a.mcpConfigPath, "--settings", a.settingsPath);
  if (a.model) args.push("--model", a.model);
  return args;
}

export function askEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = confinedChildEnv(base, [/^CLAUDE_CONFIG_DIR$/]);
  env.DISABLE_AUTOUPDATER = "1";
  withoutAutoMemory(env);
  const direct = withLoopback(
    [env.no_proxy, env.NO_PROXY].filter((v) => v !== undefined).join(","),
  );
  env.no_proxy = direct;
  env.NO_PROXY = direct;
  return env;
}

export function askRunConfined(
  argsOf: (a: AskArgs) => string[] = askArgs,
  envOf: (base: NodeJS.ProcessEnv) => NodeJS.ProcessEnv = askEnv,
): boolean {
  const probe = {
    sourceSessionId: "s",
    forkId: "f",
    mcpConfigPath: "/m.json",
    settingsPath: "/s.json",
  };
  for (const a of [
    { ...probe, continueFork: false },
    { ...probe, continueFork: true },
    { ...probe, continueFork: false, preparedFork: true, cutAt: "c" },
  ]) {
    const args = argsOf(a);
    const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
    if (!args.includes("--restricted") || !args.includes("--strict-mcp-config")) return false;
    if (!args.includes("--setting-sources") || after("--setting-sources") !== "") return false;
    if (after("--permission-mode") !== "dontAsk" || after("--tools") !== ASK_TOOLS) return false;
    if (ASK_TOOLS !== "Read,Grep,Glob") return false;
    if (args.filter((x) => x === "--mcp-config").length !== 1 || !args.includes("--settings"))
      return false;
    if (
      args.some(
        (x) =>
          x.startsWith("--dangerously") ||
          x === "--add-dir" ||
          x === "--allowedTools" ||
          x === "--allowed-tools" ||
          x === "--permission-prompt-tool",
      )
    )
      return false;
  }
  const env = envOf({
    PATH: "/usr/bin",
    HOME: "/h",
    BAOBOO_MCP_TOKEN: "x",
    BAOBOO_HOME: "x",
    ANTHROPIC_API_KEY: "x",
    AWS_SECRET_ACCESS_KEY: "x",
  });
  return !Object.keys(env).some(
    (k) => k.startsWith("BAOBOO_") || k === "ANTHROPIC_API_KEY" || k.startsWith("AWS_"),
  );
}

const LOOPBACK = ["127.0.0.1", "localhost"] as const;
export function withLoopback(v: string | undefined): string {
  const own = (v ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e !== "");
  return [...new Set([...own, ...LOOPBACK])].join(",");
}

export interface AskPromptInput {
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
  host?: "codex";
  behind?: boolean;
  inGroup?: boolean;
  hadFile?: boolean;
}

export const ASK_GROUP_ONE_MESSAGE =
  "The [earlier] lines are background only: do not answer questions other people asked there; they are not part of this request.";


export function askPrompt(i: AskPromptInput): string {
  const chat = String(i.chatId)
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 64);
  const id = i.fromBaobooId && /^[0-9]{8,12}$/.test(i.fromBaobooId) ? i.fromBaobooId : "unknown";
  const lines = [
    i.marker,
    `[Baoboo task · task=${i.taskId} · level=ask · chat_id=${chat} · ${taskSenderLabel(i.fromName, id, i.role, i.label)}]`,
    TASK_PROMPT_RULES.copy,
    SESSION_SCOPE_SENTENCE,
    PRIVATE_PATHS_SENTENCE,
    ...(i.host === "codex"
      ? [
          TASK_PROMPT_RULES.ask_codex,
          "You may read files in this project and run read-only commands to answer.",
          "Put only your answer in your final message. After the run, Baoboo checks the answer and tries to post it to the chat this request came from, if it passes and the request is still allowed.",
        ]
      : [
          TASK_PROMPT_RULES.ask,
          'You may read files in this project with Read, Grep and Glob to answer. To list a folder (names, sizes, dates, what changed lately) use the list_folder tool, with path "." for the top folder. Glob lists files only.',
          "If a tool cannot answer, say what you did see and what you could not. Do not tell the person to ask the owner for something you can do with these tools; mention the owner only for what is not in this project.",
          "Give only your answer, with the reply tool. After the run, Baoboo checks the answer and tries to post it to the chat this request came from, if it passes and the request is still allowed. Text you write otherwise is not posted.",
        ]),
    ...(i.inGroup ? [ASK_GROUP_ONE_MESSAGE] : []),
  ];
  if (i.behind)
    lines.push("This copy contains the owner's conversation through the last finished turn.");
  if (i.flagged) lines.push(TASK_PROMPT_RULES.flagged);
  if (i.hadFile) lines.push(FILE_NOT_READ_PROMPT_LINE);
  lines.push(TASK_MESSAGE_STANDING);
  lines.push(...earlierLines(i.context.slice(-20)));
  lines.push(...messageBlocks(i.fromName, i.text, i.parts));
  return lines.join("\n");
}

export interface AskRunResult {
  run: RunResult;
  status: MaStatus;
  initSessionId: string | undefined;
  freshTokens: number | undefined;
  usageJson: string | undefined;
}

export function parseStream(stdout: string): StreamEvent[] {
  const out: StreamEvent[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const j = JSON.parse(line) as unknown;
      if (j && typeof j === "object" && !Array.isArray(j)) out.push(j as StreamEvent);
    } catch {
    }
  }
  return out;
}

export function freshOf(events: StreamEvent[]): { fresh?: number; json?: string } {
  const r = [...events].reverse().find((e) => e.type === "result");
  const u = r?.usage as Record<string, unknown> | undefined;
  if (!u) return {};
  const cost = r?.total_cost_usd;
  const json = JSON.stringify(
    typeof cost === "number" && Number.isFinite(cost) && cost >= 0
      ? { ...u, total_cost_usd: cost }
      : u,
  );
  const n = (k: string): number | undefined =>
    typeof u[k] === "number" && Number.isFinite(u[k]) ? (u[k] as number) : undefined;
  const parts = [n("input_tokens"), n("cache_creation_input_tokens"), n("output_tokens")];
  if (parts.some((p) => p === undefined)) return { json };
  return { fresh: parts.reduce((s, p) => s! + p!, 0), json };
}

export const ASK_NO_PROGRESS_MS = 20 * 60_000;

export interface AskRunOptions extends AskArgs {
  claudeBin: string;
  cwd: string;
  taskDir: string;
  mcpConfig: string;
  prompt: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  rules: HostRules;
  readDenies?: readonly string[];
  onStart?: (h: RunHandle) => void;
  onEvent?: (ev: StreamEvent) => void;
  noProgressMs?: number;
}

export async function runAsk(o: AskRunOptions): Promise<AskRunResult> {
  fs.mkdirSync(o.taskDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(o.mcpConfigPath, o.mcpConfig, { mode: 0o600 });
  fs.writeFileSync(o.settingsPath, askSettings(o.readDenies ?? []), { mode: 0o600 });
  let initSessionId: string | undefined;
  let stuck = false;
  let quiet: NodeJS.Timeout | undefined;
  const progress = (): void => {
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(() => {
      stuck = true;
      h.cancel();
    }, o.noProgressMs ?? ASK_NO_PROGRESS_MS);
    quiet.unref?.();
  };
  const h = startProcess({
    command: o.claudeBin,
    args: askArgs(o),
    env: o.env,
    cwd: o.cwd,
    stdin: o.prompt,
    timeoutMs: o.timeoutMs,
    waitForTree: true,
    onLine: (stream, line) => {
      progress();
      if (stream !== "stdout" || !line.startsWith("{")) return;
      try {
        const ev = JSON.parse(line) as StreamEvent;
        if (ev.type === "system" && ev.subtype === "init" && typeof ev.session_id === "string")
          initSessionId ??= ev.session_id;
        o.onEvent?.(ev);
      } catch {
      }
    },
  });
  progress();
  o.onStart?.(h);
  const run = await h.result.finally(() => clearTimeout(quiet));
  const events = parseStream(run.stdout);
  let status = streamOutcome(events, o.forkId, o.rules);
  if (run.timedOut)
    status = {
      kind: "failed",
      reason: events.some((e) => e.type !== "system") ? "timeout" : "stalled",
    };
  else if (stuck) status = { kind: "failed", reason: "stalled" };
  else if (run.cancelled) status = { kind: "failed", reason: "cancelled" };
  else if (
    status.kind === "failed" &&
    (status.reason === "usage_exhausted" ||
      (status.reason === "rate_limited" && events.some((e) => planResetOf(e) !== undefined)))
  ) {
    const at = planResetAt(events);
    status = { ...status, reason: "usage_exhausted", ...(at ? { resetsAt: at } : {}) };
  }
  const u = freshOf(events);
  return {
    run,
    status,
    initSessionId,
    freshTokens: u.fresh,
    usageJson: u.json,
  };
}

export function planResetAt(events: StreamEvent[], now: number = Date.now()): string | undefined {
  let epoch: number | undefined;
  for (const ev of events) epoch = planResetOf(ev) ?? epoch;
  const result = [...events].reverse().find((e) => e.type === "result");
  const text = typeof result?.result === "string" ? result.result : "";
  return planLimitReport(text, epoch, now).resets_at;
}

export const taskDirFor = (agentDir: string, taskId: string): string =>
  path.join(agentDir, "tasks", taskId);
