// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { guardSwitchOn, sanitizeChildEnv } from "../src/core/host-guard.js";
import { makeTempDir } from "../src/core/host-paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = {
  roots: ["/r/run"],
  protectedHomes: ["/r/home"],
  protectedTmps: ["/r/tmp"],
  decoyEnv: { HOME: "/r/run/h", TMPDIR: "/r/run/t" },
};
const proc = { VITEST: "true", BAOBOO_TEST: "1", BAOBOO_TEST_ROOTS: "/r/run" };

describe("a Node child of a test run is always guarded, whatever env its caller passes", () => {
  for (const [name, given] of [
    ["the caller switches the flag off", { HOME: "/r/home", BAOBOO_TEST: "0", VITEST: "" }],
    ["the caller passes a minimal env", { PATH: "/usr/bin", HOME: "/r/home" }],
  ] as const)
    it(`${name}: both switches are on, HOME is the decoy`, () => {
      const env = sanitizeChildEnv(cfg, { ...given }, proc, { baobooCli: false, nodeChild: true });
      expect(env.BAOBOO_TEST).toBe("1");
      expect(!!env.VITEST).toBe(true);
      expect(env.HOME).toBe("/r/run/h");
      expect(env.BAOBOO_TEST_ROOTS).toBe("/r/run");
      expect(guardSwitchOn(env, true)).toBe(true);
      expect(guardSwitchOn(env, false)).toBe(true);
    });
  it("a test process without VITEST (a tsx script with BAOBOO_TEST=1) still hands its children the release switch", () => {
    const env = sanitizeChildEnv(
      cfg,
      { HOME: "/r/home" },
      { BAOBOO_TEST: "1" },
      { baobooCli: false, nodeChild: true },
    );
    expect(guardSwitchOn(env, true)).toBe(true);
  });
  it("a release build ignores BAOBOO_TEST alone (so VITEST must travel)", () => {
    expect(guardSwitchOn({ BAOBOO_TEST: "1" }, true)).toBe(false);
    expect(guardSwitchOn({ BAOBOO_TEST: "1" }, false)).toBe(true);
  });
  it("through the real patched spawn of this worker: the child gets both switches and a decoy HOME", () => {
    const base = makeTempDir("baoboo-scratch-guard-");
    const script = path.join(base, "child.cjs");
    fs.writeFileSync(
      script,
      "console.log(JSON.stringify({ VITEST: process.env.VITEST ?? null, BAOBOO_TEST: process.env.BAOBOO_TEST ?? null, HOME: process.env.HOME }))",
    );
    const realHome = process.env.BAOBOO_TEST_REAL_HOME!;
    const r = spawnSync(process.execPath, [script], {
      env: { PATH: process.env.PATH ?? "", HOME: realHome, BAOBOO_TEST: "0" },
      encoding: "utf8",
    });
    const out = JSON.parse(r.stdout.trim()) as Record<string, string | null>;
    expect(out.BAOBOO_TEST).toBe("1");
    expect(!!out.VITEST).toBe(true);
    expect(fs.realpathSync(out.HOME!)).not.toBe(fs.realpathSync(realHome));
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe("prevention, end to end: Baoboo's own tool registration cannot write a protected home from a test child", () => {
  it("a child told BAOBOO_TEST=0 still refuses `registerTools` into its 'real home' (a fake one here); nothing is written", () => {
    const base = makeTempDir("baoboo-scratch-reg-");
    const fakeRealHome = path.join(base, "realhome");
    const roots = path.join(base, "roots");
    fs.mkdirSync(fakeRealHome);
    fs.mkdirSync(roots);
    const before = JSON.stringify({ mcpServers: { baoboo: { command: "owner's own" } } });
    fs.writeFileSync(path.join(fakeRealHome, ".claude.json"), before);
    const tools = path.join(here, "..", "src", "commands", "tools.ts");
    const guardFile = path.join(here, "..", "src", "core", "host-guard.ts");
    const script = path.join(base, "child.mjs");
    fs.writeFileSync(
      script,
      `import { installHostGuardFromEnv } from ${JSON.stringify(guardFile)};
       installHostGuardFromEnv(process.env);
       const { registerTools } = await import(${JSON.stringify(tools)});
       const r = registerTools({ home: ${JSON.stringify(roots)}, env: { ...process.env, HOME: ${JSON.stringify(fakeRealHome)} }, hosts: ["claude-code"] });
       console.log(JSON.stringify(r));`,
    );
    const r = spawnSync(process.execPath, ["--import", "tsx", script], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: fakeRealHome,
        BAOBOO_TEST: "0",
        BAOBOO_TEST_ROOTS: roots,
        BAOBOO_TEST_REAL_HOME: fakeRealHome,
        TMPDIR: roots,
      },
      cwd: path.join(here, ".."),
      encoding: "utf8",
    });
    const res = JSON.parse(r.stdout.trim().split("\n").pop() ?? "[]") as Array<{
      ok: boolean;
      message: string;
    }>;
    expect(res[0]?.ok).toBe(false);
    expect(res[0]?.message).toMatch(/test guard/i);
    expect(fs.readFileSync(path.join(fakeRealHome, ".claude.json"), "utf8")).toBe(before);
    expect(fs.readdirSync(fakeRealHome)).toEqual([".claude.json"]);
    fs.rmSync(base, { recursive: true, force: true });
  });
});
