// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type DoctorDeps, runChecks } from "../src/commands/doctor.js";
import { registerTools } from "../src/commands/tools.js";
import { ConfigStore } from "../src/core/config.js";
import { RealHomeWriteError, evaluateWrite } from "../src/core/host-guard.js";
import { HOST_CONFIG_VARS } from "../src/core/host-config.js";
import { makeTempDir } from "../src/core/host-paths.js";
import { claudeFingerprint } from "../src/status/host-fingerprint.js";
import { watchRealConfig } from "./global-real-config-watch.js";

const made: string[] = [];
const tmp = (n: string): string => {
  const d = fs.realpathSync(makeTempDir(n));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
const paired = (): string => {
  const bh = tmp("config-cleanup-state-");
  new ConfigStore(bh).upsertAgent(AGENT, "https://api.heybaoboo.com");
  return bh;
};
const doctorDeps = (o: Partial<DoctorDeps>): DoctorDeps => ({
  env: {},
  home: paired(),
  userHome: tmp("config-cleanup-home-"),
  nodeVersion: "22.3.0",
  fetch: (async () => new Response("ok", { status: 200 })) as typeof fetch,
  which: (b) => (b === "claude" ? "/bin/claude" : undefined),
  run: async () => "2.1.307",
  readText: (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : undefined),
  daemonRunning: () => true,
  authenticate: async () => undefined,
  bindingOf: () => ({ bound: false, pending: false, rosterSize: undefined }),
  serviceInstalled: () => true,
  loginService: async () => ({ state: "starts" as const }),
  liveStatus: () => [],
  ...o,
});
const claudeMcp = async (d: DoctorDeps) => (await runChecks(d)).find((c) => c.id === "claude_mcp");
const configWith = (dir: string, j: unknown): void =>
  fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify(j));

