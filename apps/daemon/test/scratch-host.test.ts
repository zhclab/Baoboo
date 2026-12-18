// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { diff, snapshot } from "../scripts/lib/home-snapshot.mjs";
import { RealConfigError, assertScratchHostEnv, scratchHost } from "../src/core/scratch-host.js";
import { registerTools } from "../src/commands/tools.js";
import { ConfigStore } from "../src/core/config.js";
import { makeTempDir } from "../src/core/host-paths.js";
import { watchRealConfig } from "./global-real-config-watch.js";

const made: string[] = [];
const tmp = (n: string): string => {
  const d = makeTempDir(n);
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const fakeRealHome = (): string => {
  const h = fs.realpathSync(tmp("scratch-real-"));
  fs.writeFileSync(
    path.join(h, ".claude.json"),
    JSON.stringify({ projects: { "/Users/owner/work/app": {} } }),
  );
  return h;
};
const fakeHost = (env: NodeJS.ProcessEnv, project: string): void => {
  const code = `const fs=require("fs"),p=require("path");const d=process.env.CLAUDE_CONFIG_DIR||process.env.HOME;
const f=p.join(d,".claude.json");let j={};try{j=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}
j.projects={...(j.projects||{}),[process.argv[1]]:{hasTrustDialogAccepted:true}};fs.writeFileSync(f,JSON.stringify(j))`;
  expect(spawnSync(process.execPath, ["-e", code, project], { env }).status).toBe(0);
};

describe("scratch host and the real-config guard", () => {
  it("refuses the real home without a scratch config folder, and the owner's own folders", () => {
    const home = fakeRealHome();
    expect(() => assertScratchHostEnv({ HOME: home }, { realHome: home })).toThrow(RealConfigError);
    expect(() => assertScratchHostEnv({}, { realHome: home })).toThrow(RealConfigError);
    for (const d of [".claude", ".claude/projects", ".claude.json"])
      expect(() =>
        assertScratchHostEnv(
          { HOME: "/x", CLAUDE_CONFIG_DIR: path.join(home, d) },
          { realHome: home },
        ),
      ).toThrow(RealConfigError);
    const login = path.join(home, ".claude-second");
    expect(() =>
      assertScratchHostEnv({ HOME: "/x", CLAUDE_CONFIG_DIR: login }, { realHome: home }),
    ).toThrow(RealConfigError);
    expect(() =>
      assertScratchHostEnv(
        { HOME: "/x", CLAUDE_CONFIG_DIR: login },
        { realHome: home, measuringDir: login },
      ),
    ).not.toThrow();
  });

  it("a host started through scratchHost writes only the scratch config", () => {
    const real = fakeRealHome();
    const before = snapshot(real);
    const sh = scratchHost(tmp("scratch-scratch-"));
    fakeHost(sh.env({ PATH: process.env.PATH }), "/private/tmp/bb-smoke/proj");
    expect(fs.readFileSync(path.join(sh.configDir, ".claude.json"), "utf8")).toContain("bb-smoke");
    expect(diff(before, snapshot(real)).changed).toEqual([]);
  });

  it("without the helper a leak is caught: the decoy real config gains a test folder and the run guard fails", () => {
    const real = fakeRealHome();
    const check = watchRealConfig(real);
    fakeHost(
      { PATH: process.env.PATH, HOME: real },
      "/private/var/folders/x/T/baoboo-bind-e2e-AbC123",
    );
    expect(check).toThrow(/REAL CLAUDE CODE CONFIG TOUCHED[\s\S]*baoboo-bind-e2e-AbC123/);
  });

  it("a real project the owner opened meanwhile is not a leak", () => {
    const real = fakeRealHome();
    const check = watchRealConfig(real);
    fakeHost({ PATH: process.env.PATH, HOME: real }, "/Users/owner/work/other");
    expect(check).not.toThrow();
  });

  it("setup writes the Baoboo entry into CLAUDE_CONFIG_DIR when it is set, and never into the (decoy) real home", () => {
    const real = fakeRealHome();
    fs.writeFileSync(
      path.join(real, ".claude.json"),
      JSON.stringify({ mcpServers: { baoboo: { command: "owner-own" } } }),
    );
    const bytes = fs.readFileSync(path.join(real, ".claude.json"), "utf8");
    const check = watchRealConfig(real);
    const cfg = tmp("scratch-cfg-");
    const bh = tmp("scratch-bh-");
    new ConfigStore(bh).upsertAgent(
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
    const r = registerTools({
      home: bh,
      env: { HOME: real, CLAUDE_CONFIG_DIR: cfg },
      userHome: real,
      hosts: ["claude-code"],
    });
    expect(r.map((x) => x.ok)).toEqual([true]);
    expect(fs.readFileSync(path.join(real, ".claude.json"), "utf8")).toBe(bytes);
    expect(
      JSON.parse(fs.readFileSync(path.join(cfg, ".claude.json"), "utf8")).mcpServers.baoboo,
    ).toBeDefined();
    expect(check).not.toThrow();
  });

  it("a rewrite of a registration in the (decoy) real config fails the run, even with no new project", () => {
    const real = fakeRealHome();
    fs.writeFileSync(
      path.join(real, ".claude.json"),
      JSON.stringify({
        mcpServers: { baoboo: { command: "node", env: { BAOBOO_HOME: "/Users/owner/.baoboo" } } },
      }),
    );
    const check = watchRealConfig(real);
    fs.writeFileSync(
      path.join(real, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          baoboo: { command: "node", env: { BAOBOO_HOME: "/tmp/baoboo-e2e-demo-x/home" } },
        },
      }),
    );
    expect(check).toThrow(/host registration names a test folder[\s\S]*baoboo-e2e-demo-x/);
  });
});
