#!/usr/bin/env node
// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, console */
import fs from "node:fs";
import path from "node:path";
import { diffTree, leakMessage, snapshotTree } from "./tree.mjs";
import { scopeFor } from "./vitest-global.mjs";

const [cmd, file, ...rest] = process.argv.slice(2);
const opt = (k) => {
  const i = rest.indexOf(k);
  return i >= 0 ? rest[i + 1] : undefined;
};
if ((cmd !== "save" && cmd !== "check") || !file) {
  console.error("usage: cli.mjs save <file> [--package <dir>] | check <file> [--label <text>]");
  process.exit(2);
}
if (cmd === "save") {
  const { root, own, skip } = scopeFor(path.resolve(opt("--package") ?? process.cwd()));
  fs.writeFileSync(file, JSON.stringify({ root, own, skip, paths: [...snapshotTree(root, skip)] }));
} else {
  const s = JSON.parse(fs.readFileSync(file, "utf8"));
  const added = diffTree(new Set(s.paths), snapshotTree(s.root, s.skip));
  if (added.length) {
    console.error(
      leakMessage(opt("--label") ?? `the ${s.own || "repository root"} test run`, added),
    );
    process.exit(1);
  }
}
