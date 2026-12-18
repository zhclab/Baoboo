// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { makeTempDir } from "../src/core/host-paths.js";
import { watchRealConfig } from "./global-real-config-watch.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

describe("the scratch write path", () => {
  it("a `baoboo pair` started without its guard switches (afterPairing -> registerTools) with the real HOME writes ~/.claude.json, and the run fails on it", () => {
    const base = fs.realpathSync(makeTempDir("scratch-demo-"));
    made.push(base);
    const realHome = path.join(base, "realhome");
    const bin = path.join(base, "bin");
    const demoHome = path.join(base, "baoboo-e2e-demo-Ab12", "home");
    for (const d of [realHome, bin, demoHome]) fs.mkdirSync(d, { recursive: true });
    const before = JSON.stringify({ mcpServers: { baoboo: { command: "baoboo", args: ["mcp"] } } });
    fs.writeFileSync(path.join(realHome, ".claude.json"), before);
    fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const check = watchRealConfig(realHome);
    const setup = path.join(here, "..", "src", "commands", "setup.ts");
    const script = path.join(base, "pair-tail.mjs");
    fs.writeFileSync(
      script,
      `const { afterPairing } = await import(${JSON.stringify(setup)});
       afterPairing({ home: process.env.BAOBOO_HOME, handle: "11112222", env: process.env, out: () => undefined, platform: "darwin" });`,
    );
    const r = spawnSync(process.execPath, ["--import", "tsx", script], {
      cwd: path.join(here, ".."),
      encoding: "utf8",
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        HOME: realHome,
        BAOBOO_HOME: demoHome,
        BAOBOO_TEST: "0",
        VITEST: "",
        TMPDIR: base,
      },
    });
    expect(r.status, r.stderr).toBe(0);
    const entry = JSON.parse(fs.readFileSync(path.join(realHome, ".claude.json"), "utf8"))
      .mcpServers.baoboo;
    expect(JSON.stringify(entry)).toContain(demoHome);
    expect(check).toThrow(/host registration names a test folder[\s\S]*baoboo-e2e-demo-Ab12/);
  });
});
