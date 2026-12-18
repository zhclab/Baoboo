// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("build-sidecar.mjs BAOBOO_SIDECAR_TEST_ANY_SERVER", () => {
  it("is refused without BAOBOO_SIDECAR_OUT, before anything is built", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, BAOBOO_SIDECAR_TEST_ANY_SERVER: "1" };
    delete env.BAOBOO_SIDECAR_OUT;
    const r = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "..", "scripts", "build-sidecar.mjs")],
      {
        cwd: path.join(import.meta.dirname, ".."),
        env,
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(
      "BAOBOO_SIDECAR_TEST_ANY_SERVER is only for a test build into BAOBOO_SIDECAR_OUT",
    );
  });
});
