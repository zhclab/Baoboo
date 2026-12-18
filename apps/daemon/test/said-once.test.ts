// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodePairingToken, SETUP_BY_TOKEN, SETUP_SAID_NEXT_STEP_EXIT } from "@baoboo/protocol";
import { ConfigStore } from "../src/core/config.js";
import { afterPairing, setupCommand, type SetupDeps } from "../src/commands/setup.js";
import { LINUX_OWN_USE_ONLY, WINDOWS_OWN_USE_ONLY } from "../src/core/linux-limit.js";
import {
  GATE_EXIT,
  GATE_SENTENCES,
  checkStartGate,
  cliGateRole,
  newerSentence,
  restoringSentence,
} from "../src/core/migrate/gate.js";
import { dataVersionPath } from "../src/core/migrate/data-version.js";

const TOKEN = encodePairingToken(new Uint8Array(16).fill(7));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const scratch = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-scratch-"));
  dirs.push(d);
  return d;
};
const agent = (n: number) => ({
  handle: `1111222${n}`,
  actor_id: `0a${n}`,
  device_id: `d${n}`,
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
});

function deps(h: string, over: Partial<SetupDeps>): SetupDeps {
  return {
    pair: async (o) => {
      const cs = new ConfigStore(h);
      cs.upsertAgent(agent(cs.load().agents.length + 1), "https://api.heybaoboo.com");
      if (o.token) {
        o.out(SETUP_BY_TOKEN.connecting);
        o.out(SETUP_BY_TOKEN.checkCode("1a2b:3c4d"));
        o.out(SETUP_BY_TOKEN.clickConnect);
      } else o.onCode?.({ code: "ABCD-EFGH" } as never);
    },
    openUrl: () => undefined,
    connect: () => ({ changed: true, file: path.join(h, ".claude.json") }),
    hostsFound: () => ["claude-code"],
    service: async () => ({ code: 0, changed: true }),
    confirmFriends: async () => "none",
    nodeVersion: "22.1.0",
    platform: "darwin",
    openClaudeSessions: () => [],
    ...over,
  };
}

const twice = (out: string[]): string[] =>
  out.filter((l, i) => l.trim() !== "" && out.indexOf(l) !== i);

const PLATFORMS = ["darwin", "linux", "win32"] as const;
const FRIENDS = ["none", "done", "no_window", "waiting_cli", "declined"] as const;

describe("setup says each line once", () => {
  for (const platform of PLATFORMS)
    for (const short of [true, false])
      for (const friends of FRIENDS)
        for (const variant of ["ok", "no-claude", "service-fails", "already-paired"] as const)
          it(`${platform}, ${short ? "--token" : "long"}, friends ${friends}, ${variant}`, async () => {
            const h = scratch();
            if (variant === "already-paired")
              new ConfigStore(h).upsertAgent(agent(9), "https://api.heybaoboo.com");
            const out: string[] = [];
            await setupCommand({
              home: h,
              ...(short ? { token: TOKEN } : {}),
              env: {},
              out: (l) => out.push(l),
              deps: deps(h, {
                platform,
                confirmFriends: async () => friends,
                ...(variant === "no-claude" ? { hostsFound: () => [] } : {}),
                ...(variant === "service-fails"
                  ? { service: async () => ({ code: 1, changed: false }) }
                  : {}),
              }),
            });
            expect(twice(out)).toEqual([]);
            const own = platform === "win32" ? WINDOWS_OWN_USE_ONLY : LINUX_OWN_USE_ONLY;
            const mentions = out.filter((l) => l.includes(own)).length;
            expect(mentions).toBe(platform === "darwin" ? 0 : 1);
          });

  it("the Linux own-use sentence is setup's first line, before pairing, in both wordings", async () => {
    for (const short of [true, false]) {
      const h = scratch();
      const out: string[] = [];
      await setupCommand({
        home: h,
        ...(short ? { token: TOKEN } : {}),
        env: {},
        out: (l) => out.push(l),
        deps: deps(h, { platform: "linux" }),
      });
      expect(out[0]).toBe(LINUX_OWN_USE_ONLY);
    }
  });

  it("`baoboo pair`'s closing lines say the sentence once too", () => {
    const h = scratch();
    new ConfigStore(h).upsertAgent(agent(1), "https://api.heybaoboo.com");
    for (const platform of PLATFORMS) {
      const out: string[] = [];
      afterPairing({
        home: h,
        handle: agent(1).handle,
        env: { HOME: h },
        out: (l) => out.push(l),
        platform,
      });
      expect(twice(out)).toEqual([]);
    }
  });
});

