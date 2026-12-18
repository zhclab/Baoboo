// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { processInfo } from "../src/core/proc.js";
import { groupAlive } from "../src/headless/proc.js";
import {
  clearRunGroup,
  LEDGER_FILE,
  recordRunGroup,
  sweepLeftoverRuns,
} from "../src/headless/run-ledger.js";
import { spawnLeashed } from "./leash.js";

let agentDir: string;
const spawned: number[] = [];
const runDirOf = (id: string): string => {
  const d = path.join(agentDir, "runs", id);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const gone = async (pid: number, ms = 3000): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!groupAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !groupAlive(pid);
};
const patch = (d: string, f: (r: Record<string, unknown>) => void): void => {
  const file = path.join(d, LEDGER_FILE);
  const rec = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  f(rec);
  fs.writeFileSync(file, JSON.stringify(rec));
};

beforeEach(() => {
  agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "crash-ledger-"));
});
afterEach(() => {
  for (const p of spawned.splice(0))
    try {
      process.kill(-p, "SIGKILL");
    } catch {
    }
  fs.rmSync(agentDir, { recursive: true, force: true });
});

const startApp = (): number => {
  const c = spawnLeashed("sh", ["-c", "sleep 60 & wait"], { stdio: "ignore" });
  c.unref();
  spawned.push(c.pid!);
  return c.pid!;
};
const deadPid = (): number => {
  const r = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" });
  return Number(r.stdout.trim());
};

describe("run ledger", () => {
  it("records the group while it runs and removes the record when the run ends", () => {
    const d = runDirOf("w1");
    recordRunGroup(d, process.pid, "w1");
    const rec = JSON.parse(fs.readFileSync(path.join(d, LEDGER_FILE), "utf8"));
    expect(rec).toMatchObject({ v: 1, pgid: process.pid, wake_id: "w1", owner_pid: process.pid });
    clearRunGroup(d);
    expect(fs.existsSync(path.join(d, LEDGER_FILE))).toBe(false);
  });

  it("after a hard kill: the left-over app and its tool are stopped at the next start, and the record is removed", async () => {
    const pgid = startApp();
    await new Promise((r) => setTimeout(r, 300));
    const d = runDirOf("w2");
    recordRunGroup(d, pgid, "w2");
    patch(d, (r) => (r.owner_pid = deadPid()));
    expect(groupAlive(pgid)).toBe(true);
    const r = sweepLeftoverRuns(agentDir);
    expect(r.killed).toEqual([pgid]);
    expect(await gone(pgid)).toBe(true);
    expect(fs.existsSync(path.join(d, LEDGER_FILE))).toBe(false);
  });

  it("a group whose leader is another process now (same id, other start time) is left alone", () => {
    const pgid = startApp();
    const d = runDirOf("w3");
    recordRunGroup(d, pgid, "w3");
    patch(d, (r) => {
      r.owner_pid = deadPid();
      r.start = (processInfo(pgid).startEpochMs ?? Date.now()) - 3_600_000;
    });
    expect(sweepLeftoverRuns(agentDir).killed).toEqual([]);
    expect(groupAlive(pgid)).toBe(true);
    expect(fs.existsSync(path.join(d, LEDGER_FILE))).toBe(false);
  });

  it("a run of a program that is still alive (another copy), or of this one, is never stopped", () => {
    const pgid = startApp();
    const d = runDirOf("w4");
    recordRunGroup(d, pgid, "w4");
    expect(sweepLeftoverRuns(agentDir, undefined, { selfPid: process.pid + 1 }).killed).toEqual([]);
    recordRunGroup(d, pgid, "w4");
    expect(sweepLeftoverRuns(agentDir, undefined, { live: () => [pgid] }).killed).toEqual([]);
    expect(groupAlive(pgid)).toBe(true);
  });

  it("a leader that is gone: members are stopped only when they provably belong to the recorded run", () => {
    const killed: number[] = [];
    const now = Date.now();
    const write = (): void => {
      const d = runDirOf("w5");
      fs.writeFileSync(
        path.join(d, LEDGER_FILE),
        JSON.stringify({
          v: 1,
          pgid: 4242,
          start: now - 1000,
          exe: "/x/claude",
          wake_id: "w5",
          owner_pid: 1999999,
          owner_start: null,
          at: now,
        }),
      );
    };
    const seams = (memberStart: number) => ({
      info: (p: number) =>
        p === 4242 || p === 1999999 ? { alive: false } : { alive: true, startEpochMs: memberStart },
      members: () => ["4300 S sleep"],
      kill: (g: number) => void killed.push(g),
      now: () => now,
    });
    write();
    expect(sweepLeftoverRuns(agentDir, undefined, seams(now - 500)).killed).toEqual([4242]);
    write();
    expect(sweepLeftoverRuns(agentDir, undefined, seams(now - 900_000)).killed).toEqual([]);
  });

  it("a broken record is removed and nothing is stopped; a missing folder is fine", () => {
    const d = runDirOf("w6");
    fs.writeFileSync(path.join(d, LEDGER_FILE), "not json");
    expect(sweepLeftoverRuns(agentDir).killed).toEqual([]);
    expect(fs.existsSync(path.join(d, LEDGER_FILE))).toBe(false);
    expect(sweepLeftoverRuns(path.join(agentDir, "nothing")).seen).toBe(0);
  });
});
