// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { defineConfig } from "vitest/config";
import { testRunEnv } from "../daemon/test/host-test-env.js";

export default defineConfig({
  test: {
    env: testRunEnv(),
    globalSetup: [
      "../daemon/test/tree-guard/vitest-global.mjs",
      "../daemon/test/global-state-dir.ts",
      "../daemon/test/global-real-config-watch.ts",
    ],
    setupFiles: ["../daemon/test/setup-host-guard.ts", "../daemon/test/setup-anchor-root.ts"],
  },
});
