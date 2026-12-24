// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import { spawn, type ChildProcess } from "node:child_process";
import { spawnLeashed } from "./leash.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { connectRunner } from "../src/core/runner-sock.js";
import { SIGNAL_EXIT, runMain } from "../src/commands/run-modes.js";
import { THROTTLE_S, buildPlist, buildUnit } from "../src/commands/service.js";
import { shortHome } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const daemonRoot = path.resolve(here, "..");
const BIN = path.join(daemonRoot, "bin/baoboo.mjs");

const kids: ChildProcess[] = [];
afterEach(() => {
  for (const k of kids.splice(0))
    if (k.exitCode === null && k.signalCode === null) k.kill("SIGKILL");
});

function start(
  home: string,
  service: boolean,
): { p: ChildProcess; out: () => string; code: Promise<number | null> } {
  let text = "";
  const p = spawnLeashed(process.execPath, [BIN, "run"], {
    cwd: daemonRoot,
    stdio: ["ignore", "pipe", "pipe"],
    env: fixtureApiEnv(home, {
      PATH: process.env.PATH,
      HOME: home,
      BAOBOO_HOME: home,
      BAOBOO_NO_UPDATE_CHECK: "1",
      BAOBOO_TEST: "1",
      TMPDIR: home,
      ...(service ? { BAOBOO_SERVICE: "1" } : {}),
    }),
  });
  kids.push(p);
  p.stdout!.on("data", (b: Buffer) => (text += b.toString()));
  p.stderr!.on("data", (b: Buffer) => (text += b.toString()));
  const code = new Promise<number | null>((r) => p.once("exit", (c) => r(c)));
  return { p, out: () => text, code };
}

async function socketUp(home: string, r?: { p: ChildProcess; out: () => string }): Promise<void> {
  const end = Date.now() + 30_000;
  const why = (): string =>
    r ? ` (exit ${r.p.exitCode ?? r.p.signalCode ?? "none yet"}; it printed:\n${r.out()})` : "";
  for (;;) {
    const c = await connectRunner(home, { timeoutMs: 500 });
    if (c.ok) {
      c.client.close();
      return;
    }
    if (r && (r.p.exitCode !== null || r.p.signalCode !== null))
      throw new Error(`the program ended before it started${why()}`);
    if (Date.now() > end) throw new Error(`the program did not start${why()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("a SIGTERM'd login program is started again by the service", () => {
  it("under the login service, kill -TERM ends with a non-zero code and says the service starts it again", async () => {
    const home = shortHome();
    const r = start(home, true);
    await socketUp(home, r);
    r.p.kill("SIGTERM");
    const code = await r.code;
    expect(code).toBe(SIGNAL_EXIT);
    expect(code).not.toBe(0);
    expect(r.out()).toMatch(/stopped by a signal/);
    expect(r.out()).not.toMatch(/starts it again/);
  }, 60_000);

  it("the owner's own stop (`baoboo run --stop`) still ends with 0: the service does not start it again", async () => {
    const home = shortHome();
    const r = start(home, true);
    await socketUp(home, r);
    const stop = spawn(process.execPath, [BIN, "run", "--stop"], {
      cwd: daemonRoot,
      stdio: "ignore",
      env: fixtureApiEnv(home, {
        PATH: process.env.PATH,
        HOME: home,
        BAOBOO_HOME: home,
        BAOBOO_NO_UPDATE_CHECK: "1",
        BAOBOO_TEST: "1",
        TMPDIR: home,
      }),
    });
    kids.push(stop);
    expect(await new Promise((res) => stop.once("exit", res))).toBe(0);
    expect(await r.code).toBe(0);
  }, 60_000);

  it("a run in a terminal (no login service) still ends with 0 on SIGTERM", async () => {
    const home = shortHome();
    const r = start(home, false);
    await socketUp(home, r);
    r.p.kill("SIGTERM");
    expect(await r.code).toBe(0);
  }, 60_000);
});

describe("the service starts it again", () => {
  const i = {
    node: "/usr/bin/node",
    script: "/opt/baoboo/bin/baoboo.mjs",
    home: "/home/u/.baoboo",
  };
  it("launchd: restart on a non-zero exit, THROTTLE_S between starts", () => {
    const p = buildPlist(i);
    expect(p).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/);
    const t = Number(/<key>ThrottleInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(p)?.[1]);
    expect(t).toBe(THROTTLE_S);
  });
  it("systemd: any end but the owner's own stop (0) is restarted after THROTTLE_S; 143 is a clean end, so a stop is not 'failed'", () => {
    const u = buildUnit(i);
    expect(u).toMatch(/^Restart=always$/m);
    expect(u).toMatch(/^RestartPreventExitStatus=0$/m);
    expect(u).toMatch(/^SuccessExitStatus=143$/m);
    expect(u).not.toMatch(/^Restart=on-failure$/m);
    expect(Number(/^RestartSec=(\d+)$/m.exec(u)?.[1])).toBe(THROTTLE_S);
  });
});

describe("u12-a SIGTERM while the owner's stop already drains keeps the stop's 0", () => {
  it("owner's stop in progress (Ctrl-C / run --stop), then SIGTERM: ends with 0, so the service does not start it again", async () => {
    const home = shortHome();
    const lines: string[] = [];
    const run = runMain({
      home,
      env: fixtureApiEnv(home, {
        BAOBOO_HOME: home,
        BAOBOO_SERVICE: "1",
        BAOBOO_NO_UPDATE_CHECK: "1",
        BAOBOO_TEST: "1",
      }),
      out: (l) => lines.push(l),
    });
    await socketUp(home);
    process.emit("SIGINT");
    process.emit("SIGTERM");
    expect(await run).toBe(0);
    expect(lines.join("\n")).not.toMatch(/stopped by a signal/);
  }, 60_000);

  it("a SIGTERM alone, in-process: SIGNAL_EXIT", async () => {
    const home = shortHome();
    const run = runMain({
      home,
      env: fixtureApiEnv(home, {
        BAOBOO_HOME: home,
        BAOBOO_SERVICE: "1",
        BAOBOO_NO_UPDATE_CHECK: "1",
        BAOBOO_TEST: "1",
      }),
      out: () => undefined,
    });
    await socketUp(home);
    process.emit("SIGTERM");
    expect(await run).toBe(SIGNAL_EXIT);
  }, 60_000);
});
