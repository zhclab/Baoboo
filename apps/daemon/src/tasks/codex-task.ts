// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { execFileSync } from "../core/host-spawn.js";
import path from "node:path";
import { startProcess, type RunHandle, type RunResult } from "../headless/proc.js";
import type { LevelSupport } from "@baoboo/protocol";
import { CODEX_FEATURES, type CodexFeature } from "./codex-features.js";
import { SECRET_FILE_RE, SECRET_FOLDER_DIR_RE } from "../session-bind/secret-files.js";

export type CodexTaskLevel = "ask" | "sandbox";

export const CODEX_LEVELS_MEASURED: Readonly<Record<CodexTaskLevel, readonly string[]>> = {
  ask: [],
  sandbox: [],
};

export function codexLevels(
  version: string | undefined,
  platform: NodeJS.Platform,
  measured: Readonly<Record<CodexTaskLevel, readonly string[]>> = CODEX_LEVELS_MEASURED,
): Record<CodexTaskLevel, LevelSupport> {
  const one = (l: CodexTaskLevel): LevelSupport => {
    if (platform !== "darwin") return { state: "unsupported", reason: "platform" };
    if (!version || !measured[l].includes(version))
      return { state: "unsupported", reason: "host_version_unverified" };
    return { state: "supported" };
  };
  return { ask: one("ask"), sandbox: one("sandbox") };
}

export const CODEX_EXTENSIONS_OFF: readonly string[] = CODEX_FEATURES.flatMap((f) =>
  f.task === "off" ? ["--disable", f.name] : f.task === "on" ? ["--enable", f.name] : [],
);

export const CODEX_NO_SUBAGENTS = "features.multi_agent_v2={ disable_native_tools=true }";

export function checkCodexFeatures(
  listOutput: string,
  table: readonly CodexFeature[] = CODEX_FEATURES,
): { ok: true } | { ok: false; why: "new" | "gone" | "changed"; names: string[] } {
  const seen = new Map<string, { stage: string; default: boolean }>();
  for (const l of listOutput.split("\n")) {
    const m =
      /^(\S+)\s+(stable|experimental|deprecated|removed|under development)\s+(true|false)\s*$/.exec(
        l.trim(),
      );
    if (m) seen.set(m[1]!, { stage: m[2]!, default: m[3] === "true" });
  }
  const known = new Map(table.map((f) => [f.name, f]));
  const fresh = [...seen.keys()].filter((n) => !known.has(n));
  if (fresh.length) return { ok: false, why: "new", names: fresh };
  const gone = [...known.keys()].filter((n) => !seen.has(n));
  if (gone.length) return { ok: false, why: "gone", names: gone };
  const changed = [...seen].filter(
    ([n, v]) => known.get(n)!.stage !== v.stage || known.get(n)!.default !== v.default,
  );
  if (changed.length) return { ok: false, why: "changed", names: changed.map(([n]) => n) };
  return { ok: true };
}

export const CODEX_PROFILE_NAME: Readonly<Record<CodexTaskLevel, string>> = {
  ask: "baoboo_ask",
  sandbox: "baoboo_sbx",
};

export const CODEX_TOOL_PREFIXES = ["/opt/homebrew", "/usr/local"] as const;
export const CODEX_TOOL_SUBDIRS = [
  "bin",
  "sbin",
  "Cellar",
  "opt",
  "lib",
  "libexec",
  "include",
  "share",
  "Frameworks",
] as const;
export const CODEX_APPLE_TOOLS = "/Library/Developer/CommandLineTools";

