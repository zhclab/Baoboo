// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { uninstallCommand, type UninstallDeps } from "../src/commands/uninstall.js";
import { readServiceChoice, serviceCommand, type ServiceDeps } from "../src/commands/service.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function scratch() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-uninst-"));
  dirs.push(d);
  return { d, home: path.join(d, ".baoboo") };
}
function macDeps(userHome: string, calls: string[][]): ServiceDeps {
  return {
    platform: "darwin",
    uid: 501,
    userHome,
    env: {},
    launchctl: async (a: string[]) => {
      calls.push(a);
      return { code: 0, out: "" };
    },
  } as unknown as ServiceDeps;
}
const run = async (home: string, userHome: string, service: UninstallDeps["service"]) => {
  const out: string[] = [];
  const code = await uninstallCommand({
    home,
    deps: {
      service,
      stopBackground: async () => "not-running" as never,
      stopPid: () => true,
      userHome,
      isTty: false,
    },
    out: (l) => out.push(l),
    env: {},
    execPath: "/Applications/Baoboo.app/Contents/MacOS/baoboo-node",
  });
  return { code, text: out.join("\n") };
};

describe("baoboo uninstall where Baoboo never was", () => {
  it("creates no Baoboo folder and says nothing about one", async () => {
    const { d, home } = scratch();
    const calls: string[][] = [];
    const r = await run(home, d, async (sub) => {
      let found: "removed" | "none" | "foreign" | undefined;
      await serviceCommand({
        sub,
        home,
        deps: macDeps(d, calls),
        env: {},
        removing: (x) => (found = x),
      });
      return found ?? "failed";
    });
    expect(r.code).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
    expect(r.text).not.toMatch(/was not installed|if it was installed|Still on this computer/);
    expect(r.text.split("\n")[0]).not.toMatch(/^Start at login/);
  });

  it("a removed login item is said as removed, and no 'off' choice is left behind", async () => {
    const { d, home } = scratch();
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "config.yaml"), "agents: []\n");
    const calls: string[][] = [];
    const deps = macDeps(d, calls);
    const plist = path.join(d, "Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist");
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    const r = await run(home, d, async () => "removed");
    expect(r.text.split("\n")[0]).toBe("Start at login: removed.");
    expect(r.text).toContain("Still on this computer:");
    await serviceCommand({ sub: "uninstall", home, deps, env: {}, removing: () => undefined });
    expect(readServiceChoice(home)).toBeUndefined();
  });

  it("`baoboo service uninstall` on its own still remembers 'off' and says its sentence", async () => {
    const { d, home } = scratch();
    const out: string[] = [];
    await serviceCommand({
      sub: "uninstall",
      home,
      deps: macDeps(d, []),
      env: {},
      out: (l) => out.push(l),
    });
    expect(readServiceChoice(home)).toBe("off");
    expect(out.join("\n")).toMatch(/It was not installed/);
  });

  it("a login item that could not be checked is said with the next step", async () => {
    const { d, home } = scratch();
    const r = await run(home, d, async () => "failed");
    expect(r.text).toMatch(
      /Start at login: could not be checked\. To remove it, run this in Terminal:\n {2}baoboo service uninstall/,
    );
  });
});

describe("the daily update notice never creates the Baoboo folder", () => {
  it("no folder: no state file, no check started; with a folder: the check runs as before", async () => {
    const { updateNotice } = await import("../src/commands/update.js");
    const { home } = scratch();
    let spawned = 0;
    for (const cmd of ["uninstall", "doctor", "status"])
      updateNotice({ home, cmd, env: {}, isTty: true, spawnCheck: () => spawned++ });
    expect(fs.existsSync(home)).toBe(false);
    expect(spawned).toBe(0);
    fs.mkdirSync(home);
    updateNotice({ home, cmd: "uninstall", env: {}, isTty: true, spawnCheck: () => spawned++ });
    expect(spawned).toBe(0);
    updateNotice({ home, cmd: "doctor", env: {}, isTty: true, spawnCheck: () => spawned++ });
    expect(spawned).toBe(1);
    expect(fs.existsSync(path.join(home, "update-check.json"))).toBe(true);
  });
});

describe("baoboo uninstall speaks of the AI only where there was one", () => {
  const ONE_AI = `server: https://api.heybaoboo.com
agents:
  - handle: "11112222"
    actor_id: 0193a5c2-7b1e-7000-8000-00000000a001
    device_id: 0193a5c2-7b1e-7000-8000-00000000d001
    driver: codex
    wake: [channel, headless]
    file_roots: []
`;
  const STAYS = /To remove an AI from your account, open it in the Baoboo app/;
  it("no Baoboo folder: no line about an AI", async () => {
    const { d, home } = scratch();
    const r = await run(home, d, async () => "none");
    expect(r.code).toBe(0);
    expect(r.text).not.toMatch(STAYS);
    expect(fs.existsSync(home)).toBe(false);
  });
  it("a folder with no AI paired: no line about an AI", async () => {
    const { d, home } = scratch();
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "config.yaml"), "agents: []\n");
    const r = await run(home, d, async () => "none");
    expect(r.text).not.toMatch(STAYS);
  });
  it("a computer that had an AI: the line is said", async () => {
    const { d, home } = scratch();
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "config.yaml"), ONE_AI, { mode: 0o600 });
    const r = await run(home, d, async () => "none");
    expect(r.code).toBe(0);
    expect(r.text).toMatch(STAYS);
  });
});
