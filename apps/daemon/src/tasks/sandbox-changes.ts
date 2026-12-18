// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import { canonicalGrantJson } from "@baoboo/protocol";
import { gitEnv, run, snapDirOf, snapEnv } from "./sandbox-copy.js";

export type FileStatus = "added" | "modified" | "deleted" | "mode" | "binary" | "symlink";

export interface ChangedFile {
  path: string;
  status: FileStatus;
  added: number;
  deleted: number;
  flag: boolean;
  exec?: boolean;
}

export interface ChangeSet {
  patch: Buffer;
  sha256: string;
  files: ChangedFile[];
  added: number;
  deleted: number;
  binary: boolean;
}

export function riskyPath(p: string): boolean {
  const base = p.split("/").pop() ?? p;
  return (
    /^\.claude(\/|$)/.test(p) ||
    /(^|\/)\.mcp\.json$/.test(p) ||
    /(^|\/)\.git/.test(p) ||
    /^\.github(\/|$)/.test(p) ||
    /^\.vscode(\/|$)/.test(p) ||
    /^\.husky(\/|$)/.test(p) ||
    base === "package.json" ||
    /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|Cargo\.lock|Gemfile\.lock|poetry\.lock)$/.test(
      p,
    ) ||
    base === "Makefile" ||
    /\.(sh|bash|zsh|command)$/.test(base) ||
    /^\.(npmrc|yarnrc|yarnrc\.yml|envrc|tool-versions)$/.test(base)
  );
}

export async function changeSet(
  work: string,
  taskDir: string,
  baseTree: string,
  postTree: string,
): Promise<ChangeSet> {
  const hex = /^[0-9a-f]{40,64}$/;
  if (!hex.test(baseTree) || !hex.test(postTree)) throw new Error("bad tree");
  const env = snapEnv(snapDirOf(taskDir), work);
  const safe = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.quotepath=false",
  ];
  const p = await run(
    "git",
    [
      ...safe,
      "diff-tree",
      "-r",
      "-p",
      "--binary",
      "--no-renames",
      "--full-index",
      baseTree,
      postTree,
    ],
    { cwd: work, env },
  );
  const raw = await run(
    "git",
    [...safe, "diff-tree", "-r", "-z", "--no-renames", "--raw", "--numstat", baseTree, postTree],
    { cwd: work, env },
  );
  if (p.code !== 0 || raw.code !== 0) throw new Error("the changes could not be read");
  const rawText = raw.stdout.toString("utf8");
  for (const rec of rawText.split("\0")) {
    if (rec.startsWith(":")) {
      const [om, nm] = rec.slice(1).split(" ");
      if (om === "160000" || nm === "160000")
        throw new Error("the changes include a gitlink (an embedded git repository)");
    } else if (rec.split("/").includes(".git")) {
      throw new Error("the changes include a .git path");
    }
  }
  const files = parseRawNumstat(rawText);
  return {
    patch: p.stdout,
    sha256: crypto.createHash("sha256").update(p.stdout).digest("hex"),
    files,
    added: files.reduce((s, f) => s + f.added, 0),
    deleted: files.reduce((s, f) => s + f.deleted, 0),
    binary: files.some((f) => f.status === "binary"),
  };
}

export function parseRawNumstat(out: string): ChangedFile[] {
  const parts = out.split("\0");
  const byPath = new Map<string, ChangedFile>();
  let i = 0;
  while (i < parts.length) {
    const head = parts[i]!;
    if (head.startsWith(":")) {
      const [om, nm, , , st] = head.slice(1).split(" ");
      const p = parts[i + 1] ?? "";
      i += 2;
      const oldMode = om ?? "000000";
      const newMode = nm ?? "000000";
      let status: FileStatus =
        st === "A"
          ? "added"
          : st === "D"
            ? "deleted"
            : oldMode !== newMode && st === "M"
              ? "mode"
              : "modified";
      if (newMode === "120000" || oldMode === "120000") status = "symlink";
      const exec = newMode === "100755" && oldMode !== "100755";
      byPath.set(p, {
        path: p,
        status,
        added: 0,
        deleted: 0,
        flag: riskyPath(p) || exec || status === "symlink",
        ...(exec ? { exec: true } : {}),
      });
      continue;
    }
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (m) {
      const f = byPath.get(m[3]!);
      if (f) {
        if (m[1] === "-" || m[2] === "-") f.status = "binary";
        else {
          f.added = Number(m[1]);
          f.deleted = Number(m[2]);
        }
      }
    }
    i++;
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export interface ReviewInput {
  aiId: string;
  taskId: string;
  project: string;
  baseCommit: string;
  baseTree: string;
  postTree: string;
  dirty: boolean;
  friend: { name: string; baoboo_id: string };
  set: ChangeSet;
}

export function reviewDoc(i: ReviewInput): string {
  return canonicalGrantJson({
    v: 1,
    kind: "changes",
    ai_id: i.aiId,
    task_id: i.taskId,
    project_dir: i.project,
    base_commit: i.baseCommit,
    base_tree: i.baseTree,
    post_tree: i.postTree,
    dirty_base: i.dirty,
    friend_name: i.friend.name,
    friend_baoboo_id: i.friend.baoboo_id.replace(/\s+/g, ""),
    patch_sha256: i.set.sha256,
    patch_bytes: i.set.patch.length,
    binary: i.set.binary,
    files: i.set.files.map((f) => ({
      path: f.path,
      status: f.status,
      added: f.added,
      deleted: f.deleted,
      ...(f.flag ? { flag: true } : {}),
    })),
  } as never);
}

export type CheckResult =
  "applies" | "does_not_apply" | "not_git_root" | "no_patch" | "patch_changed";

export async function checkPatchFile(
  project: string,
  patchFile: string,
  sha256: string,
): Promise<CheckResult> {
  let bytes: Buffer;
  try {
    const fd = fs.openSync(patchFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      bytes = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "no_patch";
  }
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== sha256) return "patch_changed";
  const r = await checkApplies(project, bytes);
  return r === "ok" ? "applies" : r;
}

export async function checkApplies(
  project: string,
  bytes: Buffer,
): Promise<"ok" | "does_not_apply" | "not_git_root"> {
  const top = await run("git", ["-c", "core.fsmonitor=false", "rev-parse", "--show-toplevel"], {
    cwd: project,
    env: gitEnv(),
  });
  try {
    if (
      top.code !== 0 ||
      fs.realpathSync(top.stdout.toString("utf8").trim()) !== fs.realpathSync(project)
    )
      return "not_git_root";
  } catch {
    return "not_git_root";
  }
  const chk = await run("git", ["-c", "core.fsmonitor=false", "apply", "--check", "-"], {
    cwd: project,
    env: gitEnv(),
    input: bytes,
  });
  return chk.code === 0 ? "ok" : "does_not_apply";
}
