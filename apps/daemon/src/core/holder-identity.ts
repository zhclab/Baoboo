// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { execFile } from "./host-spawn.js";
import type { LockInfo } from "./lock.js";
import { IDENTITY_TOLERANCE_MS, processInfo } from "./proc.js";

export interface ProcessFacts {
  exe?: string;
  startEpochMs?: number;
  command?: string;
}

const OLD_RUNTIMES = /^(node|nodejs|baoboo-node)(\.exe)?$/i;

export function isOldBaobooHolder(lock: LockInfo, p: ProcessFacts): boolean {
  if (!p.exe || !OLD_RUNTIMES.test(path.basename(p.exe))) return false;
  const since = Date.parse(lock.since);
  if (p.startEpochMs === undefined || !Number.isFinite(p.startEpochMs) || !Number.isFinite(since))
    return false;
  if (p.startEpochMs > since + IDENTITY_TOLERANCE_MS) return false;
  return !!p.command && /baoboo/i.test(p.command);
}

export async function processFacts(pid: number): Promise<ProcessFacts> {
  const k = processInfo(pid);
  const command = await new Promise<string | undefined>((resolve) =>
    execFile("ps", ["-o", "command=", "-p", String(pid)], { timeout: 5000 }, (err, stdout) =>
      resolve(err ? undefined : String(stdout).trim() || undefined),
    ),
  );
  return { exe: k.exe, startEpochMs: k.startEpochMs, command };
}
