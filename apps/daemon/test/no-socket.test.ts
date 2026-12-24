// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stopBackground } from "../src/commands/background-control.js";
import { backgroundHeader, readBackground } from "../src/commands/status-background.js";
import { readNoSocket } from "../src/core/runner-sock.js";
import { startSupervisor } from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function programWithoutSocket() {
  const root = shortHome();
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "d".repeat(120));
  fs.mkdirSync(home, { mode: 0o700 });
  const said: string[] = [];
  const r = await startSupervisor({
    home,
    env: fixtureApiEnv(home),
    version: "1",
    startedBy: "run",
    out: (l) => said.push(l),
    spawnEngine: () => {
      throw new Error("none");
    },
    sockBases: [],
  });
  if (!r.ok) throw new Error("not started");
  cleanups.push(async () => void (await r.supervisor.stop("stop")));
  expect(said.join("\n")).toMatch(/other commands can.t talk to it directly/);
  return { home, sup: r.supervisor };
}

describe("a program running without its control connection", () => {
  it("`run --stop` says it runs, that this command cannot reach it, and how to stop it; never 'try again in a moment'", async () => {
    const { home } = await programWithoutSocket();
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l) })).toBe("timeout");
    const all = said.join("\n");
    expect(all).not.toMatch(/Try again in a moment/);
    expect(all).toMatch(new RegExp(`process ${process.pid}`));
    expect(all).toMatch(/this command can't reach it/);
    expect(all).toMatch(/Ctrl-C/);
  });

  it("`baoboo status` says it is running (not 'not running'), and why it cannot be asked", async () => {
    const { home } = await programWithoutSocket();
    const bg = await readBackground(home, 500);
    expect(bg.kind).toBe("unreachable");
    const head = backgroundHeader(bg).join("\n");
    expect(head).not.toMatch(/is not running/);
    expect(head).toMatch(/running in the background, but it can't be asked right now/);
    expect(head).toMatch(new RegExp(`quit process ${process.pid} `));
  });

  it("the record names this program only while it runs; a stopped program leaves none", async () => {
    const { home, sup } = await programWithoutSocket();
    expect(readNoSocket(home)?.pid).toBe(process.pid);
    await sup.stop("stop");
    await sup.done;
    expect(readNoSocket(home)).toBeUndefined();
    expect(fs.existsSync(path.join(home, "runner.nosocket"))).toBe(false);
  });

  it("a record left by a program that is gone is not believed (no holder of runner.lock)", async () => {
    const root = shortHome();
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(root, "runner.nosocket"),
      JSON.stringify({ pid: process.pid, why: "x" }),
    );
    expect(readNoSocket(root)).toBeUndefined();
    const said: string[] = [];
    expect(await stopBackground(root, { out: (l) => said.push(l) })).toBe("none");
  });
});