const SAFE_PATH = /^\/[^"\\\n\r\t\0]*$/;

export function codexDevRootsNow(home: string, level: CodexTaskLevel): string[] {
  let developerDir: string | undefined;
  try {
    developerDir = execFileSync("/usr/bin/xcode-select", ["-p"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    developerDir = undefined;
  }
  return codexDevRoots({ home, exists: (p) => fs.existsSync(p), developerDir, level });
}

export function codexDevRoots(o: {
  home: string;
  exists: (p: string) => boolean;
  developerDir?: string | undefined;
  level: CodexTaskLevel;
}): string[] {
  const home = o.home.replace(/\/+$/, "");
  const out: string[] = [];
  const dev = o.developerDir?.trim().replace(/\/+$/, "");
  const devOk =
    dev &&
    (/^\/Applications\/[^/]+\.app\/Contents\/Developer$/.test(dev) || dev === CODEX_APPLE_TOOLS);
  const pkg =
    o.level === "sandbox"
      ? CODEX_TOOL_PREFIXES.flatMap((p) => CODEX_TOOL_SUBDIRS.map((d) => `${p}/${d}`))
      : [];
  for (const p of [...pkg, CODEX_APPLE_TOOLS, ...(devOk ? [dev] : [])]) {
    if (!SAFE_PATH.test(p) || p === "/" || p === home || `${home}/`.startsWith(`${p}/`)) continue;
    if (p.startsWith(`${home}/`)) continue;
    if (!o.exists(p) || out.includes(p)) continue;
    out.push(p);
  }
  return out;
}

export function codexProfileValue(
  level: CodexTaskLevel,
  devRoots: readonly string[],
  denyFiles: readonly string[] = [],
  gitView?: string,
  runTemp?: string,
): string {
  const roots = level === "ask" && gitView ? [...devRoots, gitView] : [...devRoots];
  for (const r of roots)
    if (!SAFE_PATH.test(r) || r === "/") throw new Error(`unsafe read root: ${JSON.stringify(r)}`);
  for (const f of denyFiles)
    if (!/^[^/"\\\n\r\t\0][^"\\\n\r\t\0]*$/.test(f) || f.split("/").includes(".."))
      throw new Error(`unsafe file rule: ${JSON.stringify(f)}`);
  const extra = roots.map((r) => `, ${JSON.stringify(r)}="read"`).join("");
  const files = level === "ask" ? [".git", ...denyFiles] : denyFiles;
  const deny = files.map((f) => `, ${JSON.stringify(f)}="none"`).join("");
  const ws = level === "sandbox" ? "write" : "read";
  const shared = CODEX_SHARED_LOCATIONS.map((p) => `, ${JSON.stringify(p)}="none"`).join("");
  if (runTemp !== undefined) {
    if (level !== "sandbox") throw new Error("only a Sandbox task has a run temp");
    if (!SAFE_PATH.test(runTemp) || !/\/bb-[0-9a-f]{8}\/[0-9a-f]{4}$/.test(runTemp))
      throw new Error(`unsafe run temp: ${JSON.stringify(runTemp)}`);
  }
  const temp = runTemp !== undefined ? `, ${JSON.stringify(runTemp)}="write"` : "";
  return `{ filesystem={ ":minimal"="read", ":workspace_roots"={ "."="${ws}"${deny} }${extra}${shared}${temp} } }`;
}

const SHARED_BASE = ["/private/tmp", "/private/var/tmp"] as const;
export const CODEX_SHARED_LOCATIONS: readonly string[] = SHARED_BASE.flatMap((p) => [
  p,
  ...(p.startsWith("/private/") ? [p.slice("/private".length)] : []),
  `/System/Volumes/Data${p}`,
]);

export const CODEX_SECRET_FILE = SECRET_FILE_RE;

export function codexSecretFiles(
  project: string,
  o: {
    max?: number;
    list?: (dir: string) => fs.Dirent[];
    lstat?: (p: string) => { dev: number; ino: number; nlink: number; isFile(): boolean };
  } = {},
): string[] | undefined {
  const max = o.max ?? 200;
  const list = o.list ?? ((d: string) => fs.readdirSync(d, { withFileTypes: true }));
  const lstat = o.lstat ?? ((p: string) => fs.lstatSync(p));
  const named: string[] = [];
  const multi = new Map<string, { names: string[]; nlink: number }>();
  const walk = (rel: string, depth: number): boolean => {
    let ents: fs.Dirent[];
    try {
      ents = list(rel ? path.join(project, rel) : project);
    } catch {
      return true;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name === ".git" && rel) named.push(r);
        if (SECRET_FOLDER_DIR_RE.test(r)) {
          named.push(r);
          continue;
        }
        if (e.name === ".git" || e.name === "node_modules" || depth >= 8) continue;
        if (!walk(r, depth + 1)) return false;
        continue;
      }
      if (CODEX_SECRET_FILE.test(r)) named.push(r);
      if (!e.isFile()) continue;
      let st: { dev: number; ino: number; nlink: number; isFile(): boolean };
      try {
        st = lstat(path.join(project, r));
      } catch {
        continue;
      }
      if (st.isFile() && st.nlink > 1) {
        const k = `${st.dev}:${st.ino}`;
        const m = multi.get(k) ?? { names: [], nlink: st.nlink };
        m.names.push(r);
        multi.set(k, m);
      }
    }
    return true;
  };
  if (!walk("", 0)) return undefined;
  const out = new Set(named);
  for (const m of multi.values()) {
    const linkedToSecret = m.names.some((n) => out.has(n));
    const nameOutside = m.names.length < m.nlink;
    if (linkedToSecret || nameOutside) for (const n of m.names) out.add(n);
  }
  const res = [...out].sort();
  if (res.length > max || res.some((r) => /["\\\n\r\t\0]/.test(r))) return undefined;
  return res;
}

export function prepareAskGitView(
  project: string,
  viewDir: string,
  withheld: readonly string[],
  run: (
    args: string[],
    o: { env: NodeJS.ProcessEnv; input?: Buffer | string; cwd?: string },
  ) => Buffer = gitRun,
): string | undefined {
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  };
  let head: string;
  try {
    head = run(["-C", project, "rev-parse", "--verify", "-q", "HEAD^{commit}"], { env })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
  if (!/^[0-9a-f]{40,64}$/.test(head)) return undefined;
  const skip = new Set(withheld);
  const entries = run(["-C", project, "ls-tree", "-r", "-z", "--full-tree", head], { env })
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((l) => {
      const t = l.indexOf("\t");
      const [mode, type, sha] = l.slice(0, t).split(" ");
      return { mode: mode!, type: type!, sha: sha!, path: l.slice(t + 1) };
    })
    .filter((e) => !skip.has(e.path) && !CODEX_SECRET_FILE.test(e.path));
  fs.rmSync(viewDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(viewDir), { recursive: true, mode: 0o700 });
  run(["init", "-q", "--bare", viewDir], { env });
  const vg = { ...env, GIT_DIR: viewDir };
  const blobs = [...new Set(entries.filter((e) => e.type === "blob").map((e) => e.sha))];
  if (blobs.length) {
    const pack = run(["-C", project, "pack-objects", "--stdout", "-q"], {
      env,
      input: blobs.join("\n") + "\n",
    });
    run(["index-pack", "--stdin", "--fix-thin"], { env: vg, input: pack, cwd: viewDir });
  }
  const idx = { ...vg, GIT_INDEX_FILE: path.join(viewDir, "index") };
  run(["update-index", "-z", "--index-info"], {
    env: idx,
    input: entries.map((e) => `${e.mode} ${e.sha}\t${e.path}\0`).join(""),
  });
  const tree = run(["write-tree"], { env: idx }).toString().trim();
  const fixed = {
    ...idx,
    GIT_AUTHOR_NAME: "Baoboo",
    GIT_AUTHOR_EMAIL: "view@baoboo.invalid",
    GIT_COMMITTER_NAME: "Baoboo",
    GIT_COMMITTER_EMAIL: "view@baoboo.invalid",
  };
  const commit = run(
    [
      "commit-tree",
      tree,
      "-m",
      `Baoboo view of ${head.slice(0, 12)} (files withheld from friends removed)`,
    ],
    {
      env: fixed,
    },
  )
    .toString()
    .trim();
  run(["update-ref", "refs/heads/view", commit], { env: vg });
  run(["symbolic-ref", "HEAD", "refs/heads/view"], { env: vg });
  run(["config", "core.bare", "false"], { env: vg });
  try {
    run(["update-index", "-q", "--refresh"], {
      env: { ...idx, GIT_WORK_TREE: project },
      cwd: project,
    });
  } catch {
  }
  return viewDir;
}

function gitRun(
  args: string[],
  o: { env: NodeJS.ProcessEnv; input?: Buffer | string; cwd?: string },
): Buffer {
  return execFileSync("/usr/bin/git", args, {
    env: o.env,
    ...(o.input !== undefined ? { input: o.input } : {}),
    ...(o.cwd ? { cwd: o.cwd } : {}),
    maxBuffer: 512 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 120_000,
  });
}

export interface CodexTaskArgs {
  level: CodexTaskLevel;
  sourceThreadId: string;
  continueThreadId?: string | undefined;
  cwd: string;
  model?: string | undefined;
  devRoots?: readonly string[];
  denyFiles?: readonly string[];
  gitView?: string | undefined;
  mcp?: { url: string; bearerEnv: string } | undefined;
  runTemp?: string | undefined;
}

const tomlStr = (s: string): string => JSON.stringify(s);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function codexTaskArgs(a: CodexTaskArgs): string[] {
  if (!ID.test(a.sourceThreadId)) throw new Error("the shared conversation's id is not valid");
  if (a.continueThreadId !== undefined && !ID.test(a.continueThreadId))
    throw new Error("the copy's conversation id is not valid");
  if (a.level === "ask" && a.mcp) throw new Error("an Ask task has no MCP server");
  if (CODEX_SHARED_LOCATIONS.some((p) => a.cwd === p || a.cwd.startsWith(`${p}/`)))
    throw new Error("a project in a shared temporary folder is not supported");
  const name = CODEX_PROFILE_NAME[a.level];
  const common: string[] = [
    "--ignore-user-config",
    ...CODEX_EXTENSIONS_OFF,
    "-c",
    `approval_policy=${tomlStr("never")}`,
    "-c",
    `default_permissions=${tomlStr(name)}`,
    "-c",
    `permissions.${name}=${codexProfileValue(a.level, a.devRoots ?? [], a.level === "ask" ? (a.denyFiles ?? []) : [], a.level === "ask" ? a.gitView : undefined, a.level === "sandbox" ? a.runTemp : undefined)}`,
    "-c",
    CODEX_NO_SUBAGENTS,
  ];
  if (a.mcp) {
    common.push(
      "-c",
      `mcp_servers.baoboo.url=${tomlStr(a.mcp.url)}`,
      "-c",
      `mcp_servers.baoboo.bearer_token_env_var=${tomlStr(a.mcp.bearerEnv)}`,
      "-c",
      `mcp_servers.baoboo.default_tools_approval_mode=${tomlStr("approve")}`,
    );
  }
  if (a.model) common.push("-m", a.model);
  common.push("--skip-git-repo-check", "--json");
  const argv = a.continueThreadId
    ? ["exec", "resume", ...common, a.continueThreadId, "-"]
    : ["exec", ...common, "-C", a.cwd, "fork", a.sourceThreadId, "-"];
  assertHardenedCodexArgs(argv, a.level);
  return argv;
}

const FORBIDDEN_ARG =
  /^(--dangerously-bypass-approvals-and-sandbox|--dangerously-bypass-hook-trust|--full-auto|--yolo|-s|--sandbox|--add-dir|-p|--profile|--oss|--approve-for-me|--include-managed-config)$/;

export function assertHardenedCodexArgs(argv: readonly string[], level: CodexTaskLevel): void {
  const fail = (why: string): never => {
    throw new Error(`refusing to start Codex: ${why}`);
  };
  if (argv[0] !== "exec") fail("not an exec run");
  if (!argv.includes("--ignore-user-config")) fail("--ignore-user-config missing");
  for (let i = 0; i < CODEX_EXTENSIONS_OFF.length; i += 2) {
    const flag = CODEX_EXTENSIONS_OFF[i]!;
    const feat = CODEX_EXTENSIONS_OFF[i + 1]!;
    if (!argv.some((x, j) => x === flag && argv[j + 1] === feat))
      fail(`feature flag missing: ${flag} ${feat}`);
  }
  for (let j = 0; j < argv.length; j++)
    if (
      argv[j] === "--enable" &&
      !CODEX_EXTENSIONS_OFF.some(
        (x, k) => k % 2 === 1 && x === argv[j + 1] && CODEX_EXTENSIONS_OFF[k - 1] === "--enable",
      )
    )
      fail(`feature not allowed: ${argv[j + 1]}`);
  const name = CODEX_PROFILE_NAME[level];
  const cs = argv.flatMap((x, i) => (argv[i - 1] === "-c" ? [x] : []));
  if (!cs.includes(`default_permissions="${name}"`)) fail("profile not selected");
  const prof = cs.find((c) => c.startsWith(`permissions.${name}=`));
  if (!prof || !prof.includes(`":minimal"="read"`)) fail("profile missing");
  const ws = level === "sandbox" ? `"."="write"` : `"."="read"`;
  if (!prof!.includes(ws)) fail("workspace access is not the level's");
  if (!cs.includes(`approval_policy="never"`)) fail("approval policy missing");
  if (!cs.includes(CODEX_NO_SUBAGENTS)) fail("sub-agents not removed");
  if (level === "ask" && !prof!.includes(`".git"="none"`)) fail("the project's .git is not denied");
  for (const p of CODEX_SHARED_LOCATIONS)
    if (!prof!.includes(`${JSON.stringify(p)}="none"`)) fail(`shared location not denied: ${p}`);
  for (const c of cs) {
    if (c === CODEX_NO_SUBAGENTS) continue;
    if (
      /^(sandbox_mode|sandbox_permissions|shell_environment_policy|features\.|model_provider|profile)/.test(
        c,
      )
    )
      fail(`override not allowed: ${c.split("=")[0]}`);
    if (/^mcp_servers\./.test(c) && (level === "ask" || !/^mcp_servers\.baoboo\./.test(c)))
      fail("an MCP server other than the task's");
    if (/danger-full-access|disk-full-read-access/.test(c)) fail("full access");
  }
  for (const x of argv) if (FORBIDDEN_ARG.test(x)) fail(`flag not allowed: ${x}`);
  if (argv[argv.length - 1] !== "-") fail("the prompt must come on stdin");
}

export function codexAskRunConfined(
  argsOf: (a: CodexTaskArgs) => string[] = codexTaskArgs,
  envOf: (i: CodexEnvInput) => NodeJS.ProcessEnv = codexTaskEnv,
): boolean {
  const src = "00000000-0000-7000-8000-000000000001";
  const probe: CodexTaskArgs = { level: "ask", sourceThreadId: src, cwd: "/Users/u/project" };
  try {
    for (const a of [probe, { ...probe, continueThreadId: "00000000-0000-7000-8000-000000000002" }])
      assertHardenedCodexArgs(argsOf(a), "ask");
  } catch {
    return false;
  }
  const env = envOf({
    level: "ask",
    base: {
      USER: "u",
      BAOBOO_HOME: "x",
      OPENAI_API_KEY: "x",
      CODEX_API_KEY: "x",
      GITHUB_TOKEN: "x",
      AWS_SECRET_ACCESS_KEY: "x",
      SSH_AUTH_SOCK: "x",
    },
    codexHome: "/Users/u/.codex",
    taskHome: "/t/home",
    tmpDir: "/t/tmp",
  });
  return !Object.keys(env).some(
    (k) =>
      k.startsWith("BAOBOO_") ||
      k.startsWith("AWS_") ||
      /_(API_KEY|TOKEN)$/.test(k) ||
      k === "SSH_AUTH_SOCK",
  );
}

export const CODEX_TASK_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

export interface CodexEnvInput {
  level: CodexTaskLevel;
  base: NodeJS.ProcessEnv;
  codexHome: string;
  taskHome: string;
  tmpDir: string;
  cacheDir?: string;
  codexBinDir?: string;
  bearer?: { name: string; value: string };
  gitView?: { dir: string; workTree: string };
}

export function codexTaskEnv(i: CodexEnvInput): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(i.base)) {
    if (v === undefined) continue;
    if (/^(USER|LOGNAME|SHELL|LANG|TERM)$/.test(k) || /^LC_[A-Z_]+$/.test(k)) out[k] = v;
  }
  const dirs = CODEX_TASK_PATH.split(":");
  if (i.codexBinDir && SAFE_PATH.test(i.codexBinDir) && !dirs.includes(i.codexBinDir))
    dirs.unshift(i.codexBinDir);
  out.PATH = dirs.join(":");
  out.HOME = i.taskHome;
  out.CODEX_HOME = i.codexHome;
  out.TMPDIR = i.tmpDir;
  out.DISABLE_AUTOUPDATER = "1";
  if (i.level === "sandbox") {
    out.GIT_CONFIG_GLOBAL = "/dev/null";
    out.GIT_CONFIG_NOSYSTEM = "1";
    const cache = i.cacheDir ?? i.tmpDir;
    out.npm_config_cache = path.join(cache, "npm");
    out.XDG_CACHE_HOME = cache;
    if (i.bearer) {
      if (!/^BAOBOO_TASK_[A-Z0-9_]{1,40}$/.test(i.bearer.name))
        throw new Error("task bearer variable has an unexpected name");
      out[i.bearer.name] = i.bearer.value;
    }
  } else {
    if (i.bearer) throw new Error("an Ask task has no task tools");
    out.GIT_CONFIG_GLOBAL = "/dev/null";
    out.GIT_CONFIG_NOSYSTEM = "1";
    out.GIT_OPTIONAL_LOCKS = "0";
    if (i.gitView) {
      out.GIT_DIR = i.gitView.dir;
      out.GIT_WORK_TREE = i.gitView.workTree;
    }
  }
  return out;
}

export interface CodexTaskOutput {
  threadId: string | undefined;
  reply: string | undefined;
  usage:
    | {
        input_tokens?: number;
        cached_input_tokens?: number;
        cache_write_input_tokens?: number;
        output_tokens?: number;
        reasoning_output_tokens?: number;
      }
    | undefined;
  turnCompleted: boolean;
  failed: boolean;
  error: string | undefined;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

export function parseCodexTaskOutput(stdout: string): CodexTaskOutput {
  const o: CodexTaskOutput = {
    threadId: undefined,
    reply: undefined,
    usage: undefined,
    turnCompleted: false,
    failed: false,
    error: undefined,
  };
  let turnReply: string | undefined;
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
        if (typeof ev.thread_id === "string") o.threadId ??= ev.thread_id;
        break;
      case "turn.started":
        turnReply = undefined;
        o.turnCompleted = false;
        break;
      case "item.completed": {
        const it = ev.item as { type?: unknown; text?: unknown } | undefined;
        if (it?.type === "agent_message" && typeof it.text === "string" && it.text.trim())
          turnReply = it.text;
        break;
      }
      case "turn.completed": {
        const u = (ev.usage ?? {}) as Record<string, unknown>;
        o.usage = {
          input_tokens: num(u.input_tokens),
          cached_input_tokens: num(u.cached_input_tokens),
          cache_write_input_tokens: num(u.cache_write_input_tokens),
          output_tokens: num(u.output_tokens),
          reasoning_output_tokens: num(u.reasoning_output_tokens),
        };
        o.turnCompleted = true;
        o.reply = turnReply;
        break;
      }
      case "turn.failed":
      case "error": {
        o.failed = true;
        const e = ev.error as { message?: unknown } | undefined;
        const m =
          typeof ev.message === "string"
            ? ev.message
            : typeof e?.message === "string"
              ? e.message
              : "codex reported a failure";
        o.error = m.slice(0, 500);
        break;
      }
    }
  }
  if (o.failed) o.reply = undefined;
  return o;
}

export function codexFreshTokens(u: CodexTaskOutput["usage"]): number | undefined {
  if (!u || u.input_tokens === undefined || u.output_tokens === undefined) return undefined;
  const cached = u.cached_input_tokens ?? 0;
  return Math.max(0, u.input_tokens - cached) + (u.cache_write_input_tokens ?? 0) + u.output_tokens;
}

export function findRollout(codexHome: string, threadId: string): string | undefined {
  if (!ID.test(threadId)) return undefined;
  const root = path.join(codexHome, "sessions");
  const walk = (dir: string, depth: number): string | undefined => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (n.isFile() && n.name.startsWith("rollout-") && n.name.endsWith(`-${threadId}.jsonl`))
        return p;
      if (n.isDirectory() && depth < 3) {
        const r = walk(p, depth + 1);
        if (r) return r;
      }
    }
    return undefined;
  };
  return walk(root, 0);
}

