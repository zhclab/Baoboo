// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BUILD_NAMES = [
  "node_modules",
  "dist",
  "dist-release",
  "dist-mock",
  ".turbo",
  ".expo",
];
const AT_BUILD_PLACE = String.raw`(?:(?:apps|packages|tests)/[^/]+/)?`;
const ALLOWED = [
  new RegExp(`^${AT_BUILD_PLACE}(?:${BUILD_NAMES.map((n) => n.replace(".", "\\.")).join("|")})/$`),
  new RegExp(`^${AT_BUILD_PLACE}[^/]+\\.tsbuildinfo$`),
  /^\.git$/,
  /^\.git\/$/,
  /^apps\/desktop\/\.cache\/$/,
];

export function extraAllowed(root) {
  let list;
  try {
    list = JSON.parse(fs.readFileSync(path.join(root, "tree-guard-allow.json"), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  for (const x of list)
    if (typeof x?.path !== "string" || !x.path || typeof x.why !== "string" || x.why.length < 10)
      throw new Error(
        `tree-guard-allow.json: every entry needs a path and a reason: ${JSON.stringify(x)}`,
      );
  return list.map((x) => x.path);
}

export function allowedPath(rel, extra = []) {
  return ALLOWED.some((r) => r.test(rel)) || extra.includes(rel);
}

export function worktreeRoot(from = process.cwd()) {
  return execFileSync("git", ["-C", from, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
}

export function snapshotTree(root, skip = []) {
  const tracked = new Set(
    execFileSync("git", ["-C", root, "ls-files", "-z", "--cached"], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    })
      .split("\0")
      .filter(Boolean),
  );
  const trackedDirs = new Set();
  for (const f of tracked) {
    let d = path.posix.dirname(f);
    while (d !== "." && !trackedDirs.has(d + "/")) {
      trackedDirs.add(d + "/");
      d = path.posix.dirname(d);
    }
  }
  const extra = extraAllowed(root);
  const out = new Set();
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = rel + e.name;
      const dir = e.isDirectory() && !e.isSymbolicLink();
      const key = dir ? p + "/" : p;
      if (allowedPath(key, extra) || skip.includes(key)) continue;
      if (dir) {
        if (!trackedDirs.has(key)) out.add(key);
        walk(key);
      } else if (!tracked.has(p)) out.add(p);
    }
  };
  walk("");
  return out;
}

export function diffTree(before, after) {
  const added = [...after].filter((p) => !before.has(p)).sort();
  const newDirs = new Set(added.filter((p) => p.endsWith("/")));
  const underNew = (p) => {
    for (let i = p.lastIndexOf("/", p.length - 2); i > 0; i = p.lastIndexOf("/", i - 1))
      if (newDirs.has(p.slice(0, i + 1))) return true;
    return false;
  };
  return added.filter((p) => !underNew(p));
}

export function packageDirs(root) {
  const out = [];
  for (const group of ["apps", "packages", "tests"]) {
    let names;
    try {
      names = fs.readdirSync(path.join(root, group));
    } catch {
      continue;
    }
    for (const n of names)
      if (fs.existsSync(path.join(root, group, n, "package.json"))) out.push(`${group}/${n}/`);
  }
  return out;
}

export function leakMessage(label, added) {
  return (
    `${label} left ${added.length} new file(s) or folder(s) in the repository (test scratch belongs in the OS temp folder: ` +
    `apps/daemon/test/scratch.ts testScratch): ${added.slice(0, 12).join(", ")}${added.length > 12 ? ", ..." : ""}`
  );
}
