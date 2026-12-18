// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFile, execFileSync } from "../core/host-spawn.js";
import { parseLsofExes, processInfo, type ProcInfo } from "../core/proc.js";
import { assertNotRealCodexHomeInTests } from "./codex-test-guard.js";
import fs from "node:fs";
import path from "node:path";
import { escapesUp } from "../core/paths.js";

export type HolderKind =
  "shared_server" | "tui_private" | "desktop_app" | "other" | "none" | "unknown";

export interface HolderFacts {
  kind: HolderKind;
  pid: number | null;
  startedAt: string | null;
  exe: string | null;
  exeInode: number | null;
  inodeMatches: boolean;
  version: string | null;
  detail?: string;
}

const LSOF = "/usr/sbin/lsof";
export const HOLDER_LSOF_MS = 30_000;
const THREAD_ID = /^[0-9A-Za-z][0-9A-Za-z-]{7,63}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export interface HolderDeps {
  platform?: NodeJS.Platform;
  lsofFile?: (file: string) => string | undefined | Promise<string | undefined>;
  lsofText?: (pid: number) => string | undefined;
  processInfo?: (pid: number) => ProcInfo;
  commandLine?: (pid: number) => string | undefined;
  inodeOf?: (file: string) => number | undefined;
  runVersion?: (exe: string) => string | undefined;
  fileId?: (file: string) => FileId | undefined;
}

const unknown = (detail: string, base: Partial<HolderFacts> = {}): HolderFacts => ({
  kind: "unknown",
  pid: null,
  startedAt: null,
  exe: null,
  exeInode: null,
  inodeMatches: false,
  version: null,
  ...base,
  detail,
});
const none = (detail: string): HolderFacts => ({ ...unknown(detail), kind: "none" });

export interface FileId {
  dev: bigint;
  ino: bigint;
}
export function fileIdOf(file: string): FileId | undefined {
  try {
    const st = fs.statSync(file, { bigint: true });
    return { dev: st.dev, ino: st.ino };
  } catch {
    return undefined;
  }
}
const big = (v: string, hex: boolean): bigint | undefined => {
  if (!(hex ? /^0x[0-9a-f]+$/i : /^\d+$/).test(v)) return undefined;
  try {
    return BigInt(v);
  } catch {
    return undefined;
  }
};

export function parseLsofHolders(
  out: string,
  id: FileId,
): { holders: number[]; others: number } | undefined {
  const pids = new Set<number>();
  let others = 0;
  let pid: number | undefined;
  let dev: bigint | undefined;
  let ino: bigint | undefined;
  for (const line of out.split("\n")) {
    if (line === "") continue;
    const k = line[0];
    const v = line.slice(1);
    if (k === "p") {
      pid = Number(v);
      if (!Number.isInteger(pid) || pid <= 0) return undefined;
    } else if (k === "f") {
      dev = undefined;
      ino = undefined;
    } else if (k === "D") dev = big(v, true);
    else if (k === "i") ino = big(v, false);
    else if (k === "n") {
      if (pid === undefined) return undefined;
      if (dev !== undefined && ino !== undefined && dev === id.dev && ino === id.ino) pids.add(pid);
      else others++;
      dev = undefined;
      ino = undefined;
    }
  }
  return { holders: [...pids], others };
}

export function parseLsofTextInode(
  out: string,
  pid: number,
): { exe: string; inode: number } | undefined {
  const exe = parseLsofExes(out).get(pid);
  if (!exe) return undefined;
  let cur: number | undefined;
  let inode: number | undefined;
  for (const line of out.split("\n")) {
    const k = line[0];
    const v = line.slice(1);
    if (k === "p") {
      cur = Number(v);
      inode = undefined;
    } else if (k === "f") inode = undefined;
    else if (k === "i") inode = Number(v);
    else if (k === "n" && cur === pid) {
      return v === exe && inode !== undefined && Number.isSafeInteger(inode) && inode > 0
        ? { exe, inode }
        : undefined;
    }
  }
  return undefined;
}

export function versionFromUserAgent(userAgent: unknown): string | null {
  if (typeof userAgent !== "string") return null;
  const i = userAgent.indexOf("/");
  if (i <= 0) return null;
  const v = userAgent.slice(i + 1).split(/\s/, 1)[0] ?? "";
  return VERSION.test(v) ? v : null;
}

export function versionFromCli(out: string | undefined): string | null {
  const m = /^codex(?:-cli)?\s+(\S+)\s*$/m.exec((out ?? "").trim());
  return m && VERSION.test(m[1]!) ? m[1]! : null;
}

