// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { RUN_OWNER_FILE } from "./host-test-env.js";
import { loosenTree } from "./temp-tree.js";

export function removeRunFolder(dir: string | undefined, owned: boolean): void {
  if (!owned || !dir || !/baoboo-test-run-/.test(dir)) return;
  loosenTree(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

export function sweepDeadRuns(realTmp: string | undefined, current: string | undefined): string[] {
  if (!realTmp) return [];
  const gone: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(realTmp).filter((n) => n.startsWith("baoboo-test-run-"));
  } catch {
    return [];
  }
  for (const n of names) {
    const dir = path.join(realTmp, n);
    if (current && path.resolve(dir) === path.resolve(current)) continue;
    let pid: number;
    try {
      pid = Number(fs.readFileSync(path.join(dir, RUN_OWNER_FILE), "utf8").trim());
    } catch {
      continue;
    }
    if (!Number.isInteger(pid) || pid <= 0 || alive(pid)) continue;
    try {
      removeRunFolder(dir, true);
      gone.push(dir);
    } catch {
    }
  }
  return gone;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export default function setup(): () => void {
  const dir = process.env.BAOBOO_TEST_RUN_ROOT;
  const owned = process.env.BAOBOO_TEST_RUN_OWNER === String(process.pid);
  process.once("exit", () => removeRunFolder(dir, owned));
  if (owned) sweepDeadRuns(process.env.BAOBOO_TEST_REAL_TMP, dir);
  return () => removeRunFolder(dir, owned);
}
