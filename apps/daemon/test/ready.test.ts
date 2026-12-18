// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodePairingToken } from "@baoboo/protocol";
import { ConfigStore } from "../src/core/config.js";
import { acquireLock } from "../src/core/lock.js";
import { RunnerServer, writeNoSocket } from "../src/core/runner-sock.js";
import { NO_REPLY, type ReadinessObservation } from "../src/commands/install-readiness.js";
import { readyCommand } from "../src/commands/status-ready.js";
import { realSetupDeps, setupCommand, type SetupDeps } from "../src/commands/setup.js";
import { versionInfo } from "../src/version.js";
import { shortHome } from "./helpers.js";

const dirs: string[] = [];
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});
const scratch = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-b91-f13-"));
  dirs.push(d);
  return d;
};
const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
const TOKEN = encodePairingToken(new Uint8Array(16).fill(7));
function deps(h: string, over: Partial<SetupDeps>): SetupDeps {
  return {
    pair: async (o) => {
      new ConfigStore(h).upsertAgent(AGENT, "https://api.heybaoboo.com");
      o.onCode({ code: "ABCD-EFGH" });
    },
    openUrl: () => undefined,
    connect: () => ({ changed: true }),
    hostsFound: () => ["claude-code"],
    service: async () => ({ code: 0, changed: true }),
    confirmFriends: async () => "none",
    nodeVersion: "22.1.0",
    platform: "darwin",
    ...over,
  };
}
async function run(
  over: Partial<SetupDeps>,
  extra: { noService?: boolean; short?: boolean; platform?: string } = {},
) {
  const h = scratch();
  const out: string[] = [];
  await setupCommand({
    home: h,
    deps: deps(h, {
      ...over,
      ...(extra.platform ? { platform: extra.platform as NodeJS.Platform } : {}),
    }),
    env: {},
    out: (l) => out.push(l),
    ...(extra.noService ? { noService: true } : {}),
    ...(extra.short ? { token: TOKEN } : {}),
  });
  return out;
}
const OTHER = { code: 2, reason: "other_version", version: "0.2.9" } as const;
const STARTING = { code: 3, reason: "starting" } as const;
const commandsIn = (text: string): string[] =>
  [...text.matchAll(/^ {2}(baoboo [^\n]+)/gm)].map((m) => m[1]!);

describe("point 1: another version answers", () => {
  for (const platform of ["darwin", "linux"]) {
    it(`--no-service on ${platform}: says another version is running and gives only the command that safely stops it`, async () => {
      const out = await run({ ready: async () => OTHER }, { noService: true, platform });
      const last = out.at(-1)!;
      expect(last).toContain(
        `Version 0.2.9 of Baoboo is still answering, not ${versionInfo().version}.`,
      );
      expect(last).not.toMatch(/not running in the background/i);
      expect(commandsIn(out.join("\n"))).toEqual(["baoboo run --stop"]);
      expect(commandsIn(last)).toEqual(["baoboo run --stop"]);
    });
  }
});

describe("point 4: after a failed service install, one command", () => {
  for (const short of [false, true]) {
    for (const rc of [1, 2] as const) {
      it(`${short ? "--token" : "long"} wording, probe ${rc}: the whole output offers exactly one command after the failure`, async () => {
        const out = await run(
          {
            service: async () => ({ code: 1, changed: false }),
            ready: async (): Promise<ReadinessObservation> => (rc === 1 ? NO_REPLY : OTHER),
          },
          { short },
        );
        const text = out.join("\n");
        if (rc === 1) expect(text).not.toContain("baoboo run");
        else {
          expect(text).not.toContain("baoboo service install");
          expect(text.match(/\bbaoboo run(?:[ \t]+--stop\b)?/g)).toEqual(["baoboo run --stop"]);
        }
        const expected = [rc === 1 ? "baoboo service install" : "baoboo run --stop"];
        expect(commandsIn(text)).toEqual(expected);
        expect(commandsIn(out.at(-1)!)).toEqual(expected);
      });
    }
  }
});

describe("point 2: a runner that is starting is never 'not running'", () => {
  it("a live runner.lock without a socket: held, never an inferred start or stopped runner", async () => {
    const home = shortHome();
    const release = acquireLock(path.join(home, "runner.lock"), "supervisor");
    expect(release).toBeTruthy();
    cleanups.push(() => release?.());
    const out: string[] = [];
    expect(
      await readyCommand({ home, expect: "0.3.1", out: (l) => out.push(l), timeoutMs: 300 }),
    ).toBe(4);
    expect(out).toEqual([
      "Baoboo's data lock is held, but the background program has not answered.",
    ]);
    expect(out.join("\n")).not.toMatch(/starting|not running/i);
  });
  it("a live lock with a socket marker is not proof of starting, running, or stopped", async () => {
    const home = shortHome();
    const release = acquireLock(path.join(home, "runner.lock"), "supervisor");
    expect(release).toBeTruthy();
    cleanups.push(() => release?.());
    writeNoSocket(home, "test socket unavailable");
    const out: string[] = [];
    expect(await readyCommand({ home, out: (l) => out.push(l), timeoutMs: 100 })).toBe(4);
    expect(out).toEqual([
      "Baoboo's data lock is held, but the background program has not answered.",
    ]);
    expect(out.join("\n")).not.toMatch(/starting|is running|not running/i);
  });
  it("setup's probe can wait on a held lock without claiming it is starting and returns verified readiness", async () => {
    const home = shortHome();
    const release = acquireLock(path.join(home, "runner.lock"), "supervisor");
    cleanups.push(() => release?.());
    const server = new RunnerServer(home, versionInfo().version, {
      request: async () => ({ stopping: false }),
      closed: () => undefined,
    });
    setTimeout(() => void server.start(), 1500);
    cleanups.push(() => server.close());
    const rc = await realSetupDeps({}).ready!(home, { wait: false });
    expect(rc).toEqual({ code: 0, reason: "ready", version: versionInfo().version });
  }, 20_000);
  it("setup never says 'not running' when the probe says starting (3)", async () => {
    const out = await run({ ready: async () => STARTING }, { noService: true });
    const last = out.at(-1)!;
    expect(last).toMatch(/starting/i);
    expect(last).not.toMatch(/not running|not online/i);
    expect(out.join("\n")).not.toMatch(/(^|\n)Done\./);
  });
});
