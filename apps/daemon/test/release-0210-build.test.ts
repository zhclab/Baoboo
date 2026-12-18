// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { pidFromFile } from "./pid-file.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RELEASE_PACK,
  ensureRelease0210,
  release0210CacheRoot,
  type PackCommands,
} from "./release-0210-build.js";
import { release0210Tgz } from "./release-0210.js";
import { expectEvery } from "./every.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rel0210-")));
  dirs.push(d);
  return d;
};
const git = (cwd: string, ...a: string[]): string =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();

function repo(): { root: string; commit: (lock: string) => string } {
  const root = tmp();
  git(root, "init", "-q", "-b", "main");
  const commit = (lock: string): string => {
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), lock);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", `lock ${lock}`);
    return git(root, "rev-parse", "HEAD");
  };
  return { root, commit };
}
const fakePack =
  (counter: string, body = "tarball"): PackCommands =>
  (out) => [
    [
      "sh",
      "-c",
      `echo run >> "${counter}"; mkdir -p "${out}/dl"; printf '${body}' > "${out}/dl/baoboo-cli-0.2.10.tgz"`,
    ],
  ];
const runs = (f: string): number =>
  fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").length : 0;
const worktrees = (root: string): number =>
  git(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree ")).length;

describe("the released 0.2.10 fixture is built from its commit", () => {
  it("builds once in a temporary worktree that is gone afterwards, then reuses the cache", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const cacheRoot = path.join(tmp(), "cache");
    const counter = path.join(tmp(), "n");
    const o = { repoRoot: r.root, cacheRoot, commit, pack: fakePack(counter) };
    const a = await ensureRelease0210(o);
    expect(a).toMatchObject({ ok: true, reused: false });
    expect(worktrees(r.root)).toBe(1);
    expect(fs.readdirSync(cacheRoot).filter((f) => f.startsWith("build-"))).toEqual([]);
    const b = await ensureRelease0210(o);
    expect(b).toMatchObject({ ok: true, reused: true });
    expect(runs(counter)).toBe(1);
    expect(a.ok && fs.readFileSync(a.tgz, "utf8")).toBe("tarball");
    expect(fs.statSync(cacheRoot).mode & 0o777).toBe(0o700);
  });

  it("another lockfile at the commit is another build; a damaged cached tarball is built again", async () => {
    const r = repo();
    const first = r.commit("lock-a");
    const second = r.commit("lock-b");
    const cacheRoot = path.join(tmp(), "cache");
    const counter = path.join(tmp(), "n");
    const a = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot,
      commit: first,
      pack: fakePack(counter),
    });
    const b = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot,
      commit: second,
      pack: fakePack(counter),
    });
    expect(runs(counter)).toBe(2);
    expect(a.ok && b.ok && a.tgz !== b.tgz).toBe(true);
    fs.writeFileSync(a.ok ? a.tgz : "", "damaged");
    const c = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot,
      commit: first,
      pack: fakePack(counter),
    });
    expect(c).toMatchObject({ ok: true, reused: false });
    expect(c.ok && fs.readFileSync(c.tgz, "utf8")).toBe("tarball");
  });

  it("another build recipe is another build: a tarball made the old way is never reused", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const cacheRoot = path.join(tmp(), "cache");
    const counter = path.join(tmp(), "n");
    const a = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot,
      commit,
      pack: fakePack(counter, "one"),
    });
    const b = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot,
      commit,
      pack: fakePack(counter, "two"),
    });
    expect(b).toMatchObject({ ok: true, reused: false });
    expect(a.ok && b.ok && a.tgz !== b.tgz).toBe(true);
    expect(b.ok && fs.readFileSync(b.tgz, "utf8")).toBe("two");
  });

  it("the real recipe packs the way the release did: through the package's own pack:dist, from its folder", () => {
    const pack = RELEASE_PACK("/out", "/store").at(-1)!;
    expect(pack.slice(0, 4)).toEqual(["pnpm", "--filter", "@baoboo/daemon", "pack:dist"]);
    expect(pack).toEqual(
      expect.arrayContaining(["--out", "/out", "--no-shrinkwrap", "--unsigned"]),
    );
  });

  it("two runs at the same time build once", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const cacheRoot = path.join(tmp(), "cache");
    const counter = path.join(tmp(), "n");
    const pack: PackCommands = (out) => [["sh", "-c", "sleep 0.3"], ...fakePack(counter)(out, "")];
    const o = { repoRoot: r.root, cacheRoot, commit, pack };
    const got = await Promise.all([ensureRelease0210(o), ensureRelease0210(o)]);
    expectEvery(got, (x) => x.ok, "concurrent builds", { count: 2 });
    expect(runs(counter)).toBe(1);
    expect(worktrees(r.root)).toBe(1);
  });

  it("a build that fails says why, caches nothing and removes its worktree", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const cacheRoot = path.join(tmp(), "cache");
    const got = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot,
      commit,
      pack: () => [["sh", "-c", "echo the registry is out of reach >&2; exit 7"]],
    });
    expect(got.ok).toBe(false);
    expect(!got.ok && got.reason).toMatch(/exit 7[\s\S]*the registry is out of reach/);
    expect(worktrees(r.root)).toBe(1);
    expect(fs.readdirSync(cacheRoot).filter((f) => !f.startsWith("."))).toEqual([]);
  });

  it("a commit this clone does not have is named in the reason; nothing is built", async () => {
    const r = repo();
    r.commit("lock-a");
    const counter = path.join(tmp(), "n");
    const commit = "0123456789012345678901234567890123456789";
    const got = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot: path.join(tmp(), "cache"),
      commit,
      pack: fakePack(counter),
    });
    expect(!got.ok && got.reason).toContain(commit);
    expect(runs(counter)).toBe(0);
  });

  it("the time is bounded: a build that hangs is killed with everything it started", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const pidFile = path.join(tmp(), "pid");
    const got = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot: path.join(tmp(), "cache"),
      commit,
      budgetMs: 1500,
      pack: () => [["sh", "-c", `sleep 60 & echo $! > "${pidFile}"; wait`]],
    });
    expect(!got.ok && got.reason).toMatch(/did not finish within 1\.5 s/);
    expect(worktrees(r.root)).toBe(1);
    const pid = pidFromFile(pidFile);
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      })
      .toBe(false);
  });

  it("a cache folder that is a symbolic link is refused", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const base = tmp();
    fs.mkdirSync(path.join(base, "elsewhere"));
    fs.symlinkSync(path.join(base, "elsewhere"), path.join(base, "cache"));
    const got = await ensureRelease0210({
      repoRoot: r.root,
      cacheRoot: path.join(base, "cache"),
      commit,
      pack: fakePack(path.join(base, "n")),
    });
    expect(!got.ok && got.reason).toMatch(/symbolic link/);
    expect(fs.readdirSync(path.join(base, "elsewhere"))).toEqual([]);
  });
});