export interface RolloutLine {
  ordinal?: number;
  type?: string;
  payload?: Record<string, unknown>;
}

export function readRolloutLines(file: string): RolloutLine[] {
  const out: RolloutLine[] = [];
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    if (!l.startsWith("{")) continue;
    try {
      out.push(JSON.parse(l) as RolloutLine);
    } catch {
    }
  }
  return out;
}

export const CODEX_BUILTIN_TOOLS: ReadonlySet<string> = new Set([
  "functions.exec",
  "functions.wait",
  "functions.request_user_input",
  "functions.request_user_input_async",
  "clock.sleep",
  "collaboration.followup_task",
  "collaboration.interrupt_agent",
  "collaboration.list_agents",
  "collaboration.send_message",
  "collaboration.spawn_agent",
  "collaboration.wait_agent",
]);

export interface CodexInventory {
  forkedFrom: string | undefined;
  tools: string[] | undefined;
  mcpTools: string[];
  mcpNamespaces: string[];
  skills: string[];
  skillRoots: string[];
  profileId: string | undefined;
  workspaceAccess: string | undefined;
  minimalRead: boolean;
  extraReadRoots: string[];
  network: string | undefined;
  disabledPluginIds: unknown;
  fsEntries: Array<{ kind: string; path?: string; access: string }>;
}

