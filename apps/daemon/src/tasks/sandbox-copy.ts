// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync } from "../core/host-spawn.js";
import { SECRET_FILE_NAMES } from "../session-bind/guard.js";
import { registerOwnSecret } from "../core/own-secrets.js";

export const TASK_BASE_NAME = "baoboo-tasks";
export const OWNER_MARKER = ".baoboo-owner";
export const OUTBOX = ".baoboo-out";
export const OUTBOX_SENTENCE = `Put files for the chat in ./${OUTBOX}/. After the run, Baoboo checks up to 10 plain files, in folders at most 2 levels deep inside it, with limits of 25 MiB per file and 50 MiB in total, and tries to send the ones that pass to the chat this request came from, separately from your answer. Links and files over those limits are not sent. A file that may contain a password or key waits for the owner to review it.`;
export const COPY_CACHE = ".baoboo-cache";
export const COPY_TOOL = ".baoboo-tool";
export const DEPS_COPY_MS = 120_000;
export const DEPS_DEPTH = 4;
const GIT_MS = 120_000;
const FORK_KEY = /^[0-9a-f]{32}$/;

export class CopyError extends Error {
  constructor(
    readonly code:
      | "not_git_root"
      | "not_git"
      | "bad_base"
      | "exists"
      | "clone"
      | "sync"
      | "snapshot"
      | "unsafe_entry",
    message: string,
  ) {
    super(message);
  }
}

export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
    HOME: "/var/empty",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LANG: "C",
    ...extra,
  };
}

const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

export interface ExecOut {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export function run(
  cmd: string,
  args: string[],
  o: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: Buffer },
): Promise<ExecOut> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      {
        cwd: o.cwd,
        env: o.env ?? gitEnv(),
        timeout: o.timeoutMs ?? GIT_MS,
        maxBuffer: 256 * 1024 * 1024,
        encoding: "buffer",
        killSignal: "SIGKILL",
      },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? ((err as { code: number }).code as number)
            : err
              ? 1
              : 0;
        resolve({ code, stdout: stdout as Buffer, stderr: String(stderr ?? "") });
      },
    );
    if (o.input !== undefined) child.stdin?.end(o.input);
  });
}

export function runSync(
  cmd: string,
  args: string[],
  o: { cwd: string; env?: NodeJS.ProcessEnv },
): { code: number; stdout: Buffer } {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd: o.cwd,
      env: o.env ?? gitEnv(),
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }) as Buffer;
    return { code: 0, stdout };
  } catch (e) {
    const err = e as { status?: number; stdout?: Buffer };
    return {
      code: typeof err.status === "number" ? err.status : 1,
      stdout: err.stdout ?? Buffer.alloc(0),
    };
  }
}

const git = (cwd: string, args: string[], o: { input?: Buffer; env?: NodeJS.ProcessEnv } = {}) =>
  run("git", [...SAFE_GIT, ...args], { cwd, ...o });

const nulList = (b: Buffer): string[] => b.toString("utf8").split("\0").filter(Boolean);

export interface CopyPlace {
  base: string;
  forkKey: string;
  root: string;
  work: string;
  task: string;
}

export const placeFor = (base: string, forkKey: string): CopyPlace => {
  if (!FORK_KEY.test(forkKey)) throw new CopyError("bad_base", "bad fork key");
  const root = path.join(base, forkKey);
  return { base, forkKey, root, work: path.join(root, "work"), task: path.join(root, "task") };
};

