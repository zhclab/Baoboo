// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { diff, realHome, snapshot } from "../scripts/lib/home-snapshot.mjs";

const NESTED_BOUND_MS = 60_000;
const daemon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("a test run with the decoy HOME leaves the real home alone", () => {
  it(
    "nested run of the canary: it passes, and the real files are unchanged",
    () => {
      const real = realHome();
      const before = snapshot(real);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: real,
        USERPROFILE: real,
      };
      for (const k of [
        "BAOBOO_TEST_RUN_ROOT",
        "BAOBOO_TEST_STATE_DIR",
        "BAOBOO_TEST_ROOTS",
        "TMPDIR",
        "VITEST",
        "VITEST_WORKER_ID",
        "VITEST_POOL_ID",
      ])
        delete env[k];
      const r = spawnSync(
        process.execPath,
        [
          path.join(daemon, "..", "..", "node_modules", "vitest", "vitest.mjs"),
          "run",
          "test/home-canary.test.ts",
        ],
        { cwd: daemon, env, encoding: "utf8", timeout: NESTED_BOUND_MS, killSignal: "SIGKILL" },
      );
      const after = snapshot(real);
      const out = `${r.stdout}\n${r.stderr}`;
      expect(
        r.signal,
        `the nested run did not end within ${NESTED_BOUND_MS} ms\n${out}`,
      ).toBeNull();
      expect(out, out).toMatch(/6 passed/);
      expect(r.status, out).toBe(0);
      expect(diff(before, after).changed).toEqual([]);
    },
    2 * NESTED_BOUND_MS,
  );
});