describe("the build stays away from the real home and the system disk (review, PROVEN on the Mac)", () => {
  it("every program of the build gets a decoy home, its own temp folder and its own caches, all inside the test cache", async () => {
    const r = repo();
    const commit = r.commit("lock-a");
    const cacheRoot = path.join(tmp(), "cache");
    const dump = path.join(tmp(), "env.json");
    const seen = path.join(tmp(), "seen");
    const pack: PackCommands = (out) => [
      [
        process.execPath,
        "-e",
        `const fs=require("fs");fs.writeFileSync(${JSON.stringify(dump)},JSON.stringify(process.env));` +
          `for(const k of ["HOME","TMPDIR","XDG_CACHE_HOME"])fs.appendFileSync(${JSON.stringify(seen)},k+"="+fs.statSync(process.env[k]).isDirectory()+"\\n");` +
          `fs.mkdirSync(${JSON.stringify(out)}+"/dl",{recursive:true});fs.writeFileSync(${JSON.stringify(out)}+"/dl/baoboo-cli-0.2.10.tgz","t")`,
      ],
    ];
    expect(await ensureRelease0210({ repoRoot: r.root, cacheRoot, commit, pack })).toMatchObject({
      ok: true,
    });
    const env = JSON.parse(fs.readFileSync(dump, "utf8")) as Record<string, string>;
    for (const k of [
      "HOME",
      "USERPROFILE",
      "TMPDIR",
      "TMP",
      "TEMP",
      "XDG_CACHE_HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "PNPM_HOME",
      "npm_config_cache",
    ])
      expect(env[k]?.startsWith(fs.realpathSync(cacheRoot) + path.sep), `${k}=${env[k]}`).toBe(
        true,
      );
    expect(fs.readFileSync(seen, "utf8")).toBe("HOME=true\nTMPDIR=true\nXDG_CACHE_HOME=true\n");
    expect(fs.readdirSync(cacheRoot).filter((f) => f.startsWith("build-"))).toEqual([]);
  });

  it("pnpm installs from a store of the build's own, never the machine's", () => {
    const install = RELEASE_PACK("/out", "/stage/store")[0]!;
    expect(install.slice(0, 2)).toEqual(["pnpm", "install"]);
    expect(
      install.slice(install.indexOf("--store-dir"), install.indexOf("--store-dir") + 2),
    ).toEqual(["--store-dir", "/stage/store"]);
  });

  it("the default cache lies next to the main checkout (the repository's own disk), the same for every worktree", () => {
    const r = repo();
    r.commit("lock-a");
    const linked = path.join(tmp(), "linked");
    git(r.root, "worktree", "add", "-q", "--detach", linked);
    const root = release0210CacheRoot(r.root, {});
    expect(path.dirname(root)).toBe(path.dirname(r.root));
    expect(path.basename(root)).toMatch(/^\.baoboo-test-cache/);
    expect(release0210CacheRoot(linked, {})).toBe(root);
    expect(release0210CacheRoot(r.root, { BAOBOO_TEST_CACHE_DIR: "/elsewhere" })).toBe(
      "/elsewhere",
    );
  });

  });

