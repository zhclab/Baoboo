// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { restorePlanPath } from "../src/core/migrate/data-version.js";
import { acquireLock } from "../src/core/lock.js";
import { RunnerServer, writeNoSocket } from "../src/core/runner-sock.js";
import { readyCommand } from "../src/commands/status-ready.js";
import { shortHome } from "./helpers.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) await task();
});

it.each(["migrate", "restore-data", "supervisor", "gate"] as const)(
  "a held %s lock proves contention, not the holder's role or that it is starting",
  async (role) => {
    const home = shortHome();
    const release = acquireLock(path.join(home, "runner.lock"), role);
    expect(release).toBeTruthy();
    cleanup.push(() => release?.());
    const report: string[] = [];
    const code = await readyCommand({
      home,
      report: true,
      out: (l) => report.push(l),
      timeoutMs: 100,
    });
    expect([code, report]).toEqual([4, ["baoboo-readiness-v1 4 holder - -"]]);
  },
);

it("the socket-failure marker does not prove a holder's state to the readiness command", async () => {
  const home = shortHome();
  const release = acquireLock(path.join(home, "runner.lock"), "supervisor");
  cleanup.push(() => release?.());
  writeNoSocket(home, "test fixture: socket unavailable");
  const report: string[] = [];
  const code = await readyCommand({
    home,
    report: true,
    out: (l) => report.push(l),
    timeoutMs: 100,
  });
  expect([code, report]).toEqual([4, ["baoboo-readiness-v1 4 holder - -"]]);
});

it("a refused data guard blocks even a healthy local runner and preserves its distinct help", async () => {
  const home = shortHome();
  const runner = new RunnerServer(home, "0.3.1", { request: async () => ({}), closed: () => {} });
  await runner.start();
  cleanup.push(() => runner.close());
  const dataRecord = path.join(home, "data-version.json");
  fs.writeFileSync(dataRecord, "not a valid data record");
  const files = fs.readdirSync(home).sort();
  const report: string[] = [];
  const refusal: string[] = [];
  const code = await readyCommand({
    home,
    report: true,
    expect: "0.3.1",
    out: (l) => report.push(l),
    error: (l) => refusal.push(l),
  });
  expect([code, report]).toEqual([7, ["baoboo-readiness-v1 7 damaged - -"]]);
  expect(refusal).toHaveLength(1);
  expect(refusal[0]?.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo migrate --check"]);
  expect(fs.readFileSync(dataRecord, "utf8")).toBe("not a valid data record");
  expect(fs.readdirSync(home).sort()).toEqual(files);
});

it("the positive record contains the authenticated actual version, not the requested version", async () => {
  const home = shortHome();
  const runner = new RunnerServer(home, "0.3.0", { request: async () => ({}), closed: () => {} });
  await runner.start();
  cleanup.push(() => runner.close());
  const report: string[] = [];
  const code = await readyCommand({
    home,
    report: true,
    expect: "0.3.1",
    out: (l) => report.push(l),
  });
  expect([code, report]).toEqual([2, ["baoboo-readiness-v1 2 other_version 0.3.0 -"]]);
});

it.each([
  ["status", "--ready", "--expect", "0.3.1", "readiness"],
  ["service", "install", "service"],
] as const)(
  "the real %s machine entry preserves the data guard reason and target",
  (...entry) => {
    const args = entry.slice(0, -1);
    const wire = entry.at(-1);
    const home = shortHome();
    const plan = restorePlanPath(home);
    fs.mkdirSync(path.dirname(plan), { recursive: true, mode: 0o700 });
    fs.writeFileSync(plan, '{"schema_version":2}', { mode: 0o600 });
    const files = fs.readdirSync(home).sort();
    const exec = fileURLToPath(new URL("../bin/baoboo.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [exec, ...args, "--report"], {
      env: { ...process.env, BAOBOO_HOME: home },
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout.trimEnd()).toBe("baoboo-" + wire + "-v1 7 restoring - 2");
    expect(result.stderr.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo restore-data 2"]);
    expect(fs.readdirSync(home).sort()).toEqual(files);
  },
  30_000,
);

it.each(["stop", "restart"] as const)(
  "the exact-version runner is not ready while it drains to %s",
  async (stopping) => {
    const home = shortHome();
    const requests: string[] = [];
    const runner = new RunnerServer(home, "0.3.1", {
      request: async (command) => {
        requests.push(command);
        return { stopping };
      },
      closed: () => {},
    });
    await runner.start();
    cleanup.push(() => runner.close());
    const report: string[] = [];
    const code = await readyCommand({
      home,
      report: true,
      expect: "0.3.1",
      out: (line) => report.push(line),
    });
    expect([code, report]).toEqual([4, ["baoboo-readiness-v1 4 draining - -"]]);
    expect(requests).toEqual(["status"]);
  },
);

it("a same-version authentication whose actual status never arrives is not a ready receipt", async () => {
  const home = shortHome();
  const requests: string[] = [];
  const runner = new RunnerServer(home, "0.3.1", {
    request: async (command) => {
      requests.push(command);
      return new Promise(() => undefined);
    },
    closed: () => {},
  });
  await runner.start();
  cleanup.push(() => runner.close());
  const report: string[] = [];
  const code = await readyCommand({
    home,
    report: true,
    expect: "0.3.1",
    timeoutMs: 250,
    out: (line) => report.push(line),
  });
  expect([code, report]).toEqual([8, ["baoboo-readiness-v1 8 inconclusive - -"]]);
  expect(requests).toEqual(["status"]);
});

it("a migration lock permission refusal owns the one recovery before installer retry", () => {
  const home = shortHome();
  const lock = path.join(home, "runner.lock.db");
  fs.writeFileSync(lock, "fixture: another owner made the lock", { mode: 0o400 });
  expect(() => fs.accessSync(lock, fs.constants.W_OK)).toThrow();
  const exec = fileURLToPath(new URL("../bin/baoboo.mjs", import.meta.url));
  for (const [installer, exit] of [
    ["0", 1],
    ["1", 10],
  ] as const) {
    const result = spawnSync(process.execPath, [exec, "migrate"], {
      env: { ...process.env, BAOBOO_HOME: home, BAOBOO_INSTALLER_MIGRATION: installer },
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(result.status, result.stderr).toBe(exit);
    expect(result.stderr).toContain("you can't change it or its folder");
    expect(result.stderr.match(/^ {2}(?:sudo |baoboo ).+$/gm)).toEqual([
      expect.stringContaining('sudo chown -R "$(whoami)"'),
    ]);
    expect(fs.readFileSync(lock, "utf8")).toBe("fixture: another owner made the lock");
    expect(fs.existsSync(path.join(home, "data-version.json"))).toBe(false);
  }
}, 30_000);
