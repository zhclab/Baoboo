// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { askForkRules } from "../src/tasks/ask-claude.js";
import { codexSecretFiles, prepareAskGitView } from "../src/tasks/codex-task.js";
import { hardLinkDenies } from "../src/tasks/hard-links.js";
import { ASK_SECRET_FOLDER_RE } from "../src/session-bind/secret-files.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const tmp = (p: string): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  roots.push(d);
  return d;
};
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string =>
  execFileSync("git", args, {
    cwd,
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ...env,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const write = (p: string, body: string) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};

describe("the Codex Ask git view leaves out secret files by their full path", () => {
  it("committed config/credentials files deleted from the working tree are not in the view (failed before)", () => {
    const p = tmp("git-view-project-");
    git(p, ["init", "-q"]);
    write(path.join(p, "a.txt"), "hello\n");
    write(path.join(p, "config", "credentials", "x.yml"), "SECRET-X\n");
    write(path.join(p, "config", "credentials", "prod", "db.yml"), "SECRET-DB\n");
    write(path.join(p, "config", "credentials.ts"), "export {};\n");
    git(p, ["add", "-A"]);
    git(p, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
    const blobs = ["config/credentials/x.yml", "config/credentials/prod/db.yml"].map((f) =>
      git(p, ["rev-parse", `HEAD:${f}`]).trim(),
    );
    fs.rmSync(path.join(p, "config", "credentials"), { recursive: true });
    const view = prepareAskGitView(
      p,
      path.join(tmp("git-view-output-"), "gitview"),
      codexSecretFiles(p)!,
    )!;
    const vg = (args: string[]) =>
      git(p, args, { GIT_DIR: view, GIT_WORK_TREE: p, GIT_OPTIONAL_LOCKS: "0" });
    expect(vg(["ls-files"]).trim().split("\n").sort()).toEqual(["a.txt", "config/credentials.ts"]);
    for (const f of ["config/credentials/x.yml", "config/credentials/prod/db.yml"])
      expect(() => vg(["show", `HEAD:${f}`]), f).toThrow();
    for (const b of blobs) expect(() => vg(["cat-file", "-e", b])).toThrow();
  });
});

describe("names a folder rule already denies get no rule of their own", () => {
  it("a project holding a local clone of itself: no rule per .git file (0 rules per .git file, where the old count was 104)", () => {
    const p = tmp("git-view-clone-");
    git(p, ["init", "-q"]);
    for (let i = 0; i < 50; i++)
      write(path.join(p, "src", `f${i}.ts`), `export const v${i} = ${i};\n`);
    git(p, ["add", "-A"]);
    git(p, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
    git(p, ["clone", "-q", "--local", p, path.join(p, "mirror")]);
    const v = hardLinkDenies(p);
    expect(v.ok).toBe(true);
    expect(v.ok && v.deny).toEqual([]);
    expect(
      askForkRules({
        home: "/nohome",
        project: p,
        dataDir: "/nodata",
        agentDir: "/noagent",
      }).filter((r) => r.startsWith("Read(./")),
    ).toEqual([]);
  });
  it("a name OUTSIDE the folder still gets its rule: notes.txt linked to .git/FETCH_HEAD or config/credentials/a.yml", () => {
    for (const secret of [
      ".git/FETCH_HEAD",
      "config/credentials/a.yml",
      "sub/config/credentials/p/b.yml",
    ]) {
      const p = tmp("git-view-invalid-");
      write(path.join(p, secret), "x");
      fs.linkSync(path.join(p, secret), path.join(p, "notes.txt"));
      const v = hardLinkDenies(p);
      expect(v.ok && v.deny.map((d) => path.relative(p, d)), secret).toEqual(["notes.txt"]);
    }
  });
  it("a file linked from inside .git to outside the project still denies its in-project names outside .git", () => {
    const p = tmp("git-view-external-");
    const outside = tmp("git-view-source-");
    write(path.join(outside, "secret.txt"), "x");
    fs.mkdirSync(path.join(p, ".git"), { recursive: true });
    fs.linkSync(path.join(outside, "secret.txt"), path.join(p, ".git", "o"));
    fs.linkSync(path.join(outside, "secret.txt"), path.join(p, "plain.txt"));
    const v = hardLinkDenies(p);
    expect(v.ok && v.deny.map((d) => path.relative(p, d))).toEqual(["plain.txt"]);
  });
  it("the folder test covers .git and config/credentials at any depth, any case, and nothing beside them", () => {
    for (const r of [
      ".git/x",
      "a/.GIT/objects/ab/c",
      "config/credentials/x",
      "app/Config/Credentials/p/q",
    ])
      expect(ASK_SECRET_FOLDER_RE.test(r), r).toBe(true);
    for (const r of [
      ".gitignore",
      ".github/x",
      "config/credentials.ts",
      ".env",
      "config/credentials",
    ])
      expect(ASK_SECRET_FOLDER_RE.test(r), r).toBe(false);
  });
});

describe("a credentials folder is named whole, not file by file", () => {
  it("300 files below config/credentials: one entry, the profile's cap of 200 is not reached (was refused)", () => {
    const p = tmp("git-view-codex-");
    for (let i = 0; i < 300; i++)
      write(path.join(p, "config", "credentials", "env", `k${i}.yml`), "x");
    write(path.join(p, "src", "a.ts"), "a");
    expect(codexSecretFiles(p)).toEqual(["config/credentials"]);
  });
  it("a file in it hard-linked to a name outside it: that name is denied by identity", () => {
    const p = tmp("git-view-codex-empty-");
    write(path.join(p, "config", "credentials", "a.yml"), "x");
    fs.linkSync(path.join(p, "config", "credentials", "a.yml"), path.join(p, "notes.txt"));
    expect(codexSecretFiles(p)).toEqual(["config/credentials", "notes.txt"]);
  });
});