describe("every way setup stops says one next step and exits 'said'", () => {
  const NEXT_STEP =
    /(?:^|[.:;,)] )(?:to \w+, )?(?:copy|paste|run|quit|open|move|use|try|update|restart|delete|check|close|go back|wait|install|type|start)\b/i;
  const progress = (l: string) =>
    l === SETUP_BY_TOKEN.connecting ||
    l === SETUP_BY_TOKEN.clickConnect ||
    l.startsWith("Check code: ") ||
    /^Step \d of 4/.test(l);
  const fail =
    (code?: string, msg = "boom") =>
    async () => {
      throw Object.assign(new Error(msg), code ? { code } : {});
    };
  const cases: [string, Partial<SetupDeps>, string?][] = [
    ["old Node.js", { nodeVersion: "18.0.0" }],
    ["a used token", { pair: fail("not_found") }],
    ["nobody clicked Connect", { pair: fail("device_not_confirmed") }],
    ["Not mine", { pair: fail("device_revoked") }],
    ["no internet", { pair: fail(undefined, "fetch failed") }],
    ["paired, but no AI was added", { pair: async () => undefined }],
    ["a cut-off token", {}, "PAIR-12"],
  ];
  for (const short of [true, false])
    for (const [name, over, token] of cases) {
      if (!short && token) continue;
      it(`${short ? "--token" : "long"}: ${name}`, async () => {
        const h = scratch();
        const out: string[] = [];
        const code = await setupCommand({
          home: h,
          ...(short ? { token: token ?? TOKEN } : {}),
          env: {},
          out: (l) => out.push(l),
          deps: deps(h, { platform: "darwin", ...over }),
        });
        expect(code).toBe(SETUP_SAID_NEXT_STEP_EXIT);
        const steps = out.filter((l) => !progress(l) && NEXT_STEP.test(l));
        expect(steps, out.join("\n")).toHaveLength(1);
        expect(NEXT_STEP.test(out.at(-1)!), out.join("\n")).toBe(true);
        expect(twice(out)).toEqual([]);
      });
    }
});

describe("every refusal the data guard gives `setup` says one next step", () => {
  const NEXT_STEP =
    /(?:^|[.:;,)] )(?:to \w+, )?(?:copy|paste|run|quit|open|move|use|try|update|restart|delete|check|close|go back|wait|install|type)\b/gi;
  const steps = (l: string) => l.match(NEXT_STEP)?.length ?? 0;
  const all = [
    GATE_SENTENCES.damaged,
    GATE_SENTENCES.migrating,
    GATE_SENTENCES.notMigrated,
    GATE_SENTENCES.storeNewer("0a1"),
    newerSentence({ written_by: "unknown" }),
    newerSentence({ written_by: "0.9.0" }),
    newerSentence({ written_by: "0.9.0", schema_ahead: true }),
    newerSentence({ written_by: "0.9.0", schema_ahead: true, install_at_least: "0.9.0" }),
    restoringSentence(0),
    restoringSentence(3),
  ];
  for (const sentence of all)
    it(sentence, () => {
      expect(steps(sentence)).toBeGreaterThanOrEqual(1);
      expect(steps(sentence)).toBeLessThanOrEqual(1);
    });

  it("setup is behind the guard, and a damaged record refuses it with GATE_EXIT and the damaged sentence", () => {
    expect(cliGateRole("setup")).toBe("normal");
    const h = scratch();
    fs.writeFileSync(dataVersionPath(h), "garbage");
    const g = checkStartGate({ home: h, role: "normal" });
    expect(g.ok).toBe(false);
    if (!g.ok) {
      expect(g.refusal.exitCode).toBe(GATE_EXIT);
      expect(g.refusal.message).toBe(GATE_SENTENCES.damaged);
    }
  });
});