export function ensureBase(cacheDir: string, uid: number = process.getuid?.() ?? -1): string {
  const realCache = fs.realpathSync(cacheDir);
  const base = path.join(realCache, TASK_BASE_NAME);
  try {
    fs.mkdirSync(base, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const st = fs.lstatSync(base);
  if (!st.isDirectory() || st.isSymbolicLink())
    throw new CopyError("bad_base", "the task folder is not a plain folder");
  if (uid >= 0 && st.uid !== uid) throw new CopyError("bad_base", "the task folder is not ours");
  if ((st.mode & 0o077) !== 0) throw new CopyError("bad_base", "the task folder is open to others");
  return base;
}

export function createPlace(base: string, forkKey: string, token: string): CopyPlace {
  const p = placeFor(base, forkKey);
  try {
    fs.mkdirSync(p.root, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      throw new CopyError("exists", "a copy for this chat already exists");
    throw e;
  }
  fs.mkdirSync(p.task, { mode: 0o700 });
  fs.writeFileSync(path.join(p.task, OWNER_MARKER), `${forkKey}\n${token}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  return p;
}

export function provenOurs(base: string, forkKey: string, token: string): boolean {
  if (!FORK_KEY.test(forkKey) || !/^[0-9a-f]{64}$/.test(token)) return false;
  try {
    const b = fs.lstatSync(base);
    if (!b.isDirectory() || b.isSymbolicLink()) return false;
    const p = placeFor(base, forkKey);
    const r = fs.lstatSync(p.root);
    if (!r.isDirectory() || r.isSymbolicLink()) return false;
    if (fs.realpathSync(p.root) !== path.join(fs.realpathSync(base), forkKey)) return false;
    const t = fs.lstatSync(p.task);
    if (!t.isDirectory() || t.isSymbolicLink()) return false;
    const m = path.join(p.task, OWNER_MARKER);
    const ms = fs.lstatSync(m);
    if (!ms.isFile() || ms.isSymbolicLink()) return false;
    const text = fs.readFileSync(m, "utf8");
    return crypto.timingSafeEqual(
      Buffer.from(text.padEnd(200).slice(0, 200)),
      Buffer.from(`${forkKey}\n${token}\n`.padEnd(200).slice(0, 200)),
    );
  } catch {
    return false;
  }
}

export function removePlace(
  base: string,
  forkKey: string,
  token: string,
): "removed" | "not_proven" | "absent" | "error" {
  try {
    fs.lstatSync(path.join(base, forkKey));
  } catch {
    return "absent";
  }
  if (!provenOurs(base, forkKey, token)) return "not_proven";
  try {
    fs.rmSync(path.join(base, forkKey), { recursive: true, force: true, maxRetries: 2 });
    return "removed";
  } catch {
    return "error";
  }
}

export const newOwnerToken = (): string => {
  const t = crypto.randomBytes(32).toString("hex");
  registerOwnSecret(t);
  return t;
};

export interface PrepareResult {
  baseCommit: string;
  baseTree: string;
  dirty: boolean;
  withheld: string[];
  skipped: string[];
  deps: { copied: string[]; note?: "timeout" | "failed" };
  timings: Record<string, number>;
}

export async function gitRoot(project: string): Promise<string> {
  const r = await git(project, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) throw new CopyError("not_git", "the project is not a git repository");
  const top = fs.realpathSync(r.stdout.toString("utf8").trim());
  if (top !== fs.realpathSync(project))
    throw new CopyError("not_git_root", "the project is not the top folder of its repository");
  const head = await git(project, ["rev-parse", "--verify", "-q", "HEAD"]);
  if (head.code !== 0) throw new CopyError("not_git", "the repository has no commit yet");
  return top;
}

async function stepClone(project: string, work: string): Promise<void> {
  const r = await run(
    "git",
    ["clone", "-q", "--depth", "1", "--no-tags", `file://${project}`, work],
    { cwd: path.dirname(work) },
  );
  if (r.code !== 0) throw new CopyError("clone", "the project could not be copied");
  const rm = await run("git", ["remote", "remove", "origin"], { cwd: work });
  if (rm.code !== 0) throw new CopyError("clone", "the copy's origin could not be removed");
}

function removeInCopy(work: string, rel: string): void {
  const target = path.join(work, rel);
  if (!target.startsWith(work + path.sep)) throw new CopyError("unsafe_entry", "bad path");
  let d = work;
  for (const part of rel.split("/").slice(0, -1)) {
    d = path.join(d, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(d);
    } catch {
      return;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return;
  }
  try {
    const st = fs.lstatSync(target);
    if (st.isDirectory() && !st.isSymbolicLink()) fs.rmSync(target, { recursive: true });
    else fs.unlinkSync(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

async function stepSync(
  project: string,
  work: string,
  taskDir: string,
): Promise<{ dirty: boolean; skipped: string[] }> {
  const del1 = await git(project, ["ls-files", "-z", "--deleted"]);
  const del2 = await git(project, [
    "diff",
    "--cached",
    "--no-renames",
    "--name-only",
    "-z",
    "--diff-filter=D",
  ]);
  if (del1.code !== 0 || del2.code !== 0)
    throw new CopyError("sync", "the project's changes could not be read");
  const deleted = [...new Set([...nulList(del1.stdout), ...nulList(del2.stdout)])];
  for (const rel of deleted) removeInCopy(work, rel);
  const ls = await git(project, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (ls.code !== 0) throw new CopyError("sync", "the project's files could not be listed");
  const keep: string[] = [];
  const skipped: string[] = [];
  for (const rel of [...new Set(nulList(ls.stdout))]) {
    if (rel.split("/").includes("..") || rel.startsWith("/")) {
      skipped.push(rel);
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(path.join(project, rel));
    } catch {
      continue;
    }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      skipped.push(rel);
      continue;
    }
    keep.push(rel);
  }
  const list = path.join(taskDir, "sync-files.z");
  fs.writeFileSync(list, keep.map((k) => `${k}\0`).join(""), { mode: 0o600 });
  try {
    const r = await run("rsync", ["-a", "--from0", `--files-from=${list}`, "./", `${work}/`], {
      cwd: project,
      env: gitEnv(),
    });
    if (r.code !== 0)
      throw new CopyError("sync", `the project's files could not be copied (${r.code})`);
  } finally {
    fs.rmSync(list, { force: true });
  }
  const st = await git(project, ["status", "--porcelain", "-z", "--untracked-files=normal"]);
  return { dirty: st.code !== 0 || st.stdout.length > 0 || deleted.length > 0, skipped };
}

export function withholdSecrets(work: string, limit = 2_000_000): string[] {
  const out: string[] = [];
  let seen = 0;
  const walk = (dir: string, rel: string): void => {
    let es: fs.Dirent[];
    try {
      es = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es) {
      if (++seen > limit) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && e.name === ".git") continue;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (SECRET_FILE_NAMES.test(r)) {
        fs.unlinkSync(path.join(dir, e.name));
        out.push(r);
      }
    }
  };
  walk(work, "");
  return out.sort();
}

export function findDeps(project: string, depth = DEPS_DEPTH): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, d: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name === ".git") continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === "node_modules") out.push(r);
      else if (d < depth) walk(path.join(dir, e.name), r, d + 1);
    }
  };
  walk(project, "", 1);
  return out.sort();
}

async function stepDeps(
  project: string,
  work: string,
  deadline: number,
): Promise<PrepareResult["deps"]> {
  const copied: string[] = [];
  const same = fs.statSync(project).dev === fs.statSync(work).dev;
  for (const rel of findDeps(project)) {
    const parent = path.join(work, path.dirname(rel));
    try {
      const ps = fs.lstatSync(parent);
      if (!ps.isDirectory() || ps.isSymbolicLink()) continue;
    } catch {
      continue;
    }
    const dst = path.join(work, rel);
    if (fs.existsSync(dst)) continue;
    const left = deadline - Date.now();
    if (left <= 0) return { copied, note: "timeout" };
    const r = await run(
      "/bin/cp",
      same ? ["-cR", path.join(project, rel), dst] : ["-R", path.join(project, rel), dst],
      {
        cwd: work,
        env: gitEnv(),
        timeoutMs: left,
      },
    );
    if (r.code !== 0) {
      fs.rmSync(dst, { recursive: true, force: true });
      return { copied, note: Date.now() >= deadline ? "timeout" : "failed" };
    }
    copied.push(rel);
  }
  return { copied };
}

function stepOutbox(work: string): void {
  for (const d of [OUTBOX, COPY_CACHE]) {
    fs.rmSync(path.join(work, d), { recursive: true, force: true });
    fs.mkdirSync(path.join(work, d), { mode: 0o700 });
  }
  const ex = path.join(work, ".git", "info", "exclude");
  fs.mkdirSync(path.dirname(ex), { recursive: true });
  fs.appendFileSync(ex, `\n/${OUTBOX}/\n/${COPY_CACHE}/\n/${COPY_TOOL}/\n`);
}

export const snapDirOf = (taskDir: string): string => path.join(taskDir, "snap.git");

export async function initSnapshots(taskDir: string): Promise<string> {
  const dir = snapDirOf(taskDir);
  const r = await run("git", ["init", "-q", "--bare", dir], { cwd: taskDir });
  if (r.code !== 0) throw new CopyError("snapshot", "the snapshot store could not be made");
  fs.mkdirSync(path.join(dir, "info"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "info", "exclude"),
    `node_modules/\n/${OUTBOX}/\n/${COPY_CACHE}/\n/${COPY_TOOL}/\n`,
  );
  return dir;
}

export const snapEnv = (snapDir: string, work: string, index?: string): NodeJS.ProcessEnv =>
  gitEnv({
    GIT_DIR: snapDir,
    GIT_WORK_TREE: work,
    ...(index ? { GIT_INDEX_FILE: index } : {}),
    GIT_CEILING_DIRECTORIES: path.dirname(work),
  });

export async function snapshot(work: string, taskDir: string): Promise<string> {
  const snap = snapDirOf(taskDir);
  const idx = path.join(taskDir, `index-${crypto.randomBytes(6).toString("hex")}`);
  try {
    const env = snapEnv(snap, work, idx);
    const add = await git(work, ["-c", "core.bare=false", "add", "-A", "--", "."], { env });
    if (add.code !== 0) throw new CopyError("snapshot", "the copy could not be read");
    const wt = await git(work, ["-c", "core.bare=false", "write-tree"], { env });
    const tree = wt.stdout.toString("utf8").trim();
    if (wt.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree))
      throw new CopyError("snapshot", "the copy's state could not be recorded");
    return tree;
  } finally {
    fs.rmSync(idx, { force: true });
  }
}

