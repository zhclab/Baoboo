// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../src/core/config.js";
import { resolveExecutable } from "../src/core/host-paths.js";
import { findClaudeBin, refreshClaudeBin, rememberClaudeBin } from "../src/commands/claude-bin.js";
import { servicePath } from "../src/commands/service.js";
import { setupCommand, type SetupDeps } from "../src/commands/setup.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "claude-path-"));
  dirs.push(d);
  return d;
};

describe("servicePath keeps the person's and root's group-writable folders", () => {
  const modes: Record<string, number> = {
    "/opt/homebrew/bin": 0o40775,
    "/usr/local/bin": 0o40775,
    "/usr/bin": 0o40755,
    "/opt/other": 0o40775,
    "/tmp/x": 0o40777,
  };
  const mode = (d: string): number | undefined => modes[d];
  const P = Object.keys(modes).join(":");
  it("root-owned 0o775 folders stay; world-writable folders go", () => {
    expect(servicePath(P, mode, () => 0, 501)).toBe(
      "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/opt/other",
    );
  });
  it("a user-owned 0o775 Homebrew folder stays", () => {
    expect(servicePath("/opt/homebrew/bin", mode, () => 501, 501)).toBe("/opt/homebrew/bin");
  });
  it("a 0o775 install folder owned by someone else, or unknown, is dropped", () => {
    expect(servicePath("/usr/local/bin", mode, () => 777, 501)).toBeUndefined();
    expect(servicePath("/usr/local/bin", mode, () => undefined, 501)).toBeUndefined();
  });
  it("a world-writable install folder is dropped even when root owns it", () => {
    expect(
      servicePath(
        "/usr/local/bin",
        () => 0o40777,
        () => 0,
        501,
      ),
    ).toBeUndefined();
  });
});

