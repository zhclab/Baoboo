// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testRunEnv } from "../../../host-test-env.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const test = path.resolve(here, "..", "..", "..");
export default defineConfig({
  test: {
    root: path.resolve(test, ".."),
    include: ["test/fixtures/write-guard/wiring/*.fx.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: testRunEnv(),
    setupFiles: [
      path.join(test, "setup-leak-guard.ts"),
      path.join(test, "setup-host-guard.ts"),
      path.join(test, "setup-anchor-root.ts"),
    ],
  },
});
