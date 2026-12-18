// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupAlive, killGroup } from "../src/headless/proc.js";
import {
  forgetRunGroup,
  recordRunGroup,
  sweepRunGroups,
  useRunGroupJournal,
} from "../src/headless/run-groups.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const proc = path.join(here, "..", "src", "headless", "proc.ts");
const runGroups = path.join(here, "..", "src", "headless", "run-groups.ts");
const homes: string[] = [];
const groups: number[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "offline-orphans-"));
  homes.push(d);
  return d;
};
afterEach(() => {
  useRunGroupJournal(undefined);
  for (const g of groups.splice(0)) killGroup(g, "SIGKILL");
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});
const waitFor = async (f: () => boolean, ms = 10_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until && !f()) await new Promise((r) => setTimeout(r, 50));
  return f();
};
const journal = (home: string) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, "run-groups.json"), "utf8")) as Array<{
      pgid: number;
      owner: number;
    }>;
  } catch {
    return [];
  }
};

function startDaemon(home: string): Promise<{ pid: number; group: number }> {
  const script = path.join(home, "daemon.mjs");
  fs.writeFileSync(
    script,
    `import { startProcess } from ${JSON.stringify(proc)};
     import { useRunGroupJournal } from ${JSON.stringify(runGroups)};
     useRunGroupJournal(${JSON.stringify(home)});
     const h = startProcess({ command: "sh", args: ["-c", "trap '' TERM; sleep 60 & wait"], env: process.env, cwd: ${JSON.stringify(home)}, timeoutMs: 600000, killGraceMs: 600000 });
     console.log(String(h.pid));
     setInterval(() => {}, 1000);`,
  );
  const child = spawn(process.execPath, ["--import", "tsx", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    child.stdout.once("data", (b: Buffer) => {
      const group = Number(String(b).trim());
      groups.push(group);
      resolve({ pid: child.pid!, group });
    });
    child.once("error", reject);
  });
}

describe("orphan CLI sweep", () => {
  it("SIGKILL of the daemon leaves the CLI; the next start stops it before any new run", async () => {
    const home = tmp();
    const d = await startDaemon(home);
    expect(await waitFor(() => journal(home).some((r) => r.pgid === d.group))).toBe(true);
    process.kill(d.pid, "SIGKILL");
    expect(
      await waitFor(() => {
        try {
          process.kill(d.pid, 0);
          return false;
        } catch {
          return true;
        }
      }),
    ).toBe(true);
    expect(groupAlive(d.group)).toBe(true);
    const killed = sweepRunGroups(home, { maxRunMs: 3_600_000 });
    expect(killed).toEqual([d.group]);
    expect(await waitFor(() => !groupAlive(d.group))).toBe(true);
    expect(journal(home)).toEqual([]);
  }, 40_000);

  it("a live daemon's run (owner alive) is never swept", async () => {
    const home = tmp();
    const d = await startDaemon(home);
    expect(await waitFor(() => journal(home).some((r) => r.pgid === d.group))).toBe(true);
    expect(sweepRunGroups(home, { maxRunMs: 3_600_000 })).toEqual([]);
    expect(groupAlive(d.group)).toBe(true);
    expect(journal(home)).toHaveLength(1);
    process.kill(d.pid, "SIGKILL");
  }, 40_000);

  it("a record whose pid is now another process (start differs) is dropped, not signalled", () => {
    const home = tmp();
    const kill = vi.fn();
    const gone = spawnSync("true");
    fs.writeFileSync(
      path.join(home, "run-groups.json"),
      JSON.stringify([
        {
          pgid: process.pid,
          start: Date.now() - 3_600_000,
          exe: "/not/us",
          owner: gone.pid || 999_999,
          owner_start: null,
          at: 1,
        },
      ]),
    );
    expect(sweepRunGroups(home, { maxRunMs: 3_600_000, kill })).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
    expect(journal(home)).toEqual([]);
  });

  it("garbage, pids 0/1/-1 and a missing file are ignored", () => {
    const home = tmp();
    const kill = vi.fn();
    expect(sweepRunGroups(home, { maxRunMs: 1, kill })).toEqual([]);
    fs.writeFileSync(path.join(home, "run-groups.json"), "{not json");
    expect(sweepRunGroups(home, { maxRunMs: 1, kill })).toEqual([]);
    fs.writeFileSync(
      path.join(home, "run-groups.json"),
      JSON.stringify(
        [0, 1, -1].map((p) => ({
          pgid: p,
          start: 1,
          exe: "x",
          owner: 999_999,
          owner_start: null,
          at: 1,
        })),
      ),
    );
    expect(sweepRunGroups(home, { maxRunMs: 1, kill })).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("record and forget: a normal run leaves no entry; without a journal nothing is written", () => {
    const home = tmp();
    recordRunGroup(4242);
    expect(fs.readdirSync(home)).toEqual([]);
    useRunGroupJournal(home);
    recordRunGroup(4242);
    expect(journal(home).map((r) => r.pgid)).toEqual([4242]);
    forgetRunGroup(4242);
    expect(journal(home)).toEqual([]);
  });
});
