// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { updateCommand as realUpdateCommand, NOT_HTTPS_MESSAGE } from "../src/commands/update.js";
import { makeTestReleaseKey, signingFetch } from "./release-test-key.js";
import { versionInfo } from "../src/version.js";
import { inAiSession, refuseInsideAiSession } from "../src/commands/roster.js";
import { ConfigStore } from "../src/core/config.js";
import {
  looksLikeBaobooHome,
  uninstallCommand,
  type UninstallDeps,
} from "../src/commands/uninstall.js";
import { acquireLock } from "../src/core/lock.js";

const KEY = makeTestReleaseKey();
const updateCommand = (o: Parameters<typeof realUpdateCommand>[0]) =>
  realUpdateCommand({
    releaseKeys: [KEY.pub],
    ...o,
    ...(o.fetch ? { fetch: signingFetch(KEY, o.fetch) } : {}),
  });

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (p = "scratch-"): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
const offer = (body: object): typeof fetch =>
  (async (url: string) =>
    String(url).endsWith("latest.json")
      ? new Response(JSON.stringify(body), { status: 200 })
      : new Response("#!/bin/sh\n", { status: 200 })) as unknown as typeof fetch;
const H = "b".repeat(64);
const BASE = { BAOBOO_DL_BASE: "https://dl.test/x" };

describe("baoboo update", () => {
  it("passes the hash from latest.json to the installer; a release without one is not installed", async () => {
    let env: NodeJS.ProcessEnv | undefined;
    const out: string[] = [];
    await updateCommand({
      env: BASE,
      fetch: offer({ version: "99.0.0", sha256: H }),
      out: (l) => out.push(l),
      runScript: async (_s, e) => ((env = e), 0),
    });
    expect(env!.BAOBOO_EXPECT_SHA256).toBe(H);
    env = undefined;
    const code = await updateCommand({
      env: BASE,
      fetch: offer({ version: "99.0.0" }),
      out: (l) => out.push(l),
      runScript: async (_s, e) => ((env = e), 0),
    });
    expect(code).toBe(1);
    expect(env).toBeUndefined();
    expect(out.join("\n")).toMatch(
      /The update list is missing a valid file check code\. Baoboo skipped the update\./,
    );
  });
  it("an older version is refused with the true step (never --force), and only an explicit --force installs it", async () => {
    const cur = versionInfo().version;
    const older = `0.0.1`;
    expect(cur).not.toBe(older);
    let env: NodeJS.ProcessEnv | undefined;
    const out: string[] = [];
    const run = (force: boolean) =>
      updateCommand({
        env: BASE,
        force,
        fetch: offer({ version: older, sha256: H }),
        checkOffer: async () => "accepted",
        out: (l) => out.push(l),
        runScript: async (_s, e) => ((env = e), 0),
      });
    expect(await run(false)).toBe(0);
    expect(env).toBeUndefined();
    expect(out.join("\n")).toContain(
      "The offered Baoboo is older than yours, so Baoboo kept your copy.",
    );
    expect(out.join("\n")).not.toMatch(/--force/);
    expect(await run(true)).toBe(0);
    expect(env!.BAOBOO_FORCE).toBe("1");
    expect(out.join("\n")).toMatch(/Installing the older Baoboo, as you asked/);
  });
  it("an http address is refused with the reason", async () => {
    const out: string[] = [];
    expect(
      await updateCommand({
        env: { BAOBOO_DL_BASE: "http://dl.example.com/x" },
        out: (l) => out.push(l),
        runScript: async () => 0,
      }),
    ).toBe(1);
    expect(out).toEqual([NOT_HTTPS_MESSAGE]);
  });
});

