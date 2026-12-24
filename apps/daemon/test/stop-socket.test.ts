// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stopBackground } from "../src/commands/background-control.js";
import { readLock } from "../src/core/lock.js";
import { connectRunner, runnerSocketPath, serverSocketPath } from "../src/core/runner-sock.js";
import { startSupervisor } from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function folderOfLength(bytes: number): string {
  const root = shortHome();
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const pad = bytes - Buffer.byteLength(root) - 1;
  if (pad < 1) return root;
  const dir = path.join(root, "t".repeat(pad));
  fs.mkdirSync(dir, { mode: 0o700 });
  expect(Buffer.byteLength(dir)).toBe(bytes);
  return dir;
}

describe("the control socket of a deep data folder", () => {
  it("a temp folder as deep as a Mac test run's (82 bytes) still holds the socket on macOS; /tmp is not needed", () => {
    const temp = folderOfLength(82);
    const home = path.join(temp, "socket-fixture-XXXXXX", "home");
    const p = serverSocketPath(home, "darwin", [temp, "/nonexistent-base-that-must-not-be-used"]);
    expect(path.dirname(path.dirname(p))).toBe(temp);
    expect(Buffer.byteLength(p)).toBeLessThanOrEqual(103);
  });

  it("the program started there answers, and `run --stop` stops it (no 'does not answer')", async () => {
    const temp = folderOfLength(process.platform === "darwin" ? 82 : 86);
    const home = path.join(temp, "h".repeat(30));
    fs.mkdirSync(home, { mode: 0o700 });
    expect(Buffer.byteLength(path.join(home, "runner.sock"))).toBeGreaterThan(107);
    const r = await startSupervisor({
      home,
      env: fixtureApiEnv(home),
      version: "1",
      startedBy: "run",
      out: () => undefined,
      spawnEngine: () => {
        throw new Error("none");
      },
      sockBases: [temp, "/tmp"],
    });
    if (!r.ok) throw new Error("not started");
    cleanups.push(async () => void (await r.supervisor.stop("stop")));
    expect(path.dirname(path.dirname(runnerSocketPath(home)))).toBe(temp);
    const c = await connectRunner(home);
    expect(c.ok).toBe(true);
    if (c.ok) c.client.close();
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l), waitMs: 10_000 })).toBe(
      "stopped",
    );
    expect(said.join("\n")).not.toMatch(/does not answer/);
    expect(readLock(path.join(home, "runner.lock"))).toBeUndefined();
  }, 30_000);
});