function flattenTools(ts: unknown, pre: string, out: string[], desc: string[]): void {
  if (!Array.isArray(ts)) return;
  for (const t of ts as Array<Record<string, unknown>>) {
    const name = `${pre ? `${pre}.` : ""}${String(t.name)}`;
    if (typeof t.description === "string") desc.push(t.description);
    if (Array.isArray(t.tools)) flattenTools(t.tools, name, out, desc);
    else out.push(name);
  }
}

function applyToolsDelta(set: Set<string>, text: string): void {
  const body = text.slice(
    text.indexOf("<tools>") + 7,
    text.includes("</tools>") ? text.indexOf("</tools>") : undefined,
  );
  let mode: "full" | "add" | "remove" | "unknown" | undefined;
  let sawFull = false;
  for (const raw of body.split("\n")) {
    const l = raw.trim();
    if (!l) continue;
    if (/^Deferred tool namespaces:$/.test(l)) {
      if (!sawFull) set.clear();
      sawFull = true;
      mode = "full";
    } else if (/^Added deferred tool namespaces:$/.test(l)) mode = "add";
    else if (/^Removed deferred tool namespaces:$/.test(l)) mode = "remove";
    else if (/^No deferred tool namespaces remain\.?$/.test(l)) set.clear();
    else if (l.startsWith("- ") && mode) {
      const n = l.slice(2).trim();
      if (mode === "remove") set.delete(n);
      else set.add(mode === "unknown" ? `unknown:${n}` : n);
    } else mode = "unknown";
  }
}

