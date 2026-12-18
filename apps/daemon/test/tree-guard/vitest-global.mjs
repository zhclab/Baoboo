// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import path from "node:path";
import { diffTree, leakMessage, packageDirs, snapshotTree, worktreeRoot } from "./tree.mjs";

export function scopeFor(cwd) {
  const root = worktreeRoot(cwd);
  const rel = path.relative(root, cwd).split(path.sep).join("/");
  const own = rel ? `${rel}/` : "";
  const skip = own ? packageDirs(root).filter((d) => d !== own) : [];
  return { root, own, skip };
}

export default function setup(project) {
  if (process.env.BAOBOO_TREE_GUARD_RUN) return undefined;
  process.env.BAOBOO_TREE_GUARD_RUN = String(process.pid);
  const { root, own, skip } = scopeFor(project?.config?.root ?? process.cwd());
  const before = snapshotTree(root, skip);
  return () => {
    const added = diffTree(before, snapshotTree(root, skip));
    if (added.length)
      throw new Error(leakMessage(`the ${own || "repository root"} test run`, added));
  };
}
