// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeTempDir } from "../src/core/host-paths.js";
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
const write = (file: string, j: unknown): void => fs.writeFileSync(file, JSON.stringify(j));

function account() {
  const real = tmp("cfgwatch-real-");
  const acct = path.join(real, ".claude-acct");
  fs.mkdirSync(acct);
  const run = path.join(tmp("cfgwatch-run-"), "baoboo-test-run-cfgwatch");
  fs.mkdirSync(run);
  const acctFile = path.join(acct, ".claude.json");
  const homeFile = path.join(real, ".claude.json");
  const acctStart = {
    numStartups: 10,
    projects: {
      "/Users/x/code/own": {},
      "/private/tmp/claude-501/s1/scratchpad/example/project": {},
    },
    mcpServers: { other: { command: "other-tool" } },
  };
  const homeStart = { numStartups: 3, projects: { "/private/tmp/old-project": {} } };
  write(acctFile, acctStart);
  write(homeFile, homeStart);
  const check = watchRealConfig(real, [], { CLAUDE_CONFIG_DIR: acct }, run);
  return { real, acct, run, acctFile, homeFile, acctStart, homeStart, check };
}

describe("the real-config watch blames the run's own changes, not a live session's", () => {
  it("live sessions write both configs during the run (history, their projects, a temp-folder session, the owner's own server): not a failure", () => {
    const a = account();
    write(a.acctFile, {
      ...a.acctStart,
      numStartups: 11,
      history: ["a prompt"],
      projects: {
        ...a.acctStart.projects,
        "/Users/x/code/work-trees/scratch": {},
        "/private/tmp/claude-501/s2/scratchpad/probe": {},
      },
      mcpServers: { other: { command: "other-tool", args: ["--v2"] } },
    });
    write(a.homeFile, { ...a.homeStart, numStartups: 4, tipsHistory: { x: 1 } });
    let reported: string[] = [];
    expect(() => (reported = a.check())).not.toThrow();
    expect(reported.join("\n")).toMatch(
      /another program, not this run[\s\S]*s2\/scratchpad\/probe/,
    );
    expect(reported.join("\n")).toMatch(/a host registration changed[\s\S]*other/);
  });

  it("a test that adds a project of this run to the account's config still fails the run", () => {
    const a = account();
    write(a.acctFile, {
      ...a.acctStart,
      projects: { ...a.acctStart.projects, [path.join(a.run, "tmp", "f-1", "proj")]: {} },
    });
    expect(a.check).toThrow(/a test folder was added[\s\S]*baoboo-test-run-cfgwatch/);
  });

  it("a test that registers a server naming a test folder in the account's config still fails the run", () => {
    const a = account();
    write(a.acctFile, {
      ...a.acctStart,
      mcpServers: {
        ...a.acctStart.mcpServers,
        helper: { command: "node", args: [path.join(a.run, "tmp", "x.js")] },
      },
    });
    expect(a.check).toThrow(/host registration names a test folder[\s\S]*helper/);
  });

  it("a test that touches the account's baoboo entry still fails the run", () => {
    const a = account();
    write(a.acctFile, {
      ...a.acctStart,
      mcpServers: { ...a.acctStart.mcpServers, baoboo: { command: "baoboo", args: ["mcp"] } },
    });
    expect(a.check).toThrow(/baoboo/);
  });

  it("the owner's ~/.claude.json stays strict: any new temporary project there fails, this run's or not", () => {
    const a = account();
    write(a.homeFile, {
      ...a.homeStart,
      projects: { ...a.homeStart.projects, "/private/tmp/bb-smoke/proj": {} },
    });
    expect(a.check).toThrow(
      /a test folder was added to the real Claude Code config[\s\S]*bb-smoke/,
    );
  });

  it("an app rewrites its own config file (which already names a temp folder) during the run: not a failure; a test folder server in it fails", () => {
    const a = account();
    const cursor = path.join(a.real, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursor));
    const start = { mcpServers: { tool: { command: "/private/tmp/old-tool/bin" } }, ui: 1 };
    write(cursor, start);
    const check = watchRealConfig(a.real, [], { CLAUDE_CONFIG_DIR: a.acct }, a.run);
    write(cursor, { ...start, ui: 2, recent: ["/private/tmp/x"] });
    expect(check).not.toThrow();
    const again = watchRealConfig(a.real, [], { CLAUDE_CONFIG_DIR: a.acct }, a.run);
    write(cursor, {
      ...start,
      mcpServers: { ...start.mcpServers, t2: { command: path.join(a.run, "t.js") } },
    });
    expect(again).toThrow(/host registration names a test folder[\s\S]*mcp\.json[\s\S]*t2/);
  });
});