describe("only the owner at a terminal can allow friends", () => {
  it("inside an AI session (Claude Code / Codex variables) allow / seed / review are refused, even with --yes", async () => {
    for (const env of [
      { CLAUDE_CODE_SESSION_ID: "s" },
      { CODEX_THREAD_ID: "t" },
      { CLAUDECODE: "1" },
    ]) {
      expect(inAiSession(env)).toBe(true);
      for (const sub of ["allow", "seed", "review"]) {
        const out: string[] = [];
        expect(refuseInsideAiSession(sub, env, (l) => out.push(l))).toBe(true);
        expect(out.join(" ")).toMatch(/won't let friends in from here/);
      }
    }
    expect(inAiSession({})).toBe(false);
    expect(
      refuseInsideAiSession(
        "allow",
        {},
        () => undefined,
        () => undefined,
      ),
    ).toBe(false);
    expect(refuseInsideAiSession("remove", { CLAUDECODE: "1" }, () => undefined)).toBe(false);
    const cli = fs.readFileSync(path.resolve(__dirname, "../src/cli.ts"), "utf8");
    expect(cli.match(/refuseInsideAiSession\(/g)).toHaveLength(2);
  });
});

describe("baoboo uninstall", () => {
  const AGENT = {
    handle: "11112222",
    actor_id: "01a",
    device_id: "d1",
    driver: "claude-code" as const,
    wake: ["channel" as const],
    file_roots: [] as string[],
  };
  function setup() {
    const home = tmp("scratch-home-");
    const userHome = tmp("scratch-user-");
    new ConfigStore(home).upsertAgent(AGENT, "https://api.heybaoboo.com");
    fs.mkdirSync(path.join(home, "agents", "d1"), { recursive: true });
    fs.writeFileSync(path.join(home, "agents", "d1", "device.key"), "KEY");
    fs.writeFileSync(
      path.join(userHome, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          baoboo: { type: "stdio", command: "x", args: [] },
          other: { type: "stdio", command: "y", args: [] },
        },
      }),
    );
    const calls: string[] = [];
    const deps: UninstallDeps = {
      service: async () => (calls.push("service uninstall"), "none"),
      stopPid: (pid) => (calls.push(`stop ${pid}`), true),
      identify: async () => ({
        exe: "/usr/local/bin/node",
        startEpochMs: Date.now() - 60_000,
        command: "node /usr/local/bin/baoboo run",
      }),
      userHome,
      isTty: true,
    };
    return { home, userHome, deps, calls };
  }
  it("stops the service, removes only the tool entry, keeps the keys by default and says what stays and how to remove them", async () => {
    const { home, userHome, deps, calls } = setup();
    const out: string[] = [];
    expect(await uninstallCommand({ home, deps, out: (l) => out.push(l), env: {} })).toBe(0);
    expect(calls).toEqual(["service uninstall"]);
    const doc = JSON.parse(fs.readFileSync(path.join(userHome, ".claude.json"), "utf8"));
    expect(doc.mcpServers.baoboo).toBeUndefined();
    expect(doc.mcpServers.other).toBeDefined();
    expect(fs.existsSync(path.join(home, "agents", "d1", "device.key"))).toBe(true);
    const t = out.join("\n");
    expect(t).toContain(`Still on this computer: ${home}`);
    expect(t).toContain("baoboo uninstall --delete-keys");
    expect(t).toContain("npm uninstall -g baoboo-cli");
  });
  it("--delete-keys asks first: No (and EOF, and no terminal) keeps everything; y deletes the folder", async () => {
    for (const answer of ["", "n", "no"]) {
      const { home, deps } = setup();
      const out: string[] = [];
      await uninstallCommand({
        home,
        deps,
        deleteKeys: true,
        ask: async () => answer,
        out: (l) => out.push(l),
        env: {},
      });
      expect(fs.existsSync(path.join(home, "agents", "d1", "device.key"))).toBe(true);
      expect(out.join("\n")).toMatch(/Baoboo kept its local data folder/);
    }
    const noTty = setup();
    const o2: string[] = [];
    await uninstallCommand({
      home: noTty.home,
      deps: { ...noTty.deps, isTty: false },
      deleteKeys: true,
      out: (l) => o2.push(l),
      env: {},
    });
    expect(fs.existsSync(path.join(noTty.home, "agents", "d1", "device.key"))).toBe(true);
    expect(o2.join("\n")).toMatch(/needs an answer in a terminal/);
    const yes = setup();
    const o3: string[] = [];
    await uninstallCommand({
      home: yes.home,
      deps: yes.deps,
      deleteKeys: true,
      ask: async () => "y",
      out: (l) => o3.push(l),
      env: {},
    });
    expect(fs.existsSync(yes.home)).toBe(false);
    expect(o3.join("\n")).toContain(`Deleted ${yes.home}`);
  });
  it("a copy that `baoboo run` keeps online is stopped; one the desktop app keeps is not touched", async () => {
    const { home, deps, calls } = setup();
    const lock = path.join(home, "agents", "d1", "engine.lock");
    const rel = acquireLock(lock, "run")!;
    const out: string[] = [];
    await uninstallCommand({ home, deps, out: (l) => out.push(l), env: {} });
    expect(calls).toContain(`stop ${process.pid}`);
    rel();
    const lock2 = acquireLock(lock, "desktop")!;
    calls.length = 0;
    const o2: string[] = [];
    await uninstallCommand({ home, deps, out: (l) => o2.push(l), env: {} });
    expect(calls).toEqual(["service uninstall"]);
    expect(o2.join("\n")).toMatch(/older Baoboo desktop app\. Quit that app to stop it/);
    lock2();
  });
  it("only a plainly Baoboo folder is ever deleted as a whole", () => {
    const home = tmp();
    expect(looksLikeBaobooHome(home)).toBe(false);
    fs.writeFileSync(path.join(home, "config.yaml"), "x");
    expect(looksLikeBaobooHome(home)).toBe(true);
    expect(looksLikeBaobooHome(os.homedir(), os.homedir())).toBe(false);
    expect(looksLikeBaobooHome("/")).toBe(false);
  });
});