describe("more cases", () => {
  it("a test worker has no CLAUDE_CONFIG_DIR at all (deleted, not set empty)", () => {
    expect(Object.prototype.hasOwnProperty.call(process.env, "CLAUDE_CONFIG_DIR")).toBe(false);
  });

  it("doctor reads the registration from CLAUDE_CONFIG_DIR when it is set, where setup wrote it", async () => {
    const userHome = tmp("config-cleanup-home-");
    const cfg = tmp("config-cleanup-config-");
    const env = { HOME: userHome, CLAUDE_CONFIG_DIR: cfg };
    expect(registerTools({ home: paired(), env, userHome, hosts: ["claude-code"] })[0]!.ok).toBe(
      true,
    );
    expect((await claudeMcp(doctorDeps({ env, userHome })))?.title).toMatch(
      new RegExp(
        `^Claude Code: ${path.join(cfg, ".claude.json").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: set up here`,
      ),
    );
    const other = tmp("config-cleanup-config-");
    configWith(userHome, { mcpServers: { baoboo: { command: "baoboo" } } });
    const c = await claudeMcp(
      doctorDeps({ env: { HOME: userHome, CLAUDE_CONFIG_DIR: other }, userHome }),
    );
    expect(c).toMatchObject({ level: "warn" });
    expect(c?.title).toContain(path.join(other, ".claude.json"));
    expect(c?.title).not.toMatch(/: set up here/);
    expect(c?.title).toContain("Baoboo isn't set up here");
  });

  it("the Claude fingerprint reads the sign-in identity from CLAUDE_CONFIG_DIR when it is set", () => {
    const home = tmp("config-cleanup-home-");
    const cfg = tmp("config-cleanup-config-");
    const env = { HOME: home, CLAUDE_CONFIG_DIR: cfg };
    configWith(cfg, { oauthAccount: { accountUuid: "a1" } });
    const a = claudeFingerprint({ env, home, run: {} });
    configWith(cfg, { oauthAccount: { accountUuid: "a2" } });
    expect(claudeFingerprint({ env, home, run: {} })).not.toBe(a);
  });

  it("sweep: Codex follows CODEX_HOME for the registration and doctor's read, never the home's ~/.codex", async () => {
    const userHome = tmp("config-cleanup-home-");
    const codex = tmp("config-cleanup-codex-");
    const env = { HOME: userHome, CODEX_HOME: codex };
    expect(registerTools({ home: paired(), env, userHome, hosts: ["codex"] })[0]!.ok).toBe(true);
    expect(fs.readFileSync(path.join(codex, "config.toml"), "utf8")).toContain(
      "[mcp_servers.baoboo]",
    );
    expect(fs.existsSync(path.join(userHome, ".codex"))).toBe(false);
  });

  it("a real project in a worktree named baoboo-* is not a leak; a project in the system temp folder is", () => {
    const real = tmp("config-cleanup-login-");
    configWith(real, { projects: {} });
    let check = watchRealConfig(real);
    configWith(real, { projects: { "/Users/owner/work/work-trees/scratch": {} } });
    expect(check).not.toThrow();
    check = watchRealConfig(real);
    configWith(real, {
      projects: { "/Users/owner/work/work-trees/scratch": {}, "/private/tmp/bb-smoke/proj": {} },
    });
    expect(check).toThrow(/bb-smoke/);
  });

  it("test entries already in the real config at the start are named in one line, not a failure, not removed", () => {
    const real = tmp("config-cleanup-login-");
    const projects = {
      "/Users/owner/work/work-trees/scratch": {},
      "/private/tmp/baoboo-test-run-rh-1/lane-x/project": {},
      "/Users/owner/bb-smoke/proj": {},
      "/Users/owner/baoboo-bind-e2e-7/home": {},
    };
    configWith(real, { projects });
    const lines: string[] = [];
    const w = vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => {
      lines.push(String(c));
      return true;
    });
    let check: () => string[];
    try {
      check = watchRealConfig(real);
    } finally {
      w.mockRestore();
    }
    const said = lines.filter((l) => l.includes("already in the real config"));
    expect(said).toHaveLength(1);
    for (const k of Object.keys(projects).slice(1)) expect(said[0]).toContain(k);
    expect(said[0]).not.toContain("work-trees/scratch");
    expect(check).not.toThrow();
    expect(
      Object.keys(JSON.parse(fs.readFileSync(path.join(real, ".claude.json"), "utf8")).projects),
    ).toEqual(Object.keys(projects));
  });

  it("a config unreadable at the start is NOT CHECKED (a failure that says so), never 'every old project is new'", () => {
    const real = tmp("config-cleanup-login-");
    fs.writeFileSync(path.join(real, ".claude.json"), '{"projects":{"/private/tmp/old":{}');
    const check = watchRealConfig(real);
    configWith(real, { projects: { "/private/tmp/old": {} } });
    let msg = "";
    try {
      check();
    } catch (e) {
      msg = String(e);
    }
    expect(msg).toMatch(/could not be read at the start/);
    expect(msg).not.toMatch(/test folder was added|registration changed/);
  });

  it("a config unreadable at the end is NOT CHECKED, never 'registration changed'", () => {
    const real = tmp("config-cleanup-login-");
    configWith(real, { mcpServers: { x: { command: "x" } } });
    const check = watchRealConfig(real);
    fs.writeFileSync(path.join(real, ".claude.json"), '{"mcpServers":');
    let msg = "";
    try {
      check();
    } catch (e) {
      msg = String(e);
    }
    expect(msg).toMatch(/could not be read at the end/);
    expect(msg).not.toMatch(/registration changed/);
  });

  it("a test's own baoboo entry in the test login is removed at the end, the login's own put back, reported", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(login);
    const own = { command: "baoboo", args: ["mcp"] };
    configWith(login, { numStartups: 3, mcpServers: { other: { command: "x" }, baoboo: own } });
    const check = watchRealConfig(real, [login]);
    configWith(login, {
      numStartups: 4,
      mcpServers: {
        other: { command: "x" },
        baoboo: { command: "node", env: { BAOBOO_HOME: "/tmp/baoboo-e2e-demo-x/home" } },
      },
    });
    const reported = check();
    expect(reported.join("\n")).toMatch(
      /removed the test's own baoboo registration[\s\S]*baoboo-e2e-demo-x/,
    );
    const after = JSON.parse(fs.readFileSync(path.join(login, ".claude.json"), "utf8"));
    expect(after).toEqual({ numStartups: 4, mcpServers: { other: { command: "x" }, baoboo: own } });
    configWith(login, { mcpServers: {} });
    const check2 = watchRealConfig(real, [login]);
    configWith(login, {
      mcpServers: {
        baoboo: { command: "node", args: ["/var/folders/x/T/baoboo-test-run-1/b.js"] },
      },
    });
    check2();
    expect(JSON.parse(fs.readFileSync(path.join(login, ".claude.json"), "utf8"))).toEqual({
      mcpServers: {},
    });
  });

  it("a scratch project Claude Code records in the test login is reported, not a failure", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(login);
    configWith(login, { projects: { "/Users/x/code/own": {} }, mcpServers: {} });
    const check = watchRealConfig(real, [login]);
    configWith(login, {
      projects: { "/Users/x/code/own": {}, "/private/var/folders/x/T/baoboo-test-run-1/proj": {} },
      mcpServers: {},
    });
    const reported = check();
    expect(reported.join("\n")).toMatch(
      /a project was recorded in the test login[\s\S]*baoboo-test-run-1\/proj/,
    );
  });
  it("the same scratch project in the owner's real config still fails the run", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(login);
    configWith(login, { mcpServers: {} });
    configWith(real, { projects: { "/Users/x/code/own": {} } });
    const check = watchRealConfig(real, [login]);
    configWith(real, {
      projects: { "/Users/x/code/own": {}, "/private/var/folders/x/T/baoboo-test-run-1/proj": {} },
    });
    expect(check).toThrow(
      /a test folder was added to the real Claude Code config[\s\S]*baoboo-test-run-1/,
    );
  });
  it("in the test login, a baoboo entry added under the recorded project still fails the run", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(login);
    configWith(login, { mcpServers: {} });
    const check = watchRealConfig(real, [login], { CLAUDE_CONFIG_DIR: login });
    configWith(login, {
      projects: {
        "/private/var/folders/x/T/baoboo-test-run-1/proj": {
          mcpServers: {
            baoboo: { command: "node", args: ["/var/folders/x/T/baoboo-test-run-1/b.js"] },
          },
        },
      },
      mcpServers: {},
    });
    expect(check).toThrow(/a baoboo entry of [\s\S]*projects\[[\s\S]*was added/);
  });

  it("anything else of ours in the test login still fails the run (it is watched like the real config)", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(login);
    configWith(login, { mcpServers: {} });
    const check = watchRealConfig(real, [login]);
    configWith(login, {
      mcpServers: {
        "baoboo-2": { command: "node", env: { BAOBOO_HOME: "/tmp/baoboo-e2e-x/home" } },
      },
    });
    expect(check).toThrow(
      /host registration names a test folder[\s\S]*claude-second[\s\S]*baoboo-2/,
    );
  });

  it("the owner's own MCP change during a run is reported, not a failure; one naming our test home fails", () => {
    const real = tmp("config-cleanup-login-");
    configWith(real, { mcpServers: { baoboo: { command: "baoboo", args: ["mcp"] } } });
    const check = watchRealConfig(real);
    configWith(real, {
      mcpServers: { baoboo: { command: "baoboo", args: ["mcp"] }, github: { command: "gh-mcp" } },
    });
    expect(check().join("\n")).toMatch(/host registration changed \(reported[\s\S]*github/);
    for (const bad of [
      "/home/u/x/baoboo-test-run-ab/home",
      ["", "synthetic", ["baoboo", "e2e", "workspace"].join("-"), "home"].join("/"),
      "/Users/o/bb-smoke/p",
    ]) {
      configWith(real, { mcpServers: { baoboo: { command: "baoboo", args: ["mcp"] } } });
      const c = watchRealConfig(real);
      configWith(real, {
        mcpServers: { baoboo: { command: "baoboo", args: ["mcp"], env: { BAOBOO_HOME: bad } } },
      });
      expect(c, bad).toThrow(/names a test folder/);
    }
    configWith(real, { projects: {} });
    const p = watchRealConfig(real);
    configWith(real, {
      projects: { "/Users/o/work/work-trees/scratch": {}, "/Users/o/work/x/baoboo-e2e-y/proj": {} },
    });
    expect(p).toThrow(/baoboo-e2e-y/);
    configWith(real, { projects: {} });
    const q = watchRealConfig(real);
    configWith(real, { projects: { "/Users/o/work/work-trees/scratch": {} } });
    expect(q).not.toThrow();
  });

  it("ANY change to the baoboo entry fails the run, test folder or not", () => {
    const own = { command: "baoboo", args: ["mcp"] };
    const cases: Array<[string, Record<string, unknown>]> = [
      ["removed", {}],
      ["rewritten", { baoboo: { command: "/usr/local/bin/baoboo", args: ["mcp"] } }],
      ["emptied", { baoboo: {} }],
    ];
    for (const [what, servers] of cases) {
      const real = tmp("config-cleanup-login-");
      configWith(real, { mcpServers: { baoboo: own, github: { command: "gh-mcp" } } });
      const check = watchRealConfig(real);
      configWith(real, { mcpServers: { github: { command: "gh-mcp" }, ...servers } });
      expect(check, what).toThrow(/the baoboo registration changed[\s\S]*\.claude\.json/);
    }
    const real = tmp("config-cleanup-login-");
    configWith(real, { mcpServers: {} });
    const check = watchRealConfig(real);
    configWith(real, { mcpServers: { baoboo: own } });
    expect(check).toThrow(/the baoboo registration changed/);
  });

  it("the Codex [mcp_servers.baoboo] table is held the same way; another Codex server's change is only reported", () => {
    const real = tmp("config-cleanup-login-");
    fs.mkdirSync(path.join(real, ".codex"));
    const toml = (b: string, o: string) =>
      fs.writeFileSync(
        path.join(real, ".codex", "config.toml"),
        `model = "m"\n\n[mcp_servers.other]\ncommand = "${o}"\n\n[mcp_servers.baoboo]\ncommand = "${b}"\n`,
      );
    toml("baoboo", "x");
    let check = watchRealConfig(real);
    toml("baoboo", "y");
    expect(check().join("\n")).toMatch(/host registration changed \(reported/);
    check = watchRealConfig(real);
    toml("/opt/other/baoboo", "y");
    expect(check).toThrow(/the baoboo registration changed[\s\S]*config\.toml/);
  });

  it("transcript folders a test left in the test login's projects/ are reported by name", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(path.join(login, "projects", "-Users-o-work-app"), { recursive: true });
    configWith(login, { mcpServers: {} });
    const check = watchRealConfig(real, [login]);
    fs.mkdirSync(path.join(login, "projects", "-tmp-baoboo-test-run-rh-AbC-tmp-realhost-probe-x1"));
    fs.mkdirSync(path.join(login, "projects", "-Users-o-work-other"));
    const reported = check().join("\n");
    expect(reported).toMatch(
      /left in the test login[\s\S]*-tmp-baoboo-test-run-rh-AbC-tmp-realhost-probe-x1/,
    );
    expect(reported).not.toMatch(/-Users-o-work-other/);
  });

  it("a test worker has none of the variables that move a host's settings (CODEX_HOME included)", () => {
    for (const v of [...HOST_CONFIG_VARS, "CLAUDE_CONFIG_DIR", "CODEX_HOME"])
      expect(Object.prototype.hasOwnProperty.call(process.env, v), v).toBe(false);
  });

  it("a guarded setup cannot write the test login (it is inside the real home and not the run's)", () => {
    const real = tmp("config-cleanup-login-");
    const login = path.join(real, ".claude-second");
    fs.mkdirSync(login);
    const cfg = {
      roots: [tmp("config-cleanup-scratch-")],
      protectedHomes: [real],
      protectedTmps: [],
      measuring: { dir: login },
    };
    expect(() => evaluateWrite(cfg, "writeFileSync", path.join(login, ".claude.json"))).toThrow(
      RealHomeWriteError,
    );
  });
});
