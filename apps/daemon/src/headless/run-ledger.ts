// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { processInfo, type ProcInfo } from "../core/proc.js";
import { orphanGroupIsOurs } from "../tasks/orphan-group.js";
import { groupMembers, killGroup, runningGroups } from "./proc.js";
import { nullLogger, type Logger } from "../core/logger.js";

export const LEDGER_FILE = "group.json";
const IDENTITY_TOLERANCE_MS = 2_000;
const MAX_RUN_MS = 6 * 60 * 60_000;

export interface RunGroupRecord {
  v: 1;
  pgid: number;
  start: number | null;
  exe: string | null;
  wake_id: string;
  owner_pid: number;
  owner_start: number | null;
  at: number;
}

interface Seams {
  info?: (pid: number) => ProcInfo;
  kill?: (pgid: number) => void;
  members?: (pgid: number) => string[] | null;
  live?: () => number[];
  now?: () => number;
  selfPid?: number;
}

export function recordRunGroup(
  runDir: string,
  pgid: number | undefined,
  wakeId: string,
  seams: Seams = {},
): void {
  if (pgid === undefined || !Number.isSafeInteger(pgid) || pgid <= 1) return;
  try {
    const info = seams.info ?? processInfo;
    const p = info(pgid);
    const self = info(seams.selfPid ?? process.pid);
    const rec: RunGroupRecord = {
      v: 1,
      pgid,
      start: p.startEpochMs ?? null,
      exe: p.exe ?? null,
      wake_id: wakeId,
      owner_pid: seams.selfPid ?? process.pid,
      owner_start: self.startEpochMs ?? null,
      at: (seams.now ?? Date.now)(),
    };
    const file = path.join(runDir, LEDGER_FILE);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(rec), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  } catch {
  }
}

export function clearRunGroup(runDir: string): void {
  try {
    fs.rmSync(path.join(runDir, LEDGER_FILE), { force: true });
  } catch {
  }
}

const parse = (file: string): RunGroupRecord | undefined => {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<RunGroupRecord>;
    if (j.v !== 1 || !Number.isSafeInteger(j.pgid) || (j.pgid as number) <= 1) return undefined;
    return j as RunGroupRecord;
  } catch {
    return undefined;
  }
};

export interface SweepResult {
  killed: number[];
  seen: number;
}

export function sweepLeftoverRuns(
  agentDir: string,
  log: Logger = nullLogger,
  seams: Seams = {},
): SweepResult {
  const out: SweepResult = { killed: [], seen: 0 };
  const root = path.join(agentDir, "runs");
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return out;
  }
  const info = seams.info ?? processInfo;
  const kill = seams.kill ?? ((g: number) => killGroup(g, "SIGKILL"));
  const live = new Set((seams.live ?? runningGroups)());
  const selfPid = seams.selfPid ?? process.pid;
  for (const n of names) {
    const file = path.join(root, n, LEDGER_FILE);
    if (!fs.existsSync(file)) continue;
    const rec = parse(file);
    if (!rec) {
      clearRunGroup(path.join(root, n));
      continue;
    }
    out.seen++;
    if (live.has(rec.pgid)) continue;
    if (rec.owner_pid !== selfPid) {
      const o = info(rec.owner_pid);
      const same =
        o.alive &&
        (rec.owner_start === null ||
          o.startEpochMs === undefined ||
          Math.abs(o.startEpochMs - rec.owner_start) <= IDENTITY_TOLERANCE_MS);
      if (same) continue;
    }
    const leader = info(rec.pgid);
    let stop: boolean;
    if (leader.alive) {
      stop =
        rec.start !== null &&
        rec.exe !== null &&
        leader.startEpochMs !== undefined &&
        Math.abs(leader.startEpochMs - rec.start) <= IDENTITY_TOLERANCE_MS &&
        leader.exe === rec.exe;
    } else {
      stop = orphanGroupIsOurs({
        pid: rec.pgid,
        procStart: rec.start,
        maxRunMs: MAX_RUN_MS,
        members: seams.members ?? groupMembers,
        startOf: (p) => info(p).startEpochMs,
        ...(seams.now ? { now: seams.now() } : {}),
      });
    }
    if (stop) {
      try {
        kill(rec.pgid);
        out.killed.push(rec.pgid);
        log.warn("an earlier run's app was still running after Baoboo stopped; it was stopped", {
          wake_id: rec.wake_id,
          pgid: rec.pgid,
        });
      } catch {
      }
    }
    clearRunGroup(path.join(root, n));
  }
  return out;
}
