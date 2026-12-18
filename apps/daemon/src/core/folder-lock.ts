// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LockUnsupportedError, tryKernelLock } from "./lock.js";

let locksDir: string | undefined;

export function configureFolderLocks(dir: string | undefined): void {
  locksDir = dir;
}
export const folderLocksDir = (): string | undefined => locksDir;

export function folderLockFile(dir: string, base: string): string {
  let real = path.resolve(dir);
  try {
    real = fs.realpathSync(real);
  } catch {
  }
  const h = crypto.createHash("sha256").update(real).digest("hex").slice(0, 32);
  return path.join(base, `${h}.lock`);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function lockFolderAcrossProcesses(
  dir: string,
  o: {
    deadline: number;
    onWait: () => void;
    onUnsupported?: (e: Error) => void;
    pollMs?: number;
    cleared?: () => boolean;
  },
): Promise<(() => void) | undefined> {
  const base = locksDir;
  if (!base) return () => undefined;
  const file = folderLockFile(dir, base);
  let told = false;
  for (;;) {
    let r: (() => void) | "busy";
    try {
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      r = tryKernelLock(file);
    } catch (e) {
      if (!(e instanceof LockUnsupportedError)) throw e;
      o.onUnsupported?.(e);
      return () => undefined;
    }
    if (r !== "busy") return r;
    if (!told) {
      told = true;
      o.onWait();
    }
    const left = o.deadline - Date.now();
    if (left <= 0 || o.cleared?.()) return undefined;
    await sleep(Math.min(o.pollMs ?? 250, left));
  }
}
