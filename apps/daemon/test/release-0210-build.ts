// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnLeashed } from "./leash.js";

const TGZ = "baoboo-cli-0.2.10.tgz";
const BUDGET_MS = 10 * 60_000;
const CLEANUP_MS = 30_000;

export type PackCommands = (out: string, store: string) => string[][];
export type Release0210Build =
  { ok: true; tgz: string; reused: boolean } | { ok: false; reason: string };

export const RELEASE_PACK: PackCommands = (out, store) => [
  [
    "pnpm",
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
    "--store-dir",
    store,
    "--filter",
    "@baoboo/daemon...",
  ],
  [
    "pnpm",
    "--filter",
    "@baoboo/daemon",
    "pack:dist",
    "--out",
    out,
    "--no-shrinkwrap",
    "--unsigned",
  ],
];

export function release0210CacheRoot(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (env.BAOBOO_TEST_CACHE_DIR) return env.BAOBOO_TEST_CACHE_DIR;
  let main = repoRoot;
  try {
    const common = execFileSync(
      "git",
      ["-C", repoRoot, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    main = path.dirname(common);
  } catch {
  }
  return path.join(path.dirname(main), `.baoboo-test-cache-${process.getuid?.() ?? "user"}`);
}

const seconds = (ms: number): string => `${ms / 1000} s`;
const sha256 = (f: string): string =>
  crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (/^(VITEST|NODE_OPTIONS$|npm_|INIT_CWD$|PNPM_|XDG_)/i.test(k)) delete env[k];
  return env;
}

function buildEnv(stage: string): NodeJS.ProcessEnv {
  const at = (name: string): string => {
    const p = path.join(stage, name);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  const home = at("home");
  const tmp = at("tmp");
  return {
    ...cleanEnv(),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CACHE_HOME: at("xdg-cache"),
    XDG_CONFIG_HOME: at("xdg-config"),
    XDG_DATA_HOME: at("xdg-data"),
    XDG_STATE_HOME: at("xdg-state"),
    PNPM_HOME: at("pnpm-home"),
    npm_config_cache: at("npm-cache"),
  };
}

interface Ran {
  code: number | null;
  output: string;
  timedOut: boolean;
}
function run(argv: string[], cwd: string, deadline: number, env: NodeJS.ProcessEnv): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawnLeashed(
      argv[0]!,
      argv.slice(1),
      {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
      { maxMs: Math.max(0, deadline - Date.now()) + 60_000 },
    );
    let output = "";
    let timedOut = false;
    const take = (b: Buffer): void => {
      output = (output + b.toString("utf8")).slice(-2000);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(
      () => {
        timedOut = true;
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
        }
      },
      Math.max(0, deadline - Date.now()),
    );
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, output: e.message, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output: output.trim(), timedOut });
    });
  });
}

function prepareCacheRoot(root: string): string | undefined {
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(root);
    if (st.isSymbolicLink()) return `the test cache ${root} is a symbolic link`;
    if (!st.isDirectory()) return `the test cache ${root} is not a folder`;
    if (process.getuid && st.uid !== process.getuid())
      return `the test cache ${root} belongs to another user`;
    fs.chmodSync(root, 0o700);
    return undefined;
  } catch (e) {
    return `the test cache ${root} cannot be used: ${String(e)}`;
  }
}

function cached(dir: string, commit: string, lock: string): string | undefined {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Record<
      string,
      string
    >;
    const tgz = path.join(dir, TGZ);
    return m.commit === commit && m.lockfile === lock && m.tgz_sha256 === sha256(tgz)
      ? tgz
      : undefined;
  } catch {
    return undefined;
  }
}

function tryLock(lock: string): boolean {
  try {
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, "owner"), String(process.pid));
    return true;
  } catch {
    try {
      const owner = Number(fs.readFileSync(path.join(lock, "owner"), "utf8"));
      process.kill(owner, 0);
    } catch (e) {
      const gone = (e as NodeJS.ErrnoException).code === "ESRCH";
      const old = (() => {
        try {
          return Date.now() - fs.statSync(lock).mtimeMs > 60_000;
        } catch {
          return false;
        }
      })();
      if (gone || old) fs.rmSync(lock, { recursive: true, force: true });
    }
    return false;
  }
}

