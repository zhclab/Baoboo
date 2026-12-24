// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  CLAUDE_INSTALL_FOLDERS,
  backgroundCure,
  backgroundGaps,
  findClaudeBin,
  resolveClaudeProgram,
} from "../src/commands/claude-bin.js";
import { runChecks } from "../src/commands/doctor.js";
import { installedServicePath, serviceCommand, type ServiceDeps } from "../src/commands/service.js";
import { setupCommand, type SetupDeps } from "../src/commands/setup.js";
import { statusCommand } from "../src/commands/status.js";
import { ConfigStore, type AgentConfig } from "../src/core/config.js";
import { resolveExecutable } from "../src/core/host-paths.js";
import { folderRefusal } from "../src/core/service-path.js";

const installFolders = [...CLAUDE_INSTALL_FOLDERS];
beforeAll(() => void CLAUDE_INSTALL_FOLDERS.splice(0));
afterAll(() => void CLAUDE_INSTALL_FOLDERS.push(...installFolders));

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "b1-"));
  dirs.push(d);
  return d;
};

const AGENT: AgentConfig = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code",
  wake: ["channel", "headless"],
  file_roots: [],
};

function computer(folder: string, mode: number) {
  const userHome = tmp();
  const home = tmp();
  const dir = path.join(userHome, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, mode);
  const claude = path.join(dir, "claude");
  fs.writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const deps: ServiceDeps = {
    platform: "linux",
    userHome,
    uid: 1000,
    launchctl: async () => ({ code: 1, out: "" }),
    env: { XDG_RUNTIME_DIR: "/run/user/1000" },
    systemctl: async () => ({ code: 0, out: "" }),
  };
  const terminal = { HOME: userHome, PATH: `${dir}:/usr/bin:/bin` };
  const install = async (PATH = terminal.PATH): Promise<void> => {
    expect(
      await serviceCommand({
        sub: "install",
        home,
        argv1: process.execPath,
        env: { HOME: userHome, PATH },
        out: () => undefined,
        deps,
      }),
    ).toBe(0);
  };
  const jobPath = (): string | undefined => installedServicePath(deps, terminal);
  const gaps = () => backgroundGaps([AGENT], terminal, jobPath());
  return { userHome, home, dir, claude, deps, terminal, install, jobPath, gaps };
}

const LAYOUTS = [".npm-global/bin", ".nvm/versions/node/v22.12.0/bin", ".local/bin"];

describe("the terminal and the background find the same claude", () => {
  for (const umask of [0o022, 0o002])
    for (const folder of LAYOUTS)
      it(`umask ${umask.toString(8).padStart(4, "0")}, ${folder}`, async () => {
        const c = computer(folder, 0o777 & ~umask);
        await c.install();
        const inTerminal = resolveExecutable("claude", c.terminal);
        expect(inTerminal).toBe(c.claude);
        expect(resolveClaudeProgram("claude", { ...c.terminal, PATH: c.jobPath() })).toBe(
          inTerminal,
        );
        expect(findClaudeBin(c.terminal)).toBe(inTerminal);
        expect(c.gaps()).toEqual([]);
      });
});

describe("when the background cannot, the step said cures it", () => {
  it("a folder everyone may write: the chmod named, then the install, and the gap is gone", async () => {
    const c = computer("my tools/bin", 0o777);
    await c.install();
    const [gap] = c.gaps();
    expect(gap?.why).toContain("Anyone on this computer can change the folder");
    expect(gap?.fix).toBe(`chmod o-w '${c.dir}' && baoboo service install`);
    execFileSync("/bin/sh", ["-c", gap!.fix.split(" && ")[0]!]);
    await c.install();
    expect(c.gaps()).toEqual([]);
  });
  it("Claude Code installed after the job was set up: `baoboo service install` saves its folder", async () => {
    const c = computer(".npm-global/bin", 0o775);
    await c.install("/usr/bin:/bin");
    const [gap] = c.gaps();
    expect(gap?.fix).toBe("baoboo service install");
    expect(gap?.why).toContain(c.claude);
    await c.install();
    expect(c.gaps()).toEqual([]);
  });
  it("another user's folder: says so and where to get an own copy", () => {
    const c = computer("theirs/bin", 0o755);
    const cure = backgroundCure("claude", c.claude, process.getuid!() + 1);
    expect(cure.why).toContain("belongs to another user");
    expect(cure.why).toContain("https://claude.com/claude-code");
    expect(cure.fix).toBe("baoboo service install");
  });
});

describe("setup, status and doctor say it", () => {
  const open = async () => {
    const c = computer("open/bin", 0o777);
    await c.install();
    new ConfigStore(c.home).upsertAgent(AGENT, "https://api.heybaoboo.com");
    return c;
  };
  it("status", async () => {
    const c = await open();
    const out: string[] = [];
    await statusCommand({
      home: c.home,
      env: c.terminal,
      service: c.deps,
      out: (l) => out.push(l),
    });
    expect(out.join("\n")).toContain(`chmod o-w ${c.dir} && baoboo service install`);
  });
  it("setup", async () => {
    const c = await open();
    const out: string[] = [];
    const deps: SetupDeps = {
      pair: async () => undefined,
      openUrl: () => undefined,
      connect: () => undefined,
      hostsFound: () => [],
      service: async () => 0,
      confirmFriends: async () => "done",
      nodeVersion: "22.1.0",
      platform: "darwin",
      backgroundGaps: () => c.gaps(),
    };
    await setupCommand({ home: c.home, deps, env: {}, out: (l) => out.push(l) });
    expect(out.join("\n")).toContain(`chmod o-w ${c.dir} && baoboo service install`);
  });
  it("doctor", async () => {
    const c = await open();
    const checks = await runChecks({
      home: c.home,
      env: c.terminal,
      nodeVersion: "22.1.0",
      userHome: c.userHome,
      fetch: (async () => new Response("ok", { status: 200 })) as typeof fetch,
      which: (b) => resolveExecutable(b, c.terminal),
      run: async () => "2.1.325 (Claude Code)\n",
      readText: () => undefined,
      daemonRunning: () => true,
      authenticate: async () => undefined,
      bindingOf: () => ({ bound: false, pending: false, rosterSize: undefined }),
      serviceInstalled: () => true,
      loginService: async () => ({ state: "starts" as const }),
      liveStatus: () => [],
      serviceFindsClaude: () => false,
    });
    const check = checks.find((x) => x.id === "claude-service-path");
    expect(check?.fix).toBe(`chmod o-w ${c.dir} && baoboo service install`);
    expect(check?.detail).not.toContain("baoboo setup");
  });
});

describe("the one folder rule, every mode and owner", () => {
  it("left out only when everyone may write without the sticky bit, or it is a stranger's", () => {
    let cases = 0;
    for (let mode = 0; mode <= 0o7777; mode++)
      for (const owner of [0, 501, 777, undefined]) {
        const got = folderRefusal(
          "/x",
          () => 0o40000 | mode,
          () => owner,
          501,
        );
        const open = (mode & 0o002) !== 0 && (mode & 0o1000) === 0;
        const theirs = owner !== 0 && owner !== 501;
        expect(got).toBe(open ? "open_to_everyone" : theirs ? "not_yours" : undefined);
        cases++;
      }
    expect(cases).toBe(16384);
  });
});
