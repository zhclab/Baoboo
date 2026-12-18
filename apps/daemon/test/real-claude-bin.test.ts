// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { realClaudeBin } from "../scripts/lib/real-claude-bin.js";

describe("realClaudeBin", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rcb-"));
  const real = path.join(dir, "claude-real");
  fs.writeFileSync(real, "#!/bin/sh\n", { mode: 0o755 });
  const link = path.join(dir, "claude");
  fs.symlinkSync(real, link);
  const clean = { PATH: dir } as NodeJS.ProcessEnv;
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("the script's own variable wins, resolved to the program", () => {
    expect(realClaudeBin(link, clean)).toBe(fs.realpathSync(real));
  });
  it("then BAOBOO_REAL_CLAUDE_BIN, then claude on PATH", () => {
    expect(realClaudeBin(undefined, { ...clean, BAOBOO_REAL_CLAUDE_BIN: link })).toBe(
      fs.realpathSync(real),
    );
    expect(realClaudeBin(undefined, clean)).toBe(fs.realpathSync(real));
  });
  it("no Claude Code: a loud error, not a Mac path", () => {
    expect(() => realClaudeBin(undefined, { PATH: "/nonexistent-scratch" })).toThrow(
      /no Claude Code here/,
    );
  });
  it("no real-host script or file names the one-Mac path any more", () => {
    const root = path.resolve(__dirname, "..", "..", "..");
    const needle = ["/opt/homebrew", "bin", "claude"].join("/");
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.(ts|mts|mjs|js)$/.test(e.name) && fs.readFileSync(f, "utf8").includes(needle))
          hits.push(path.relative(root, f));
      }
    };
    for (const d of ["apps/daemon/scripts", "apps/daemon/test"])
      if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
    expect(hits).toEqual([]);
  });
});
