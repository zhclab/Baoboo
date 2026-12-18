// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const daemon = path.resolve(here, "..");

describe("the signal guard is wired into the daemon suite", () => {
  it("a file that signals its own group is refused every time, fails by name, and its group lives on", async () => {
    const vitest = path.join(
      path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
      "vitest.mjs",
    );
    const nestedEnv = { ...process.env };
    delete nestedEnv.BAOBOO_TEST_RUN_ROOT;
    const p = spawn(
      "/bin/sh",
      [
        "-c",
        'sleep 120 </dev/null >/dev/null 2>&1 & echo "sentinel=$!"; exec "$1" "$2" run --config test/fixtures/kill-group/vitest.config.ts',
        "sh",
        process.execPath,
        vitest,
      ],
      { cwd: daemon, detached: true, stdio: ["ignore", "pipe", "pipe"], env: nestedEnv },
    );
    let out = "";
    p.stdout!.on("data", (b: Buffer) => (out += b.toString()));
    p.stderr!.on("data", (b: Buffer) => (out += b.toString()));
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((r) =>
      p.once("close", (c, s) => r([c, s])),
    );
    const sentinel = Number(/^sentinel=(\d+)$/m.exec(out)?.[1]);
    if (!Number.isSafeInteger(sentinel) || sentinel <= 1)
      throw new Error(`no sentinel pid: ${out}`);
    let sentinelAlive = true;
    try {
      process.kill(sentinel, 0);
    } catch {
      sentinelAlive = false;
    }
    try {
      process.kill(sentinel, "SIGKILL");
    } catch {
    }
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(sentinel, 0);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(
      fs.existsSync(process.env.TMPDIR!),
      "this file's temp folder survives the nested run",
    ).toBe(true);
    expect(signal, out).toBeNull();
    expect(sentinelAlive, out).toBe(true);
    expect(code, out).not.toBe(0);
    expect(out).toMatch(/signal guard: a test tried to signal its own process group/);
    // eslint-disable-next-line no-control-regex
    expect(out.replace(/\x1b\[[0-9;]*m/g, "")).toMatch(/Tests\s+10 passed \(10\)/);
  }, 150_000);
});