function skillsOf(text: string): { skills: string[]; roots: string[] } {
  const roots = [...text.matchAll(/^- `r\d+` = `([^`]+)`$/gm)].map((m) => m[1]!);
  const skills = [...text.matchAll(/^- ([A-Za-z0-9_.:-]+): /gm)].map((m) => m[1]!);
  return { skills, roots };
}

export function rolloutInventory(lines: readonly RolloutLine[]): CodexInventory {
  const inv: CodexInventory = {
    forkedFrom: undefined,
    tools: undefined,
    mcpTools: [],
    mcpNamespaces: [],
    skills: [],
    skillRoots: [],
    profileId: undefined,
    workspaceAccess: undefined,
    minimalRead: false,
    extraReadRoots: [],
    network: undefined,
    disabledPluginIds: undefined,
    fsEntries: [],
  };
  let cwd: string | undefined;
  const mcp = new Set<string>();
  const mcpNs = new Set<string>();
  for (const r of lines) {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    if (r.type === "session_meta") {
      if (typeof p.forked_from_id === "string") inv.forkedFrom = p.forked_from_id;
      if (typeof p.cwd === "string") cwd = p.cwd;
    }
    if (r.type === "response_item" && p.type === "additional_tools") {
      const names: string[] = [];
      const desc: string[] = [];
      flattenTools(p.tools, "", names, desc);
      inv.tools = names;
      mcp.clear();
      for (const d of desc)
        for (const m of d.matchAll(/tools\.(mcp__[A-Za-z0-9_]+)/g))
          if (!/^mcp__ologs__get_profile$/.test(m[1]!)) mcp.add(m[1]!);
      for (const n of names) if (/mcp__/.test(n)) mcp.add(n);
    }
    const text =
      r.type === "world_state"
        ? ((p.state as { host_skills?: { body?: unknown } } | undefined)?.host_skills?.body ?? "")
        : r.type === "response_item" && p.type === "message" && Array.isArray(p.content)
          ? (p.content as Array<{ text?: unknown }>)
              .map((c) => (typeof c.text === "string" ? c.text : ""))
              .join("")
          : "";
    if (typeof text === "string" && text.includes("<tools>")) applyToolsDelta(mcpNs, text);
    if (typeof text === "string" && /## Skills/.test(text)) {
      const s = skillsOf(text);
      inv.skills = s.skills;
      inv.skillRoots = s.roots;
    }
    if (r.type === "turn_context") {
      const ap = p.active_permission_profile as { id?: unknown } | undefined;
      inv.profileId = typeof ap?.id === "string" ? ap.id : undefined;
      if (typeof p.cwd === "string") cwd = p.cwd;
      inv.disabledPluginIds = p.disabled_plugin_ids;
      const prof = p.permission_profile as
        { file_system?: { entries?: unknown }; network?: unknown } | undefined;
      inv.network = typeof prof?.network === "string" ? prof.network : undefined;
      inv.minimalRead = false;
      inv.workspaceAccess = undefined;
      inv.extraReadRoots = [];
      const entries = Array.isArray(prof?.file_system?.entries)
        ? (prof.file_system.entries as Array<{
            path?: { type?: string; path?: string; value?: { kind?: string } };
            access?: string;
          }>)
        : [];
      inv.fsEntries = entries.map((e) =>
        e.path?.type === "special"
          ? { kind: `special:${String(e.path.value?.kind)}`, access: String(e.access) }
          : e.path?.type === "path" && typeof e.path.path === "string"
            ? { kind: "path", path: e.path.path, access: String(e.access) }
            : { kind: "unknown", access: String(e.access) },
      );
      for (const e of entries) {
        if (e.path?.type === "special" && e.path.value?.kind === "minimal")
          inv.minimalRead = e.access === "read";
        else if (e.path?.type === "path" && typeof e.path.path === "string") {
          if (cwd && e.path.path === cwd) inv.workspaceAccess = e.access;
          else if (e.access === "none" || e.access === "deny")
            continue;
          else if (e.access === "read") inv.extraReadRoots.push(e.path.path);
          else inv.extraReadRoots.push(`${e.path.path} (${String(e.access)})`);
        } else inv.extraReadRoots.push(`unknown entry (${String(e.access)})`);
      }
    }
  }
  inv.mcpTools = [...mcp].sort();
  inv.mcpNamespaces = [...mcpNs].sort();
  return inv;
}

export function lineageLines(codexHome: string, threadId: string, depth = 0): RolloutLine[] | null {
  const f = findRollout(codexHome, threadId);
  if (!f || depth > 4) return null;
  const own = readRolloutLines(f);
  const meta = own.find((r) => r.type === "session_meta")?.payload ?? {};
  const parent = typeof meta.forked_from_id === "string" ? meta.forked_from_id : undefined;
  if (!parent) return own;
  const upto = Number(meta.forked_from_ordinal_exclusive);
  const before = lineageLines(codexHome, parent, depth + 1);
  if (!before || !Number.isFinite(upto)) return null;
  const head = before.filter((r) => typeof r.ordinal === "number" && r.ordinal < upto);
  return [...head.filter((r) => r.type !== "session_meta"), ...own];
}

export type InventoryVerdict = { ok: true } | { ok: false; why: string };

export interface InventoryWant {
  level: CodexTaskLevel;
  cwd: string;
  codexHome: string;
  devRoots: readonly string[];
  denyFiles: readonly string[];
  gitView?: string | undefined;
  taskTools: readonly string[];
  runTemp?: string | undefined;
}

const ARG0_ROOT = (codexHome: string): RegExp =>
  new RegExp(
    `^${codexHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/tmp/arg0-macos/codex-arg0[A-Za-z0-9]+$`,
  );

export function checkInventory(inv: CodexInventory, want: InventoryWant): InventoryVerdict {
  if (inv.profileId !== CODEX_PROFILE_NAME[want.level])
    return { ok: false, why: "profile_not_applied" };
  const ws = want.level === "sandbox" ? "write" : "read";
  const minimal = inv.fsEntries.filter((e) => e.kind === "special:minimal");
  if (minimal.length !== 1 || minimal[0]!.access !== "read")
    return { ok: false, why: "profile_not_applied" };
  const cwd = want.cwd.replace(/\/+$/, "");
  const wantDeny = new Set([
    ...CODEX_SHARED_LOCATIONS,
    ...(want.level === "ask" ? [".git", ...want.denyFiles] : []).map((f) => `${cwd}/${f}`),
  ]);
  const wantRead = new Set([
    ...want.devRoots,
    ...(want.level === "ask" && want.gitView ? [want.gitView] : []),
  ]);
  const arg0 = ARG0_ROOT(want.codexHome.replace(/\/+$/, ""));
  const gotDeny = new Set<string>();
  let sawWs = false;
  let arg0Seen = 0;
  let sawTemp = false;
  for (const e of inv.fsEntries) {
    if (e.kind === "special:minimal") continue;
    if (e.kind !== "path" || !e.path) return { ok: false, why: "unknown_entry" };
    if (e.path === cwd) {
      if (e.access !== ws || sawWs) return { ok: false, why: "workspace_access" };
      sawWs = true;
    } else if (
      want.level === "sandbox" &&
      want.runTemp !== undefined &&
      e.path === want.runTemp &&
      e.access === "write" &&
      !sawTemp
    )
      sawTemp = true;
    else if (e.access === "deny" || e.access === "none") gotDeny.add(e.path);
    else if (e.access === "read" && wantRead.has(e.path)) wantRead.delete(e.path);
    else if (e.access === "read" && arg0.test(e.path) && arg0Seen++ === 0) continue;
    else return { ok: false, why: "extra_root" };
  }
  if (!sawWs) return { ok: false, why: "workspace_access" };
  if (want.runTemp !== undefined && !sawTemp) return { ok: false, why: "run_temp_missing" };
  if (wantRead.size) return { ok: false, why: "read_root_missing" };
  if (gotDeny.size !== wantDeny.size || [...wantDeny].some((d) => !gotDeny.has(d)))
    return { ok: false, why: "deny_entries_differ" };
  if (inv.network !== "restricted") return { ok: false, why: "network" };
  for (const t of inv.tools ?? [])
    if (!CODEX_BUILTIN_TOOLS.has(t) && !want.taskTools.includes(t))
      return { ok: false, why: "unexpected_tool" };
  for (const t of inv.mcpTools)
    if (!want.taskTools.includes(t)) return { ok: false, why: "unexpected_mcp_tool" };
  const taskNs = want.level === "ask" ? [] : ["mcp__baoboo"];
  for (const n of inv.mcpNamespaces)
    if (!taskNs.includes(n)) return { ok: false, why: "unexpected_mcp_server" };
  return { ok: true };
}

export function subagentThreads(codexHome: string, forkThreadId: string): string[] {
  const parents = new Map<string, string>();
  const walk = (dir: string, depth: number): void => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (n.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (n.isFile() && n.name.startsWith("rollout-") && n.name.endsWith(".jsonl")) {
        let first: string;
        try {
          const fd = fs.openSync(p, "r");
          const buf = Buffer.alloc(64 * 1024);
          const k = fs.readSync(fd, buf, 0, buf.length, 0);
          fs.closeSync(fd);
          first = buf.subarray(0, k).toString("utf8").split("\n")[0] ?? "";
        } catch {
          continue;
        }
        try {
          const j = JSON.parse(first) as RolloutLine;
          const src = (j.payload?.source ?? {}) as {
            subagent?: { thread_spawn?: { parent_thread_id?: unknown } };
          };
          const parent =
            src.subagent?.thread_spawn?.parent_thread_id ?? j.payload?.parent_thread_id;
          if (typeof parent === "string" && typeof j.payload?.id === "string")
            parents.set(j.payload.id, parent);
        } catch {
        }
      }
    }
  };
  walk(path.join(codexHome, "sessions"), 0);
  const out: string[] = [];
  const want = new Set([forkThreadId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, parent] of parents)
      if (want.has(parent) && !want.has(id)) {
        want.add(id);
        out.push(id);
        grew = true;
      }
  }
  return out;
}

export function codexForkUsable(
  codexHome: string,
  fork: { sourceThreadId: string; forkThreadId: string },
): "usable" | "void" | "no_session" {
  if (!findRollout(codexHome, fork.sourceThreadId)) return "no_session";
  if (!findRollout(codexHome, fork.forkThreadId)) return "void";
  return "usable";
}

export interface CodexRunOptions extends CodexTaskArgs {
  codexBin: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  timeoutMs: number;
  onStart?: (h: RunHandle) => void;
  onThread?: (threadId: string) => void;
}

export interface CodexRunResult {
  run: RunResult;
  out: CodexTaskOutput;
  argv: string[];
}

const LAUNCHER_KEYS = ["HOME", "CODEX_HOME", "DISABLE_AUTOUPDATER"] as const;

export async function runCodexTask(o: CodexRunOptions): Promise<CodexRunResult> {
  const argv = codexTaskArgs(o);
  assertHardenedCodexArgs(argv, o.level);
  if (LAUNCHER_KEYS.some((k) => o.env[k] === undefined))
    throw new Error("refusing to start Codex: the task environment is not the launcher's");
  const h = startProcess({
    command: o.codexBin,
    args: argv,
    env: o.env,
    cwd: o.cwd,
    stdin: o.prompt,
    timeoutMs: o.timeoutMs,
    waitForTree: true,
    onLine: (stream, line) => {
      if (stream !== "stdout" || !o.onThread || !line.includes('"thread.started"')) return;
      try {
        const ev = JSON.parse(line) as { type?: unknown; thread_id?: unknown };
        if (ev.type === "thread.started" && typeof ev.thread_id === "string")
          o.onThread(ev.thread_id);
      } catch {
      }
    },
  });
  o.onStart?.(h);
  const run = await h.result;
  return { run, out: parseCodexTaskOutput(run.stdout), argv };
}
