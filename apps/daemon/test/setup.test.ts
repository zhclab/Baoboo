// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { SETUP_SAID_NEXT_STEP_EXIT } from "@baoboo/protocol";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../src/core/config.js";
import { NO_REPLY } from "../src/commands/install-readiness.js";
import { approvalUrl, setupCommand, type SetupDeps } from "../src/commands/setup.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const home = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-setup-"));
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

function fake(h: string, over: Partial<SetupDeps> = {}) {
  const log: string[] = [];
  const deps: SetupDeps = {
    pair: async (o) => {
      log.push("pair");
      new ConfigStore(h).upsertAgent(AGENT, "https://api.heybaoboo.com");
      o.out("Connect code: ABCD-EFGH");
      o.onCode({ code: "ABCD-EFGH" });
    },
    openUrl: (u) => void log.push(`open ${u}`),
    connect: (app) => void log.push(`connect ${app}`),
    hostsFound: () => ["claude-code", "codex"],
    service: async () => (log.push("service"), 0),
    confirmFriends: async () => (log.push("friends"), "done"),
    nodeVersion: "22.1.0",
    platform: "darwin",
    ...over,
  };
  return { deps, log };
}

describe("baoboo setup", () => {
  it("pairs (code printed, approval page opened without the code in the URL), connects every host, installs the service, shows the friends window, prints the one line", async () => {
    const h = home();
    const { deps, log } = fake(h);
    const out: string[] = [];
    expect(await setupCommand({ home: h, deps, env: {}, out: (l) => out.push(l) })).toBe(0);
    expect(log).toEqual([
      "pair",
      "open https://heybaoboo.com/pair#code=ABCD-EFGH",
      "connect claude-code",
      "connect codex",
      "service",
      "friends",
    ]);
    expect(log.join(" ")).not.toContain("?code=");
    const last = out.at(-1)!;
    expect(last).toContain("Add this session to Baoboo as Baoboo ID 1111 2222");
    expect(last).toContain("Answer what they ask about this session");
  });
  it("is idempotent: when already paired it does not pair again, and everything else is re-checked", async () => {
    const h = home();
    new ConfigStore(h).upsertAgent(AGENT);
    const { deps, log } = fake(h);
    await setupCommand({ home: h, deps, env: {}, out: () => undefined });
    expect(log).not.toContain("pair");
    expect(log).toEqual(["connect claude-code", "connect codex", "service", "friends"]);
  });
  it("--no-service and --no-connect opt out; where there is no login service, the next step is `baoboo run`", async () => {
    const h = home();
    new ConfigStore(h).upsertAgent(AGENT);
    const a = fake(h);
    await setupCommand({
      home: h,
      deps: a.deps,
      noService: true,
      noConnect: true,
      env: {},
      out: () => undefined,
    });
    expect(a.log).toEqual(["friends"]);
    const b = fake(h, {
      platform: "linux",
      ready: async () => NO_REPLY,
      service: async () => ({ code: 1, changed: false, reason: "unsupported" }),
    });
    const out: string[] = [];
    await setupCommand({ home: h, deps: b.deps, env: {}, out: (l) => out.push(l) });
    expect(out.at(-1)).toBe("Baoboo is not running in the background. Next, run:\n  baoboo run");
    expect(out.join("\n")).not.toMatch(/(^|\n)Done\.|baoboo service install/);
  });
  it("old Node stops it before anything is touched; a failed pairing says how to retry; a headless machine gets the one-line instruction", async () => {
    const h = home();
    const old = fake(h, { nodeVersion: "20.0.0" });
    const oldOut: string[] = [];
    expect(
      await setupCommand({ home: h, deps: old.deps, env: {}, out: (l) => oldOut.push(l) }),
    ).toBe(SETUP_SAID_NEXT_STEP_EXIT);
    expect(oldOut.join("\n")).toContain(
      "Install a new one from https://nodejs.org, then run this again:\n  baoboo setup",
    );
    expect(old.log).toEqual([]);
    const bad = fake(h, {
      pair: async () => {
        throw new Error("the pairing code expired");
      },
    });
    const out: string[] = [];
    expect(await setupCommand({ home: h, deps: bad.deps, env: {}, out: (l) => out.push(l) })).toBe(
      SETUP_SAID_NEXT_STEP_EXIT,
    );
    expect(out.join("\n")).toContain(
      "To get a new code, run your original setup command with the same options.",
    );
    const g = home();
    new ConfigStore(g).upsertAgent(AGENT);
    const out2: string[] = [];
    await setupCommand({
      home: g,
      deps: fake(g, { confirmFriends: async () => "no_window" }).deps,
      env: {},
      out: (l) => out2.push(l),
    });
    expect(out2.join("\n")).toContain("baoboo allow");
  });
  it("a server that says this copy is too old gets the update step and the Mac-app words, then the same command again", async () => {
    const h = home();
    const bad = fake(h, {
      pair: async () => {
        throw Object.assign(new Error("old"), { code: "upgrade_required" });
      },
    });
    const out: string[] = [];
    expect(await setupCommand({ home: h, deps: bad.deps, env: {}, out: (l) => out.push(l) })).toBe(
      SETUP_SAID_NEXT_STEP_EXIT,
    );
    const t = out.join("\n");
    expect(t).toContain(
      "To get a current copy, open heybaoboo.com and follow the install steps for your computer.",
    );
    expect(t).toContain("After updating, run your original setup command with the same options.");
  });
  it("the approval URL: derived from the API host, overridable, none for a local server; never carries the code", () => {
    expect(approvalUrl("https://api.heybaoboo.com", {})).toBe("https://heybaoboo.com/pair");
    expect(approvalUrl("http://127.0.0.1:3000", {})).toBeUndefined();
    expect(approvalUrl("http://127.0.0.1:3000", { BAOBOO_WEB_URL: "http://localhost:8081/" })).toBe(
      "http://localhost:8081/pair",
    );
  });
});
