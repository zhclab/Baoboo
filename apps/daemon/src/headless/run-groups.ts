// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { IDENTITY_TOLERANCE_MS, processInfo } from "../core/proc.js";
import { orphanGroupIsOurs } from "../tasks/orphan-group.js";
import { killGroup } from "./proc.js";

interface Rec {
  pgid: number;
  start: number | null;
  exe: string | null;
  owner: number;
  owner_start: number | null;
  at: number;
}

const FILE = "run-groups.json";
let journal: string | undefined;

export function useRunGroupJournal(home: string | undefined): void {
  journal = home ? path.join(home, FILE) : undefined;
}

function read(file: string): Rec[] {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(v)) return [];
    return v.filter(
      (r): r is Rec =>
        !!r &&
        typeof r === "object" &&
        Number.isSafeInteger((r as Rec).pgid) &&
        Number.isSafeInteger((r as Rec).owner),
    );
  } catch {
    return [];
  }
}
function write(file: string, recs: Rec[]): void {
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(recs), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
  }
}
const mine = (r: Rec): boolean => r.owner === process.pid;

export function recordRunGroup(pgid: number): void {
  if (!journal) return;
  const me = processInfo(process.pid);
  const p = processInfo(pgid);
  const recs = read(journal).filter((r) => r.pgid !== pgid);
  recs.push({
    pgid,
    start: p.startEpochMs ?? null,
    exe: p.exe ?? null,
    owner: process.pid,
    owner_start: me.startEpochMs ?? null,
    at: Date.now(),
  });
  write(journal, recs);
}

export function forgetRunGroup(pgid: number): void {
  if (!journal) return;
  const recs = read(journal);
  const left = recs.filter((r) => !(r.pgid === pgid && mine(r)));
  if (left.length !== recs.length) write(journal, left);
}

function ownerGone(r: Rec): boolean {
  if (r.owner === process.pid) return false;
  const p = processInfo(r.owner);
  if (!p.alive) return true;
  return (
    r.owner_start !== null &&
    p.startEpochMs !== undefined &&
    Math.abs(p.startEpochMs - r.owner_start) > IDENTITY_TOLERANCE_MS
  );
}

export function sweepRunGroups(
  home: string,
  o: {
    maxRunMs: number;
    log?: { warn(m: string, f?: Record<string, unknown>): void };
    kill?: typeof killGroup;
  } = {
    maxRunMs: 0,
  },
): number[] {
  const file = path.join(home, FILE);
  const kill = o.kill ?? killGroup;
  const killed: number[] = [];
  const keep: Rec[] = [];
  for (const r of read(file)) {
    if (!ownerGone(r)) {
      keep.push(r);
      continue;
    }
    const p = processInfo(r.pgid);
    const leaderOurs =
      p.alive &&
      r.start !== null &&
      r.exe !== null &&
      p.startEpochMs !== undefined &&
      Math.abs(p.startEpochMs - r.start) <= IDENTITY_TOLERANCE_MS &&
      p.exe === r.exe;
    const membersOurs =
      !p.alive && orphanGroupIsOurs({ pid: r.pgid, procStart: r.start, maxRunMs: o.maxRunMs });
    if (leaderOurs || membersOurs) {
      kill(r.pgid, "SIGKILL");
      killed.push(r.pgid);
      o.log?.warn("stopped a CLI the last run left behind", { pgid: r.pgid });
    }
  }
  write(file, keep);
  return killed;
}
