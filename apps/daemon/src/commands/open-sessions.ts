// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fsRegistryReader, parseRegistryEntry } from "../session-bind/presence.js";

export interface OpenSession {
  pid: number;
  cwd: string;
  startedAt: number;
}

const SINCE_FILE = "claude-tools-since";

export function rememberToolsWritten(home: string, at: number = Date.now()): void {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, SINCE_FILE), `${at}\n`);
}

export function toolsWrittenAt(home: string): number | undefined {
  try {
    const n = Number(fs.readFileSync(path.join(home, SINCE_FILE), "utf8").trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

const aliveDefault = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export function claudeSessionsOpenedBefore(o: {
  configDir: string;
  since: number | undefined;
  alive?: (pid: number) => boolean;
}): OpenSession[] | undefined {
  if (o.since === undefined) return undefined;
  const alive = o.alive ?? aliveDefault;
  const reader = fsRegistryReader(o.configDir);
  let names: string[];
  try {
    names = reader.list();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
  }
  const out: OpenSession[] = [];
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    let text: string;
    try {
      text = reader.read(n);
    } catch {
      return undefined;
    }
    const e = parseRegistryEntry(text, n);
    if (!e) return undefined;
    if (e.entrypoint === "sdk-cli" || !alive(e.pid)) continue;
    if (typeof e.startedAt !== "number") return undefined;
    if (e.startedAt < o.since)
      out.push({ pid: e.pid, cwd: e.cwd ?? "(folder unknown)", startedAt: e.startedAt });
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

export function openedBeforeTools(home: string, startedAt: unknown): boolean | undefined {
  const since = toolsWrittenAt(home);
  if (since === undefined || typeof startedAt !== "number" || !Number.isFinite(startedAt))
    return undefined;
  return startedAt < since;
}