describe("this run's folder written outside a server list still fails the run", () => {
  it("an app config file: this run's folder under a key that is not a server", () => {
    const a = account();
    const cursor = path.join(a.real, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursor));
    const start = { mcpServers: { tool: { command: "/private/tmp/old-tool/bin" } }, ui: 1 };
    write(cursor, start);
    const check = watchRealConfig(a.real, [], { CLAUDE_CONFIG_DIR: a.acct }, a.run);
    write(cursor, { ...start, recentWorkspaces: [path.join(a.run, "tmp", "w-1")] });
    expect(check).toThrow(/names this run's own folder[\s\S]*mcp\.json/);
  });

  it("the account's login config: this run's folder outside its projects and servers", () => {
    const a = account();
    write(a.acctFile, { ...a.acctStart, lastCwd: path.join(a.run, "tmp", "w-2") });
    expect(a.check).toThrow(/names this run's own folder[\s\S]*\.claude-acct/);
  });

  it("a live session's write elsewhere in the same files (no folder of this run) still passes", () => {
    const a = account();
    const cursor = path.join(a.real, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursor));
    write(cursor, { mcpServers: {}, ui: 1 });
    const check = watchRealConfig(a.real, [], { CLAUDE_CONFIG_DIR: a.acct }, a.run);
    write(cursor, { mcpServers: {}, ui: 2, recent: ["/private/tmp/other-run/w"] });
    write(a.acctFile, { ...a.acctStart, lastCwd: "/private/tmp/claude-501/s9/scratchpad" });
    expect(check).not.toThrow();
  });
});

describe("the test login's own project record is reported, not a failure", () => {
  function login() {
    const a = account();
    const dir = path.join(a.real, ".claude-measure");
    fs.mkdirSync(dir);
    const file = path.join(dir, ".claude.json");
    const start = { projects: { "/Users/x/code/own": {} }, mcpServers: {} };
    write(file, start);
    const check = watchRealConfig(a.real, [dir], { CLAUDE_CONFIG_DIR: a.acct }, a.run);
    return { ...a, file, start, check };
  }

  it("Claude Code records a project inside this run's folder in the test login: reported", () => {
    const l = login();
    const proj = path.join(l.run, "tmp", "cell-1", "proj");
    write(l.file, {
      ...l.start,
      projects: {
        ...l.start.projects,
        [proj]: { allowedTools: [], mcpServers: {}, hasTrustDialogAccepted: true },
      },
    });
    let reported: string[] = [];
    expect(() => (reported = l.check())).not.toThrow();
    expect(reported.join("\n")).toMatch(
      /a project was recorded in the test login[\s\S]*cell-1\/proj/,
    );
  });

  it("a server naming this run's folder inside such a project still fails", () => {
    const l = login();
    const proj = path.join(l.run, "tmp", "cell-2", "proj");
    write(l.file, {
      ...l.start,
      projects: { [proj]: { mcpServers: { h: { command: path.join(l.run, "h.js") } } } },
    });
    expect(l.check).toThrow(/names this run's own folder[\s\S]*\.claude-measure/);
  });

  it("this run's folder under any other key of the test login still fails", () => {
    const l = login();
    write(l.file, { ...l.start, lastCwd: path.join(l.run, "tmp", "w-3") });
    expect(l.check).toThrow(/names this run's own folder[\s\S]*\.claude-measure/);
  });
});
