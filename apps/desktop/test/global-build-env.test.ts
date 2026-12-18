// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decoyBuildEnv } from "./global-build-env.js";

describe("the builds of the desktop test setup", () => {
  it("get a home, a temp folder and caches inside the run's throwaway folder", () => {
    const run = fs.mkdtempSync(path.join(process.env.TMPDIR!, "run-"));
    const env = decoyBuildEnv({ BAOBOO_TEST_RUN_ROOT: run, HOME: "/real/home", PATH: "/bin" });
    for (const k of [
      "HOME",
      "USERPROFILE",
      "TMPDIR",
      "TMP",
      "TEMP",
      "XDG_CACHE_HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "npm_config_cache",
    ]) {
      expect(env[k]?.startsWith(run + path.sep), k).toBe(true);
      expect(fs.statSync(env[k]!).isDirectory(), k).toBe(true);
    }
    expect(env.PATH).toBe("/bin");
  });

  it("without a run folder it refuses instead of falling back to the real home", () => {
    expect(() => decoyBuildEnv({ HOME: "/real/home" })).toThrow(/BAOBOO_TEST_RUN_ROOT/);
  });
});
