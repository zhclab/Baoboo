// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { globalSetup: ["../../apps/daemon/test/tree-guard/vitest-global.mjs"] },
});
