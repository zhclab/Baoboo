// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { pidFromFile } from "./pid-file.js";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { processAlive } from "./leak-guard-teardown.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const daemon = path.resolve(here, "..");

describe("the leak guard is wired to the safe teardown", () => {
  it("its source removes the file's temp folder only through teardownTemp", () => {
    const src = fs.readFileSync(path.join(here, "setup-leak-guard.ts"), "utf8");
    expect(src).toMatch(/await teardownTemp\(\s*fileTmp,/);
    expect(src).not.toMatch(/fs\.rmSync\(\s*fileTmp/);
  });

  it("a file that leaves a writing child fails by naming it; no ENOTEMPTY; the child is gone", () => {
    const pidFile = path.join(process.env.TMPDIR!, "scratch-wiring-child.pid");
    const vitest = path.join(
      path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
      "vitest.mjs",
    );
    const r = spawnSync(
      process.execPath,
      [vitest, "run", "--config", "test/fixtures/write-guard/wiring/vitest.config.ts"],
      {
        cwd: daemon,
        env: { ...process.env, BAOBOO_HG1_PID_FILE: pidFile },
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    const out = `${r.stdout}\n${r.stderr}`;
    const pid = pidFromFile(pidFile);
    fs.rmSync(pidFile, { force: true });
    expect(r.status).not.toBe(0);
    expect(out).toMatch(/leak guard: this test file left things behind/);
    expect(out).toContain(`child process still running: pid ${pid}`);
    expect(out).not.toMatch(/ENOTEMPTY/);
    expect(processAlive(pid)).toBe(false);
  }, 150_000);
});