export function treeFiles(work: string, taskDir: string, tree: string): string[] {
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new CopyError("snapshot", "bad tree");
  const r = runSync("git", ["ls-tree", "-r", "-z", "--name-only", "--full-tree", tree], {
    env: snapEnv(snapDirOf(taskDir), work),
    cwd: work,
  });
  if (r.code !== 0) throw new CopyError("snapshot", "the copy's file list could not be read");
  return r.stdout.toString("utf8").split("\0").filter(Boolean);
}

export function hardLinkedInTree(
  work: string,
  taskDir: string,
  tree: string,
): string[] | undefined {
  let files: string[];
  try {
    files = treeFiles(work, taskDir, tree);
  } catch {
    return undefined;
  }
  const out: string[] = [];
  for (const rel of files) {
    try {
      const st = fs.lstatSync(path.join(work, rel));
      if (st.isFile() && st.nlink > 1) out.push(rel);
    } catch {
    }
  }
  return out.sort();
}

export async function prepareCopy(project: string, place: CopyPlace): Promise<PrepareResult> {
  const t: Record<string, number> = {};
  const at = () => Date.now();
  let s = at();
  await gitRoot(project);
  await stepClone(project, place.work);
  t.clone_ms = at() - s;
  s = at();
  const head = await git(place.work, ["rev-parse", "HEAD"]);
  const baseCommit = head.stdout.toString("utf8").trim();
  const sync = await stepSync(project, place.work, place.task);
  t.sync_ms = at() - s;
  s = at();
  const deps = await stepDeps(project, place.work, at() + DEPS_COPY_MS);
  t.deps_ms = at() - s;
  const withheld = withholdSecrets(place.work);
  stepOutbox(place.work);
  s = at();
  await initSnapshots(place.task);
  const baseTree = await snapshot(place.work, place.task);
  t.snapshot_ms = at() - s;
  return {
    baseCommit,
    baseTree,
    dirty: sync.dirty,
    withheld,
    skipped: sync.skipped,
    deps,
    timings: t,
  };
}
