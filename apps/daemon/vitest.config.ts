// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { configDefaults, defineConfig } from "vitest/config";
import { testRunEnv } from "./test/host-test-env.js";
import { OWNER_RUN_FILES, REAL_HOST_FILES } from "./test/real-host-files.js";

export default defineConfig({
  test: {
    testTimeout: 30_000,
    exclude: [...configDefaults.exclude, ...REAL_HOST_FILES, ...OWNER_RUN_FILES],
    hookTimeout: 30_000,
    env: testRunEnv(),
    globalSetup: [
      "./test/tree-guard/vitest-global.mjs",
      "./test/global-state-dir.ts",
      "./test/global-release-0210.ts",
      "./test/global-real-config-watch.ts",
    ],
    setupFiles: [
      "./test/setup-leak-guard.ts",
      "./test/setup-host-guard.ts",
      "./test/setup-anchor-root.ts",
      "./test/setup-signal-guard.ts",
    ],
  },
});