describe("claude is found again, once, and what is checked is what runs", () => {
  const mkBin = (dir: string, mode = 0o755): string => {
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, mode);
    const f = path.join(dir, "claude");
    fs.writeFileSync(f, "#!/bin/sh\n", { mode: 0o755 });
    return f;
  };
  const agentRow = (cli_bin?: string) => ({
    handle: "11112222",
    actor_id: "01a",
    device_id: "d1",
    driver: "claude-code" as const,
    wake: ["channel" as const, "headless" as const],
    file_roots: [] as string[],
    ...(cli_bin ? { cli_bin } : {}),
  });
  const setBin = (h: string, bin: string): void => {
    new ConfigStore(h).update((c) => ({
      ...c,
      agents: c.agents.map((a) => ({ ...a, cli_bin: bin })),
    }));
  };
  it("findClaudeBin searches PATH, the given install folders and ~/.local/bin, nothing else", () => {
    const root = tmp();
    const real = mkBin(path.join(root, "home", ".local", "bin"));
    expect(findClaudeBin({ HOME: path.join(root, "home"), PATH: "" }, [])).toBe(real);
    expect(findClaudeBin({ HOME: path.join(root, "nohome"), PATH: "" }, [])).toBeUndefined();
  });
  it("a claude in a folder others may write (0777) is never found, so never stored (the login item's PATH rule)", () => {
    const root = tmp();
    mkBin(path.join(root, "evil"), 0o777);
    expect(findClaudeBin({ HOME: root, PATH: path.join(root, "evil") }, [])).toBeUndefined();
  });
  it("refresh: a gone cli_bin is replaced in the settings by the claude found again, and said", () => {
    const root = tmp();
    const h = path.join(root, "h");
    fs.mkdirSync(h);
    const real = mkBin(path.join(root, "new"));
    new ConfigStore(h).upsertAgent(agentRow("/opt/gone/bin/claude"), "https://api.heybaoboo.com");
    const lines: string[] = [];
    refreshClaudeBin(h, { HOME: root, PATH: path.join(root, "new") }, (l) => lines.push(l), []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBe(real);
    expect(lines.join("\n")).toContain(real);
  });
  it("refresh: nowhere to be found leaves cli_bin as it is (host_missing stays true) and says what to do", () => {
    const root = tmp();
    const h = path.join(root, "h");
    fs.mkdirSync(h);
    new ConfigStore(h).upsertAgent(agentRow("/opt/gone/bin/claude"), "https://api.heybaoboo.com");
    const lines: string[] = [];
    refreshClaudeBin(h, { HOME: root, PATH: "" }, (l) => lines.push(l), []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBe("/opt/gone/bin/claude");
    expect(lines.join("\n")).toMatch(/can't find Claude Code[\s\S]*baoboo doctor/);
  });
  it("refresh: a cli_bin that still runs, and one that is not claude, are left alone and silent", () => {
    const root = tmp();
    const h = path.join(root, "h");
    fs.mkdirSync(h);
    const here = mkBin(path.join(root, "here"));
    const lines: string[] = [];
    new ConfigStore(h).upsertAgent(agentRow(here), "https://api.heybaoboo.com");
    refreshClaudeBin(h, { HOME: root, PATH: path.join(root, "here") }, (l) => lines.push(l), []);
    setBin(h, "/opt/gone/mytool");
    refreshClaudeBin(h, { HOME: root, PATH: path.join(root, "here") }, (l) => lines.push(l), []);
    expect(lines).toEqual([]);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBe("/opt/gone/mytool");
  });
  it("refresh at start: an AI paired without a path gets one; an adapter host's AI (cli set) does not", () => {
    const root = tmp();
    const h = path.join(root, "h");
    fs.mkdirSync(h);
    const real = mkBin(path.join(root, "bin"));
    const env = { HOME: root, PATH: path.join(root, "bin") };
    new ConfigStore(h).upsertAgent(agentRow(), "https://api.heybaoboo.com");
    new ConfigStore(h).update((c) => ({
      ...c,
      agents: c.agents.map((a) => ({ ...a, cli: "stub" })),
    }));
    refreshClaudeBin(h, env, () => undefined, []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBeUndefined();
    new ConfigStore(h).update((c) => ({
      ...c,
      agents: c.agents.map((a) => ({ ...a, cli: undefined })),
    }));
    const lines: string[] = [];
    refreshClaudeBin(h, env, (l) => lines.push(l), []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBe(real);
    expect(lines).toEqual([]);
  });
  it("resolveExecutable is not changed: a gone path stays gone, whatever else is on PATH", () => {
    const root = tmp();
    mkBin(path.join(root, "p"));
    expect(
      resolveExecutable("/opt/gone/bin/claude", { HOME: root, PATH: path.join(root, "p") }),
    ).toBeUndefined();
  });
  it("remember: stores the filtered claude for a new AI; BAOBOO_CLAUDE_BIN set or an owner's cli_bin is kept", () => {
    const root = tmp();
    const h = path.join(root, "h");
    fs.mkdirSync(h);
    const real = mkBin(path.join(root, "bin"));
    const env = { HOME: root, PATH: path.join(root, "bin") };
    new ConfigStore(h).upsertAgent(agentRow(), "https://api.heybaoboo.com");
    rememberClaudeBin(h, "d1", { ...env, BAOBOO_CLAUDE_BIN: "/x/claude" }, []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBeUndefined();
    rememberClaudeBin(h, "d1", env, []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBe(real);
    setBin(h, "/mine/claude");
    rememberClaudeBin(h, "d1", env, []);
    expect(new ConfigStore(h).load().agents[0]?.cli_bin).toBe("/mine/claude");
  });
});

describe("setup stores the full path of claude", () => {
  it("cli_bin is written at pairing and used afterwards", async () => {
    const root = tmp();
    const h = path.join(root, "h");
    fs.mkdirSync(h);
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.chmodSync(bin, 0o755);
    const claude = path.join(bin, "claude");
    fs.writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
    const deps: SetupDeps = {
      pair: async (o) => {
        new ConfigStore(h).upsertAgent(
          {
            handle: "11112222",
            actor_id: "01a",
            device_id: "d1",
            driver: "claude-code",
            wake: ["channel", "headless"],
            file_roots: [],
          },
          "https://api.heybaoboo.com",
        );
        o.onCode({ code: "ABCD-EFGH" });
      },
      openUrl: () => undefined,
      connect: () => ({ changed: true }),
      hostsFound: () => ["claude-code"],
      service: async () => ({ code: 0, changed: true }),
      confirmFriends: async () => "none",
      nodeVersion: "22.1.0",
      platform: "darwin",
      openClaudeSessions: () => [],
    };
    await setupCommand({ home: h, deps, env: { PATH: bin }, out: () => undefined });
    const cfg = new ConfigStore(h).load();
    expect(cfg.agents[0]?.cli_bin).toBe(claude);
  });
});
