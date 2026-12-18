// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readyCommand } from "../src/commands/status-ready.js";
import { acquireLock, readLock } from "../src/core/lock.js";
import { runnerNoSocketFile, writeNoSocket } from "../src/core/runner-sock.js";
import { shortHome } from "./helpers.js";

const releases: Array<() => void> = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
});

function hold(home: string) {
  const release = acquireLock(path.join(home, "runner.lock"), "supervisor");
  if (!release) throw new Error("scratch lock is not held");
  return release;
}

function writeInfo(home: string, pid: number, role: string, kernel: boolean) {
  fs.writeFileSync(
    path.join(home, "runner.lock"),
    JSON.stringify({
      pid,
      role,
      since: "2000-01-01T00:00:00Z",
      ...(kernel ? { kernel: true } : {}),
    }),
  );
}

async function report(home: string) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await readyCommand({
    home,
    expect: "0.3.1",
    report: true,
    out: (l) => out.push(l),
    error: (l) => err.push(l),
  });
  expect(err).toEqual([]);
  return [result, out];
}

const held = [4, ["baoboo-readiness-v1 4 holder - -"]];
const unknown = [8, ["baoboo-readiness-v1 8 inconclusive - -"]];
const free = [1, ["baoboo-readiness-v1 1 no_reply - -"]];

it("a real holder plus an independently plausible migration record does not prove the holder is migrating", async () => {
  const home = shortHome();
  releases.push(hold(home));
  writeInfo(home, process.pid, "migrate", true);
  const file = path.join(home, "runner.lock");
  const before = fs.readFileSync(file, "utf8");
  expect(await report(home)).toEqual(held);
  expect(readLock(file)).toMatchObject({ pid: process.pid, role: "migrate", kernel: true });
  expect(fs.readFileSync(file, "utf8")).toBe(before);
});

it("a live legacy PID without any kernel ownership evidence is inconclusive, never migration or a stopped runner", async () => {
  const home = shortHome();
  const file = path.join(home, "runner.lock");
  writeInfo(home, process.pid, "migrate", false);
  expect(await report(home)).toEqual(unknown);
  expect(readLock(file)).toMatchObject({ pid: process.pid, role: "migrate" });
  expect(fs.existsSync(file + ".db")).toBe(false);
});

it("matching disk records about a missing socket do not establish the actual holder or why it did not answer", async () => {
  const home = shortHome();
  releases.push(hold(home));
  writeNoSocket(home, "fixture: missing socket");
  const file = runnerNoSocketFile(home);
  const before = fs.readFileSync(file, "utf8");
  expect(await report(home)).toEqual(held);
  expect(fs.readFileSync(file, "utf8")).toBe(before);
});

it("exhaustive: SQLite state, not metadata or a matching socket marker, is the ownership evidence", async () => {
  let cases = 0;
  for (const kernel of ["absent", "free", "held", "damaged"] as const) {
    const home = shortHome();
    const file = path.join(home, "runner.lock");
    const noSocket = runnerNoSocketFile(home);
    if (kernel === "free") hold(home)();
    if (kernel === "held") releases.push(hold(home));
    if (kernel === "damaged") fs.writeFileSync(file + ".db", "not a SQLite database");
    const dbBefore = fs.existsSync(file + ".db") ? fs.readFileSync(file + ".db") : undefined;
    for (const role of [
      "supervisor",
      "migrate",
      "restore-data",
      "gate",
      "desktop",
      "test",
    ] as const) {
      for (const [identity, pid] of [
        ["live", process.pid],
        ["dead", 2_147_483_647],
        ["invalid", 0],
      ] as const) {
        for (const marked of [false, true]) {
          writeInfo(home, pid, role, marked);
          for (const marker of ["absent", "matching", "other"] as const) {
            if (marker === "absent") fs.rmSync(noSocket, { force: true });
            else
              fs.writeFileSync(
                noSocket,
                JSON.stringify({ pid: marker === "matching" ? pid : pid + 1, why: "fixture" }),
              );
            const want =
              kernel === "held"
                ? held
                : kernel === "damaged" || (!marked && identity !== "dead")
                  ? unknown
                  : free;
            expect(await report(home), [kernel, role, identity, marked, marker].join("/")).toEqual(
              want,
            );
            cases++;
          }
        }
      }
    }
    fs.rmSync(noSocket, { force: true });
    fs.rmSync(file, { force: true });
    expect(await report(home)).toEqual(
      kernel === "held" ? held : kernel === "damaged" ? unknown : free,
    );
    fs.writeFileSync(file, "{broken");
    expect(await report(home)).toEqual(kernel === "held" ? held : unknown);
    expect(fs.readFileSync(file, "utf8")).toBe("{broken");
    expect(fs.existsSync(file + ".db") ? fs.readFileSync(file + ".db") : undefined).toEqual(
      dbBefore,
    );
  }
  expect(cases).toBe(432);
}, 30_000);
