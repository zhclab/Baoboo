// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { registerTools, unregisterTools } from "../src/commands/tools.js";
import { realServiceDeps } from "../src/commands/service.js";
import { realUninstallDeps } from "../src/commands/uninstall.js";
import { realDeps } from "../src/commands/doctor.js";
import { ConfigStore } from "../src/core/config.js";
import { RealHomeWriteError } from "../src/core/host-guard.js";
import { hostContext, makeTempDir } from "../src/core/host-paths.js";
import { baobooHome } from "../src/core/paths.js";
import { anchorRoot } from "../src/session-bind/roster-anchor.js";
import { prepareCodexHome, syncCodexAuthBack, userCodexHome } from "../src/headless/codex-cli.js";

const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};

describe("canary: forgetful calls land in the decoy home", () => {
  const decoy = hostContext().home;
  const realHome = process.env.BAOBOO_TEST_REAL_HOME!;

  it("the run's home is a decoy inside the run folder, not the real home", () => {
    expect(decoy).not.toBe(realHome);
    expect(
      fs.realpathSync(decoy).startsWith(fs.realpathSync(process.env.BAOBOO_TEST_RUN_ROOT!)),
    ).toBe(true);
    expect(os.homedir()).toBe(decoy);
    expect(baobooHome({})).toBe(path.join(decoy, ".baoboo"));
  });

  it("registerTools / unregisterTools with no user home and an env without HOME write the decoy only", () => {
    const bh = makeTempDir("baoboo-canary-");
    new ConfigStore(bh).upsertAgent(AGENT, "https://api.heybaoboo.com");
    fs.mkdirSync(path.join(decoy, ".codex"), { recursive: true });
    const r = registerTools({
      home: bh,
      agent: AGENT.handle,
      env: {},
      hosts: ["claude-code", "codex"],
    });
    expect(r.map((x) => x.ok)).toEqual([true, true]);
    expect(fs.existsSync(path.join(decoy, ".claude.json"))).toBe(true);
    expect(fs.readFileSync(path.join(decoy, ".codex", "config.toml"), "utf8")).toContain(
      "[mcp_servers.baoboo]",
    );
    unregisterTools({ home: bh });
    expect(
      JSON.parse(fs.readFileSync(path.join(decoy, ".claude.json"), "utf8")).mcpServers.baoboo,
    ).toBeUndefined();
  });

  it("the Codex login is carried from the user's own home (the decoy's) to the managed home, never back", () => {
    const user = userCodexHome({}, hostContext().home);
    expect(user).toBe(path.join(decoy, ".codex"));
    fs.mkdirSync(user, { recursive: true });
    const managed = makeTempDir("baoboo-canary-codex-");
    fs.writeFileSync(path.join(user, "auth.json"), '{"t":1}');
    prepareCodexHome(managed, user);
    expect(fs.readFileSync(path.join(managed, "auth.json"), "utf8")).toBe('{"t":1}');
    fs.writeFileSync(path.join(managed, "auth.json"), '{"t":2}', { mode: 0o600 });
    fs.utimesSync(
      path.join(managed, "auth.json"),
      new Date(Date.now() + 5000),
      new Date(Date.now() + 5000),
    );
    syncCodexAuthBack(managed, user);
    prepareCodexHome(managed, user);
    expect(fs.readFileSync(path.join(user, "auth.json"), "utf8")).toBe('{"t":1}');
  });

  it("the default dependencies of the service, uninstall and doctor commands name the decoy home", () => {
    expect(realServiceDeps().userHome).toBe(decoy);
    expect(realUninstallDeps(path.join(decoy, ".baoboo")).userHome).toBe(decoy);
    expect(realDeps(path.join(decoy, ".baoboo")).userHome).toBe(decoy);
  });

  it("the anchor outside the data folder is in the run's state folder", () => {
    expect(anchorRoot()).toBe(path.resolve(process.env.BAOBOO_TEST_STATE_DIR!));
  });

  it("a direct write to the real home throws, whatever the caller meant", () => {
    expect(() => fs.writeFileSync(path.join(realHome, ".claude.json"), "{}")).toThrow(
      RealHomeWriteError,
    );
    expect(() =>
      fs.mkdirSync(path.join(realHome, "Library", "Application Support", "Baoboo", "x"), {
        recursive: true,
      }),
    ).toThrow(RealHomeWriteError);
    expect(() =>
      fs.copyFileSync(path.join(decoy, ".claude.json"), path.join(realHome, ".codex", "auth.json")),
    ).toThrow(RealHomeWriteError);
  });
});
