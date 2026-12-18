// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { CODEX_FEATURES } from "../src/tasks/codex-features.js";

export const CODEX_NO_PLUGINS: readonly string[] = CODEX_FEATURES.filter(
  (f) => f.task === "off" && /plugin/.test(f.name),
).flatMap((f) => ["--disable", f.name]);

export function pluginSyncTraces(codexHome: string): string[] {
  const t = path.join(codexHome, ".tmp");
  return fs.existsSync(t) ? fs.readdirSync(t).filter((n) => /plugin/.test(n)) : [];
}
