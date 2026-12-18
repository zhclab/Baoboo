// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  STILL_TRYING,
  stopBackground,
  waitEngineReleased,
} from "../src/commands/background-control.js";
import { acquireLock } from "../src/core/lock.js";
import { RunnerServer } from "../src/core/runner-sock.js";
import type { RunnerStatus } from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
});

function heldLock(home: string): () => void {
  let release: (() => void) | undefined = acquireLock(
    path.join(home, "runner.lock"),
    "supervisor",
  )!;
  const once = (): void => {
    release?.();
    release = undefined;
  };
  cleanups.push(once);
  return once;
}

function server(home: string, onStop: () => void): RunnerServer {
  const s = new RunnerServer(home, "test", {
    request: async (cmd) => {
      if (cmd === "stop") onStop();
      if (cmd === "status") return { ais: [] } as unknown as RunnerStatus;
      return { stopping: true };
    },
    closed: () => undefined,
  });
  cleanups.push(() => s.close());
  return s;
}

describe("a stop that cannot reach the program at once", () => {
  it("the program's socket is already closed and its lock goes 400 ms later: stopped, not 'does not answer'", async () => {
    const home = shortHome();
    const release = heldLock(home);
    setTimeout(release, 400);
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l) })).toBe("stopped");
    expect(said.join("\n")).not.toMatch(/does not answer|not stopped/);
    expect(said).toEqual([STILL_TRYING]);
  });

  it("the socket answers only after the first try failed: the stop goes through it", async () => {
    const home = shortHome();
    const release = heldLock(home);
    let asked = false;
    const s = server(home, () => {
      asked = true;
      setTimeout(release, 100);
    });
    setTimeout(() => void s.start(), 2500);
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l), waitMs: 10_000 })).toBe(
      "stopped",
    );
    expect(asked).toBe(true);
  });

  it("a program that stays unreachable is still said as it is, after the bound", async () => {
    const home = shortHome();
    heldLock(home);
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l), reachMs: 1000 })).toBe("timeout");
    expect(said.join("\n")).toMatch(
      /does not answer, so it was not stopped\. Try again in a moment\./,
    );
    expect(said.filter((l) => l === STILL_TRYING)).toHaveLength(1);
    expect(said.indexOf(STILL_TRYING)).toBeLessThan(
      said.findIndex((l) => /does not answer/.test(l)),
    );
  });

  it("with nothing running it still says so at once", async () => {
    const home = shortHome();
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l), reachMs: 600_000 })).toBe("none");
    expect(said).toEqual([]);
  }, 20_000);

  it("logout's wait for an AI to finish is said within 2 s, and not at all when it finishes at once", async () => {
    const home = shortHome();
    const id = "dev-g1f";
    const lock = path.join(home, "agents", id, "engine.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    let release = acquireLock(lock, "engine")!;
    cleanups.push(() => release());
    setTimeout(() => release(), 3500);
    const said: string[] = [];
    expect(await waitEngineReleased(home, id, { out: (l) => said.push(l), waitMs: 20_000 })).toBe(
      true,
    );
    expect(said).toEqual(["…waiting for this AI to finish what it is working on."]);
    release = acquireLock(lock, "engine")!;
    setTimeout(() => release(), 100);
    const quick: string[] = [];
    expect(await waitEngineReleased(home, id, { out: (l) => quick.push(l), waitMs: 20_000 })).toBe(
      true,
    );
    expect(quick).toEqual([]);
  }, 30_000);
});

describe("the program closes the connection instead of answering the stop", () => {
  it("it closes and lets go of its lock: stopped, nothing said about a closed connection", async () => {
    const home = shortHome();
    const release = heldLock(home);
    const s: RunnerServer = new RunnerServer(home, "test", {
      request: (cmd) => {
        if (cmd === "stop") {
          void s.close();
          setTimeout(release, 300);
          return new Promise<never>(() => undefined);
        }
        return Promise.resolve({ ais: [] } as unknown as RunnerStatus);
      },
      closed: () => undefined,
    });
    cleanups.push(() => s.close());
    await s.start();
    const said: string[] = [];
    expect(await stopBackground(home, { out: (l) => said.push(l) })).toBe("stopped");
    expect(said.join("\n")).not.toMatch(/closed the connection|does not answer|not stopped/);
  });

  it("any other refusal of the stop still fails as it did", async () => {
    const home = shortHome();
    heldLock(home);
    const s = new RunnerServer(home, "test", {
      request: (cmd) =>
        cmd === "stop"
          ? Promise.reject(new Error("not now"))
          : Promise.resolve({ ais: [] } as unknown as RunnerStatus),
      closed: () => undefined,
    });
    cleanups.push(() => s.close());
    await s.start();
    await expect(stopBackground(home, { out: () => undefined })).rejects.toThrow();
  });
});
