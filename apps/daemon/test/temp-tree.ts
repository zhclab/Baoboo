// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export function loosenTree(dir: string): void {
  try {
    fs.chmodSync(dir, 0o700);
    for (const e of fs.readdirSync(dir, { withFileTypes: true }))
      if (e.isDirectory() && !e.isSymbolicLink()) loosenTree(path.join(dir, e.name));
  } catch {
  }
}

export function removeTree(dir: string): void {
  loosenTree(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

export function trashDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.BAOBOO_TEST_RUN_ROOT ? path.join(env.BAOBOO_TEST_RUN_ROOT, "trash") : undefined;
}

function renameLoosened(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if (
      (e as NodeJS.ErrnoException).code !== "EACCES" &&
      (e as NodeJS.ErrnoException).code !== "EPERM"
    )
      throw e;
    fs.chmodSync(from, 0o700);
    fs.renameSync(from, to);
  }
}

let moved = 0;
export function moveToTrash(dirs: Iterable<string>, trash: string | undefined): string[] {
  const out: string[] = [];
  if (trash) fs.mkdirSync(trash, { recursive: true });
  for (const d of dirs) {
    if (trash) {
      const to = path.join(trash, `${process.pid}-${++moved}-${path.basename(d)}`);
      try {
        renameLoosened(d, to);
        out.push(to);
        continue;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      }
    }
    removeTree(d);
  }
  return out;
}

export function sweepInBackground(dirs: readonly string[]): Promise<void> {
  return new Promise<void>((resolve) =>
    setImmediate(
      () =>
        void Promise.all(
          dirs.map((d) =>
            fs.promises.rm(d, { recursive: true, force: true }).catch(() => undefined),
          ),
        ).then(() => resolve()),
    ),
  );
}
