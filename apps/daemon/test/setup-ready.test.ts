// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodePairingToken, SETUP_BY_TOKEN } from "@baoboo/protocol";
import { ConfigStore } from "../src/core/config.js";
import {
  INCONCLUSIVE,
  NO_REPLY,
  type ReadinessObservation,
} from "../src/commands/install-readiness.js";
import { setupCommand, type SetupDeps } from "../src/commands/setup.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const scratch = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-b91-ready-"));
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
const paired = (h: string): void => {
  new ConfigStore(h).upsertAgent(AGENT, "https://api.heybaoboo.com");
};
const TOKEN = encodePairingToken(new Uint8Array(16).fill(7));
function deps(h: string, over: Partial<SetupDeps>): SetupDeps {
  return {
    pair: async (o) => {
      paired(h);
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
  extra: { noService?: boolean; short?: boolean; paired?: boolean; env?: NodeJS.ProcessEnv } = {},
) {
  const h = scratch();
  if (extra.paired) paired(h);
  const out: string[] = [];
  await setupCommand({
    home: h,
    deps: deps(h, over),
    env: extra.env ?? {},
    out: (l) => out.push(l),
    ...(extra.noService ? { noService: true } : {}),
    ...(extra.short ? { token: TOKEN } : {}),
  });
  return { out, text: out.join("\n"), home: h };
}
const closes = (text: string): boolean =>
  /(^|\n)Done\./.test(text) || text.includes(SETUP_BY_TOKEN.done);
const READY = { code: 0, reason: "ready", version: "0.3.1" } as const;
const OTHER = { code: 2, reason: "other_version", version: "0.2.9" } as const;
const NOT_READY = (code: 1 | 2) => ({ ready: async () => (code === 1 ? NO_REPLY : OTHER) });

describe("setup ends in Done only when the exact-version readiness question says ready", () => {
  for (const short of [false, true]) {
    const way = short ? "--token wording" : "long wording";
    it(`${way}: a loaded job that nothing answers for (1): no Done, the one command, last`, async () => {
      const r = await run({ ...NOT_READY(1) }, { short });
      expect(closes(r.text)).toBe(false);
      expect(r.out.at(-1)).toContain("baoboo service install");
    });
    it(`${way}: another version answers (2): no Done; it says so and does not claim nothing runs`, async () => {
      const r = await run({ ...NOT_READY(2) }, { short });
      expect(closes(r.text)).toBe(false);
      expect(r.out.at(-1)?.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo run --stop"]);
      expect(r.out.at(-1)).toContain("Version 0.2.9 of Baoboo is still answering");
      expect(r.out.at(-1)).not.toMatch(/offline|not online|nothing is running/i);
    });
    it(`${way}: --no-service and nothing answers: says Baoboo is not running in the background and how to start it`, async () => {
      const r = await run({ ...NOT_READY(1) }, { short, noService: true });
      expect(closes(r.text)).toBe(false);
      expect(r.out.at(-1)).toMatch(/not running in the background/);
      expect(r.out.at(-1)).toContain("baoboo run");
    });
    it(`${way}: control, ready (0) still ends with the closing line`, async () => {
      const r = await run({ ready: async () => READY }, { short });
      expect(closes(r.text)).toBe(true);
    });
  }
  it("the readiness question is asked after the service install, not before", async () => {
    const order: string[] = [];
    await run({
      service: async () => (order.push("service"), { code: 0, changed: true }),
      ready: async () => (order.push("ready"), READY),
    });
    expect(order).toEqual(["service", "ready"]);
  });
});

describe("the readiness probe decides, not the service manager's own answer (FIX 11 point 3)", () => {
  for (const short of [false, true]) {
    it(`${short ? "--token" : "long"} wording: install says failed, but this version answers: no 'offline', no run command, closes`, async () => {
      const r = await run(
        { service: async () => ({ code: 1, changed: false }), ready: async () => READY },
        { short },
      );
      expect(closes(r.text)).toBe(true);
      expect(r.text).not.toMatch(/not online|isn't online|baoboo run|didn't start/i);
    });
    it(`${short ? "--token" : "long"} wording: install says failed and nothing answers: no Done, one command last`, async () => {
      const r = await run(
        { service: async () => ({ code: 1, changed: false }), ready: async () => NO_REPLY },
        { short },
      );
      expect(closes(r.text)).toBe(false);
      expect(r.out.at(-1)).toContain("baoboo service install");
    });
  }
});

describe("setup that saved the Claude Code path does not say nothing was changed", () => {
  it("a paired, otherwise complete computer: the saved cli_bin counts as a change", async () => {
    const h = scratch();
    paired(h);
    const bin = path.join(h, "bin");
    fs.mkdirSync(bin, { mode: 0o700 });
    fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const out: string[] = [];
    await setupCommand({
      home: h,
      deps: deps(h, {
        connect: () => ({ changed: false }),
        service: async () => ({ code: 0, changed: false }),
        ready: async () => READY,
      }),
      env: { PATH: bin, HOME: h },
      out: (l) => out.push(l),
    });
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBeTruthy();
    expect(out.join("\n")).not.toContain("nothing was changed");
  });
});

describe("setup keeps a verified service prerequisite intact", () => {
  it.each([false, true])("one usable no-screen next step, --token=%s", async (short) => {
    const r = await run(
      {
        ready: async () => NO_REPLY,
        service: async () => ({ code: 1, changed: false, reason: "no_screen" }),
      },
      { short },
    );
    expect(closes(r.text)).toBe(false);
    expect(r.out.at(-1)).toMatch(/Log in on the Mac's own screen and open Terminal there\./);
    expect(r.text.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo service install"]);
    expect(r.text).not.toMatch(/couldn't load|baoboo run|paste the install command/);
  });
  it("a foreign login item is not an instruction to try replacing it again", async () => {
    const r = await run({
      ready: async () => NO_REPLY,
      service: async () => ({ code: 1, changed: false, reason: "foreign" }),
    });
    expect(closes(r.text)).toBe(false);
    expect(r.out.at(-1)).toContain("Baoboo left a login item it did not make alone.");
    expect(r.text.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo service status"]);
  });
});

const verifiedServicePrerequisites = [
  ["no_screen", "Log in on the Mac's own screen", "service install"],
  ["foreign", "left a login item it did not make alone", "service status"],
  ["other_copy", "points to another copy", "service status"],
  ["unknown", "couldn't verify the login item", "service status"],
  ["gave_up", "stopped restarting Baoboo", "service status"],
  ["refused", "without sudo", "service install"],
] as const;

const lateSetupReadiness = [
  { code: 4, reason: "holder" },
  { code: 4, reason: "draining" },
  INCONCLUSIVE,
  NO_REPLY,
  OTHER,
] satisfies readonly ReadinessObservation[];

describe.each([false, true])("verified service prerequisites (token mode %s)", (short) => {
  describe.each(verifiedServicePrerequisites)("%s", (reason, prerequisite, remedy) => {
    it.each(lateSetupReadiness)("retains the prerequisite after $reason", async (observation) => {
      const order: string[] = [];
      const r = await run(
        {
          beforeService: async () => (order.push("before"), NO_REPLY),
          service: async () => (order.push("service"), { code: 1, changed: false, reason }),
          ready: async () => (order.push("after"), observation),
        },
        { short },
      );
      expect(order).toEqual(["before", "service", "after"]);
      expect(closes(r.text)).toBe(false);
      const commands = r.text.match(/^ {2}baoboo .+$/gm);
      if (observation.code === 1 || observation.code === 2)
        expect(commands).toEqual(["  baoboo " + remedy]);
      else {
        expect(commands).toHaveLength(1);
        expect(commands?.[0]).toMatch(/^ {2}baoboo status --ready --expect \S+$/);
      }
      expect(r.text).toContain(prerequisite);
      if (observation.code === 2)
        expect(r.text).toContain(`Version ${observation.version} of Baoboo is still answering`);
    });
  });
});
