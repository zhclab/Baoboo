// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { SETUP_SAID_NEXT_STEP_EXIT } from "@baoboo/protocol";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, type AgentConfig } from "../src/core/config.js";
import { SECOND_AI_NOTICE, setupCommand, type SetupDeps } from "../src/commands/setup.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const home = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "setup-add-"));
  dirs.push(d);
  return d;
};
const ai = (n: number): AgentConfig => ({
  handle: `1111222${n}`,
  actor_id: `01a${n}`,
  device_id: `d${n}`,
  driver: "claude-code",
  wake: ["channel", "headless"],
  file_roots: [],
});

function fake(h: string, next: AgentConfig) {
  const log: string[] = [];
  const deps: SetupDeps = {
    pair: async (o) => {
      log.push(`pair${o.aiName ? ` ${o.aiName}` : ""}`);
      new ConfigStore(h).upsertAgent(next, "https://api.heybaoboo.com");
      o.onCode({ code: "ABCD-EFGH" });
    },
    openUrl: () => undefined,
    connect: (app) => void log.push(`connect ${app}`),
    hostsFound: () => ["claude-code"],
    service: async () => (log.push("service"), 0),
    confirmFriends: async (a) => (log.push(`friends ${a.handle}`), "none"),
    nodeVersion: "22.1.0",
    platform: "darwin",
  };
  return { deps, log };
}

describe("baoboo setup --add", () => {
  it("pairs one more AI next to the first, says the second-AI notice once, and asks about friends for the new AI only", async () => {
    const h = home();
    new ConfigStore(h).upsertAgent(ai(1));
    const { deps, log } = fake(h, ai(2));
    const out: string[] = [];
    expect(
      await setupCommand({
        home: h,
        add: true,
        aiName: "Second",
        deps,
        env: {},
        out: (l) => out.push(l),
      }),
    ).toBe(0);
    expect(log).toEqual(["pair Second", "connect claude-code", "service", "friends 11112222"]);
    expect(new ConfigStore(h).load().agents.map((a) => a.device_id)).toEqual(["d1", "d2"]);
    const text = out.join("\n");
    expect(text).toContain(
      "Step 1 of 4: connect one more AI to this computer (already here: Baoboo ID 1111 2221).",
    );
    expect(out.filter((l) => l === SECOND_AI_NOTICE)).toHaveLength(1);
    expect(out.at(-1)).toContain("Baoboo ID 1111 2222");
  });

  it("a third AI: added the same way, the notice again only because one was added", async () => {
    const h = home();
    new ConfigStore(h).upsertAgent(ai(1));
    new ConfigStore(h).upsertAgent(ai(2));
    const { deps } = fake(h, ai(3));
    const out: string[] = [];
    expect(await setupCommand({ home: h, add: true, deps, env: {}, out: (l) => out.push(l) })).toBe(
      0,
    );
    expect(new ConfigStore(h).load().agents).toHaveLength(3);
    expect(out.at(-1)).toContain("Baoboo ID 1111 2223");
  });

  it("without --add on a computer with two AIs: nothing is paired, no crash; each AI is checked and the way to add one is said", async () => {
    const h = home();
    new ConfigStore(h).upsertAgent(ai(1));
    new ConfigStore(h).upsertAgent(ai(2));
    const { deps, log } = fake(h, ai(3));
    const out: string[] = [];
    expect(await setupCommand({ home: h, deps, env: {}, out: (l) => out.push(l) })).toBe(0);
    expect(log).toEqual(["connect claude-code", "service", "friends 11112221", "friends 11112222"]);
    const text = out.join("\n");
    expect(text).toContain(
      "Step 1 of 4: already connected (Baoboo ID 1111 2221, Baoboo ID 1111 2222). To add another AI, run:\n  baoboo setup --add",
    );
    expect(text).not.toContain(SECOND_AI_NOTICE);
    expect(text).toContain(
      "Done. To share a Claude Code conversation as Baoboo ID 1111 2221, say this in it:",
    );
    expect(text).toContain(
      "Done. To share a Claude Code conversation as Baoboo ID 1111 2222, say this in it:",
    );
  });

  it("a failed --add pairing says how to retry with --add and changes nothing", async () => {
    const h = home();
    new ConfigStore(h).upsertAgent(ai(1));
    const { deps } = fake(h, ai(2));
    deps.pair = async () => {
      throw new Error("You already have the most AIs for now.");
    };
    const out: string[] = [];
    expect(await setupCommand({ home: h, add: true, deps, env: {}, out: (l) => out.push(l) })).toBe(
      SETUP_SAID_NEXT_STEP_EXIT,
    );
    expect(out.join("\n")).toContain(
      "Connecting didn't finish. Details: You already have the most AIs for now.",
    );
    expect(out.join("\n")).toContain(
      "To get a new code, run your original setup command with the same options.",
    );
    expect(new ConfigStore(h).load().agents).toHaveLength(1);
  });
});

describe("an expired code says the app may have refused it (no free AI slot)", () => {
  it("the expiry sentence names the full-slots case and how to make room", async () => {
    const { PAIR_CODE_EXPIRED, pairCodeExpired } = await import("../src/commands/pair.js");
    expect(PAIR_CODE_EXPIRED).toContain("expired before it was approved");
    expect(PAIR_CODE_EXPIRED).toContain("You already have the most AIs for now.");
    expect(PAIR_CODE_EXPIRED).not.toContain("baoboo pair --start");
    expect(pairCodeExpired()).toContain("run your original command again with the same options");
  });
});
