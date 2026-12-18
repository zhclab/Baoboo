// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  SANDBOX_BROAD_DENIES,
  sandboxReadDenies,
  sandboxSettings,
} from "../src/tasks/sandbox-claude.js";
import { claudeSandboxSettings } from "../src/headless/sandbox.js";
import { buildClaudeArgs } from "../src/headless/claude-cli.js";
import { teamSettings } from "../src/team/claude-run.js";
import { expectEvery } from "./every.js";

const C = "/private/var/folders/l9/abc/C";
const T = "/private/tmp/bb-1a2b3c4d/9f0e";
const input = {
  home: "/Users/me",
  copy: `${C}/baoboo-tasks/f1/work`,
  runTemp: T,
  taskDir: `${C}/baoboo-tasks/f1/task`,
  project: "/Volumes/Disk/code/proj",
  dataDir: "/Users/me/.baoboo",
  agentDir: "/Users/me/.baoboo/agents/a",
  list: (): string[] => {
    throw new Error("the boundary must not depend on what is listed at launch");
  },
};
const inside = (a: string, b: string) => a === b || b.startsWith(a + "/");

describe("hole 1: no relative read path anywhere (it resolves against the settings file's folder)", () => {
  it("Sandbox: allowRead is exactly the copy and the run temp, absolute", () => {
    const s = JSON.parse(sandboxSettings(["/Users"], input.copy, T)) as {
      sandbox: { filesystem: { allowRead: string[] } };
    };
    expect(s.sandbox.filesystem.allowRead).toEqual([input.copy, T]);
    expect(() => sandboxSettings(["/Users"], ".", T)).toThrow();
    expect(() => sandboxSettings(["/Users"], "work", T)).toThrow();
    expect(() => sandboxSettings(["/Users"], input.copy, "../t")).toThrow();
  });

  it("confined wake runs: the working folder by absolute path, never '.'", () => {
    const s = claudeSandboxSettings({
      execPolicy: "allow",
      denyPaths: ["/Users/me"],
      workdir: "/Volumes/Disk/proj",
      allowRead: [T],
    }) as { sandbox: { filesystem: { allowRead: string[] } } };
    expect(s.sandbox.filesystem.allowRead).toEqual(["/Volumes/Disk/proj", T]);
    expect(() =>
      claudeSandboxSettings({ execPolicy: "allow", denyPaths: [], workdir: "." }),
    ).toThrow();
    expect(() =>
      claudeSandboxSettings({
        execPolicy: "allow",
        denyPaths: [],
        workdir: "/p",
        allowRead: ["x"],
      }),
    ).toThrow();
    const args = buildClaudeArgs({
      extraArgs: [],
      sessionId: "s",
      resume: false,
      mcpConfigPath: "/r/mcp.json",
      execPolicy: "allow",
      builtinSandbox: true,
      confined: true,
      denyPaths: [],
      addDirs: [T],
      workdir: "/Volumes/Disk/proj",
    });
    const j = JSON.parse(args[args.indexOf("--settings") + 1]!) as {
      sandbox: { filesystem: { allowRead: string[] } };
    };
    expect(j.sandbox.filesystem.allowRead).toEqual(["/Volumes/Disk/proj", T]);
  });

  it("team forks: the project by absolute path, never '.'", () => {
    const s = JSON.parse(
      teamSettings({
        project: "/Volumes/Disk/proj",
        denies: ["/Users/me/.baoboo"],
        extraReads: [],
        readDenyRules: [],
      }),
    ) as { sandbox: { filesystem: { allowRead: string[] } } };
    expect(s.sandbox.filesystem.allowRead).toEqual(["/Volumes/Disk/proj"]);
    expectEvery(s.sandbox.filesystem.allowRead, (p) => p.startsWith("/"), "allowRead paths", {
      count: 1,
    });
  });
});

describe("hole 2: the broad roots are denied whole, ancestors included; nothing is listed at launch", () => {
  it("/private/tmp, the per-user folders and every broad root are denied whole under all spellings, without listing", () => {
    const r = sandboxReadDenies(input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const p of [
      "/private/tmp",
      "/tmp",
      "/System/Volumes/Data/private/tmp",
      "/private/var/folders",
      "/var/folders",
      "/private/var/tmp",
      "/var/tmp",
      "/Users",
      "/Volumes",
      "/Users/me",
      "/opt/homebrew/var",
      "/opt/homebrew/etc",
      "/usr/local/var",
      "/usr/local/etc",
      input.taskDir,
      `/System/Volumes/Data${input.taskDir}`,
      input.project,
      "/Library/Keychains",
    ])
      expect(r.deny, p).toContain(p);
    for (const b of SANDBOX_BROAD_DENIES) expect(r.deny).toContain(b);
    expect(r.deny.some((p) => p.startsWith("/private/tmp/") || p.startsWith("/tmp/"))).toBe(false);
    expect(r.deny.some((p) => /^\/private\/var\/folders\/[^/]+$/.test(p))).toBe(false);
  });

  it("the file tools' deny rules never name an ancestor of the copy or the run temp (deny rules beat working folders)", () => {
    const r = sandboxReadDenies(input);
    if (!r.ok) throw new Error(r.reason);
    const s = JSON.parse(sandboxSettings(r.deny, input.copy, T)) as {
      permissions: { deny: string[] };
      sandbox: { filesystem: { denyRead: string[] } };
    };
    expect(s.sandbox.filesystem.denyRead).toContain("/private/tmp");
    const named = s.permissions.deny
      .filter((x) => x.startsWith("Read(//"))
      .map((x) => x.slice("Read(/".length, -1).replace(/\/\*\*$/, ""));
    for (const f of [input.copy, T])
      expect(
        named.filter((p) => inside(p, f)),
        f,
      ).toEqual([]);
    expect(named).toContain(input.taskDir);
  });

  it("a sensitive folder that would cover the copy or the run temp still refuses the run", () => {
    expect(sandboxReadDenies({ ...input, project: `${C}/baoboo-tasks` })).toEqual({
      ok: false,
      reason: "deny_covers_copy",
    });
    expect(sandboxReadDenies({ ...input, hostConfigDir: "/private/tmp/bb-1a2b3c4d" })).toEqual({
      ok: false,
      reason: "deny_covers_copy",
    });
  });
});
