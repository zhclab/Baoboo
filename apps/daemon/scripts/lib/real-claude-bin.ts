// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";

export function realClaudeBin(named?: string, env: NodeJS.ProcessEnv = process.env): string {
  const bin =
    named ||
    env.BAOBOO_REAL_CLAUDE_BIN ||
    spawnSync("/bin/sh", ["-c", "command -v claude"], { encoding: "utf8", env }).stdout.trim();
  if (!bin)
    throw new Error("no Claude Code here: set BAOBOO_REAL_CLAUDE_BIN or put `claude` on PATH");
  return fs.realpathSync(bin);
}