const NON_TUI = new Set([
  "agents", "exec", "e", "review", "login", "logout", "mcp", "mcp-server", "plugin", "app-server", "remote-control", "app",
  "completion", "update", "doctor", "sandbox", "debug", "apply", "a", "queue", "archive", "delete", "migrate-rollouts",
  "migrate-nfs-db", "unarchive", "cloud", "exec-server", "features", "help", "proto",
]); // prettier-ignore
const VALUE_OPTS = new Set([
  "-c", "--config", "--enable", "--disable", "--remote", "--remote-auth-token-env", "-i", "--image", "-m", "--model",
  "--local-provider", "-p", "--profile", "-s", "--sandbox", "-C", "--cd", "--add-dir", "-a", "--ask-for-approval",
]); // prettier-ignore

export function firstPositional(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") return args[i + 1];
    if (a.startsWith("-")) {
      if (VALUE_OPTS.has(a)) i++;
      continue;
    }
    return a;
  }
  return undefined;
}

const isCodexExe = (exe: string): boolean => path.basename(exe) === "codex";
const DESKTOP = /\/ChatGPT\.app\/Contents\/Resources\/codex-cli\//;

function realish(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
const inside = (child: string, root: string): boolean => {
  const rel = path.relative(root, child);
  return rel !== "" && !escapesUp(rel) && !path.isAbsolute(rel);
};

export function argsAfterProgram(commandLine: string, exe: string): string[] | undefined {
  const line = commandLine.replace(/\s+$/, "");
  const split = (rest: string) => (rest.trim() === "" ? [] : rest.trim().split(/\s+/));
  if (line === exe || line.startsWith(exe + " ")) return split(line.slice(exe.length));
  const realExe = realish(exe);
  for (let i = line.indexOf(" "); ; i = line.indexOf(" ", i + 1)) {
    const prefix = i < 0 ? line : line.slice(0, i);
    if (prefix.includes("/") && realish(prefix) === realExe)
      return split(i < 0 ? "" : line.slice(i));
    if (i < 0) break;
  }
  const first = line.trimStart().split(/\s+/, 1)[0] ?? "";
  if (first !== "" && !first.includes("/")) return split(line.trimStart().slice(first.length));
  return undefined;
}

export function classifyHolder(
  codexHome: string,
  exe: string,
  commandLine: string | undefined,
): HolderKind {
  if (!isCodexExe(exe)) return "other";
  if (DESKTOP.test(exe)) return "desktop_app";
  const args = commandLine === undefined ? undefined : argsAfterProgram(commandLine, exe);
  if (args === undefined) return "other";
  const sub = firstPositional(args);
  const managedRoot = path.join(realish(codexHome), "packages", "app-server-daemon");
  if (sub === "app-server") {
    return inside(exe, managedRoot) && args.includes("--managed-daemon")
      ? "shared_server"
      : "other";
  }
  if (sub === undefined || sub === "resume" || sub === "fork" || !NON_TUI.has(sub))
    return "tui_private";
  return "other";
}

export function findHolder(
  codexHome: string,
  threadId: string,
  deps: HolderDeps = {},
): Promise<HolderFacts> {
  assertNotRealCodexHomeInTests(codexHome);
  return holderOf(codexHome, threadId, deps);
}

async function holderOf(
  codexHome: string,
  threadId: string,
  deps: HolderDeps,
): Promise<HolderFacts> {
  if (!THREAD_ID.test(threadId)) return unknown("not a thread id");
  const plat = deps.platform ?? process.platform;
  if (plat !== "darwin" && !deps.lsofFile)
    return unknown("holder lookup is measured on macOS only");
  const lock = path.join(codexHome, "thread-writer-locks", `${threadId}.lock`);
  try {
    fs.lstatSync(lock);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT"
      ? none("no lock file")
      : unknown("lock file unreadable");
  }
  const id = (deps.fileId ?? fileIdOf)(lock);
  if (!id) return unknown("lock file unreadable");
  const out = await (deps.lsofFile ?? runLsofFile)(lock);
  if (out === undefined) return unknown("lsof failed");
  const parsed = parseLsofHolders(out, id);
  if (parsed === undefined) return unknown("lsof output not understood");
  if (parsed.others > 0) return unknown("lsof listed a file that is not this lock file");
  const pids = parsed.holders;
  if (pids.length === 0) return none("no process has the lock file open");
  if (pids.length > 1) return unknown("more than one process has the lock file open");
  const pid = pids[0]!;

  const info = (deps.processInfo ?? processInfo)(pid);
  if (!info.alive) return unknown("holder exited while being read", { pid });
  if (info.startEpochMs === undefined) return unknown("holder start time unreadable", { pid });
  const startedAt = new Date(info.startEpochMs).toISOString();
  const txt = (deps.lsofText ?? runLsofText)(pid);
  const run = txt === undefined ? undefined : parseLsofTextInode(txt, pid);
  if (!run) return unknown("holder executable unreadable", { pid, startedAt });
  const onDisk = (deps.inodeOf ?? inodeOf)(run.exe);
  const inodeMatches = onDisk !== undefined && onDisk === run.inode;
  const kind = classifyHolder(codexHome, run.exe, (deps.commandLine ?? commandLineOf)(pid));
  let version: string | null = null;
  if (inodeMatches && (kind === "tui_private" || kind === "desktop_app"))
    version = versionFromCli((deps.runVersion ?? runVersion)(run.exe));
  const again = (deps.processInfo ?? processInfo)(pid);
  if (!again.alive || again.startEpochMs !== info.startEpochMs)
    return unknown("holder changed while being read", { pid });
  const facts = { pid, startedAt, exe: run.exe, exeInode: run.inode, inodeMatches, version };
  if (!inodeMatches)
    return {
      ...facts,
      kind: "unknown",
      version: null,
      detail: `executable replaced since start (was ${kind})`,
    };
  return { kind, ...facts };
}

export function applyServerVersion(facts: HolderFacts, serverVersion: string | null): HolderFacts {
  if (facts.kind !== "shared_server") return facts;
  return { ...facts, version: serverVersion && VERSION.test(serverVersion) ? serverVersion : null };
}

export async function findHolderWithVersion(
  codexHome: string,
  threadId: string,
  o: {
    deps?: HolderDeps;
    serverInfo: () => Promise<{ serverVersion: string | null; socketPath: string }>;
    hasSocket?: (pid: number, socketPath: string) => boolean;
  },
): Promise<HolderFacts> {
  const f = await findHolder(codexHome, threadId, o.deps);
  if (f.kind !== "shared_server") return f;
  try {
    const s = await o.serverInfo();
    return f.pid !== null && (o.hasSocket ?? pidHasSocket)(f.pid, s.socketPath)
      ? applyServerVersion(f, s.serverVersion)
      : f;
  } catch {
    return f;
  }
}


function lsof(args: string[]): string | undefined {
  try {
    return execFileSync(LSOF, args, {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    const x = e as { status?: unknown; stdout?: unknown; stderr?: unknown };
    const so = typeof x.stdout === "string" ? x.stdout : "";
    const se = typeof x.stderr === "string" ? x.stderr : "";
    if (x.status === 1 && se.trim() === "") return so;
    return undefined;
  }
}
export function runLsofFile(
  file: string,
  o: { lsof?: string; ms?: number } = {},
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let stopped = false;
    const child = execFile(
      o.lsof ?? LSOF,
      ["-w", "-n", "-P", "-F", "pDin", "--", file],
      { encoding: "utf8", killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        clearTimeout(timer);
        if (stopped) return resolve(undefined);
        if (!err) return resolve(String(stdout));
        const silent = (err as { code?: unknown }).code === 1 && String(stderr).trim() === "";
        resolve(silent ? String(stdout) : undefined);
      },
    );
    child.stdin?.end();
    const timer = setTimeout(() => {
      stopped = true;
      child.kill("SIGKILL");
    }, o.ms ?? HOLDER_LSOF_MS);
  });
}
const runLsofText = (pid: number): string | undefined =>
  lsof(["-w", "-n", "-P", "-a", "-p", String(pid), "-d", "txt", "-F", "pcin"]);

export function pidHasSocket(
  pid: number,
  socketPath: string,
  run: (args: string[]) => string | undefined = lsof,
): boolean {
  const out = run(["-w", "-n", "-P", "-a", "-p", String(pid), "-U", "-F", "pn"]);
  if (out === undefined) return false;
  const want = realish(socketPath);
  let cur: number | undefined;
  for (const line of out.split("\n")) {
    if (line[0] === "p") cur = Number(line.slice(1));
    else if (line[0] === "n" && cur === pid && line[1] === "/" && realish(line.slice(1)) === want)
      return true;
  }
  return false;
}

function commandLineOf(pid: number): string | undefined {
  try {
    const out = execFileSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function inodeOf(file: string): number | undefined {
  try {
    return fs.statSync(file).ino;
  } catch {
    return undefined;
  }
}

function runVersion(exe: string): string | undefined {
  try {
    return execFileSync(exe, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}