describe("what the tests get", () => {
  it("a 0.2.10 that could not be built is NOT MEASURED with the reason, on stderr and in the runner's report", () => {
    const report = path.join(tmp(), "report.jsonl");
    const saved = process.env.BAOBOO_REALHOST_REPORT;
    process.env.BAOBOO_REALHOST_REPORT = report;
    try {
      expect(() =>
        release0210Tgz({}, { ok: false, reason: "the registry is out of reach" }),
      ).toThrow(
        /^NOT MEASURED: the 0\.2\.10 fixture could not be built: the registry is out of reach$/,
      );
    } finally {
      if (saved === undefined) delete process.env.BAOBOO_REALHOST_REPORT;
      else process.env.BAOBOO_REALHOST_REPORT = saved;
    }
    expect(JSON.parse(fs.readFileSync(report, "utf8"))).toMatchObject({
      file: "release-0.2.10",
      verdict: "NOT MEASURED",
    });
  });

  it("the build is used when it worked; the environment's file wins and must be the real release", () => {
    expect(release0210Tgz({}, { ok: true, tgz: "/cache/x.tgz", reused: true })).toBe(
      "/cache/x.tgz",
    );
    const wrong = path.join(tmp(), "wrong.tgz");
    fs.writeFileSync(wrong, "not the release");
    const built = { ok: true, tgz: "/cache/x.tgz", reused: true } as const;
    expect(() => release0210Tgz({ BAOBOO_RELEASE_0210_TGZ: wrong }, built)).toThrow(
      /is not the released/,
    );
    expect(() => release0210Tgz({ BAOBOO_RELEASE_0210_TGZ: `${wrong}.gone` }, built)).toThrow(
      /does not exist/,
    );
  });
});
