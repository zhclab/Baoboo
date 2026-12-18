// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { readLock, type LockInfo } from "./lock.js";
import { isOldBaobooHolder, processFacts, type ProcessFacts } from "./holder-identity.js";

export interface StopOldDeps {
  holder: (file: string) => LockInfo | undefined;
  identify: (pid: number) => Promise<ProcessFacts>;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  waitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export function lockFiles(home: string): string[] {
  const out = [path.join(home, "runner.lock")];
  try {
    for (const d of fs.readdirSync(path.join(home, "agents")))
      out.push(path.join(home, "agents", d, "engine.lock"));
  } catch {
  }
  return out;
}

export const defaultStopOldDeps = (): StopOldDeps => ({
  holder: readLock,
  identify: processFacts,
  kill: (pid, s) => process.kill(pid, s),
});

export async function stopOldCopies(
  home: string,
  d: StopOldDeps,
  until: "all" | "old" = "old",
): Promise<"none" | "stopped" | "not_stopped"> {
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const files = lockFiles(home);
  const holders = files.map((f) => d.holder(f)).filter((h): h is LockInfo => !!h);
  const old = [...new Set(holders.filter((h) => !h.kernel && h.pid > 0).map((h) => h.pid))];
  if (!old.length) return "none";
  for (const pid of old) {
    const lock = holders.find((h) => h.pid === pid)!;
    if (!Number.isSafeInteger(pid) || pid <= 1) return "not_stopped";
    if (!isOldBaobooHolder(lock, await d.identify(pid).catch(() => ({})))) return "not_stopped";
  }
  for (const pid of old) {
    try {
      d.kill(pid, "SIGTERM");
    } catch {
    }
  }
  const busy = (): boolean =>
    files.some((f) => {
      const h = d.holder(f);
      return !!h && (until === "all" || !h.kernel);
    });
  const end = Date.now() + (d.waitMs ?? 30_000);
  while (busy() && Date.now() < end) await sleep(250);
  return busy() ? "not_stopped" : "stopped";
}