export async function ensureRelease0210(o: {
  repoRoot: string;
  cacheRoot: string;
  commit?: string;
  pack?: PackCommands;
  budgetMs?: number;
}): Promise<Release0210Build> {
  const commit = o.commit;
  if (!commit) return { ok: false, reason: "the released fixture is not in this source export" };
  const budgetMs = o.budgetMs ?? BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  const late = `the build of commit ${commit} did not finish within ${seconds(budgetMs)}`;
  const bad = prepareCacheRoot(o.cacheRoot);
  if (bad) return { ok: false, reason: bad };

  const gitEnv: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    HOME: o.cacheRoot,
    XDG_CONFIG_HOME: o.cacheRoot,
  };
  const blob = await run(
    ["git", "rev-parse", "--verify", "-q", `${commit}:pnpm-lock.yaml`],
    o.repoRoot,
    deadline,
    gitEnv,
  );
  const lockfile = blob.output.trim();
  if (blob.code !== 0 || !lockfile)
    return { ok: false, reason: `commit ${commit} (or its pnpm-lock.yaml) is not in this clone` };

  const pack = o.pack ?? RELEASE_PACK;
  const recipe = crypto
    .createHash("sha256")
    .update(JSON.stringify(pack("@OUT@", "@STORE@")))
    .digest("hex")
    .slice(0, 12);
  const entry = path.join(o.cacheRoot, `${commit}-${lockfile.slice(0, 16)}-${recipe}`);
  const lock = `${entry}.lock`;
  for (;;) {
    const hit = cached(entry, commit, lockfile);
    if (hit) return { ok: true, tgz: hit, reused: true };
    if (tryLock(lock)) break;
    if (Date.now() >= deadline) return { ok: false, reason: late };
    await new Promise((r) => setTimeout(r, 100));
  }

  const stage = fs.mkdtempSync(path.join(o.cacheRoot, "build-"));
  const wt = path.join(stage, "wt");
  const out = path.join(stage, "out");
  try {
    const hit = cached(entry, commit, lockfile);
    if (hit) return { ok: true, tgz: hit, reused: true };
    const add = await run(
      ["git", "worktree", "add", "--detach", "--quiet", wt, commit],
      o.repoRoot,
      deadline,
      gitEnv,
    );
    if (add.code !== 0)
      return { ok: false, reason: add.timedOut ? late : `git worktree add failed: ${add.output}` };
    const env = buildEnv(stage);
    for (const argv of pack(out, path.join(stage, "store"))) {
      const r = await run(argv, wt, deadline, env);
      if (r.timedOut) return { ok: false, reason: late };
      if (r.code !== 0)
        return { ok: false, reason: `\`${argv.join(" ")}\` failed (exit ${r.code}): ${r.output}` };
    }
    const built = path.join(out, "dl", TGZ);
    if (!fs.existsSync(built)) return { ok: false, reason: `the build wrote no ${TGZ}` };
    const ready = path.join(stage, "ready");
    fs.mkdirSync(ready);
    fs.copyFileSync(built, path.join(ready, TGZ));
    fs.writeFileSync(
      path.join(ready, "manifest.json"),
      JSON.stringify({ commit, lockfile, tgz_sha256: sha256(built) }, null, 1),
    );
    fs.rmSync(entry, { recursive: true, force: true });
    fs.renameSync(ready, entry);
    return { ok: true, tgz: path.join(entry, TGZ), reused: false };
  } finally {
    const until = Date.now() + CLEANUP_MS;
    await run(["git", "worktree", "remove", "--force", wt], o.repoRoot, until, gitEnv);
    fs.rmSync(stage, { recursive: true, force: true });
    await run(["git", "worktree", "prune"], o.repoRoot, until, gitEnv);
    fs.rmSync(lock, { recursive: true, force: true });
  }
}
