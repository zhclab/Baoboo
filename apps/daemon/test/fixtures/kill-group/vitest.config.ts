// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../../vitest.config.js";

const daemon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export default mergeConfig(
  base,
  defineConfig({ root: daemon, test: { include: ["test/fixtures/kill-group/*.fx.ts"] } }),
);
