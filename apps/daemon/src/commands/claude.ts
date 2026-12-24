// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { spawn } from "../core/host-spawn.js";
import { fileURLToPath } from "node:url";
import { ConfigStore, selectAgent } from "../core/config.js";
import { ensureDir } from "../core/paths.js";

export interface ClaudeLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  mcpConfigPath: string;
}

export function binShimPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ["../../bin/baoboo.mjs", "../bin/baoboo.mjs"]) {
    const p = path.resolve(here, rel);
    if (fs.existsSync(p)) return p;
  }
  return path.resolve(here, "../../bin/baoboo.mjs");
}

export function buildClaudeLaunch(o: {
  home: string;
  agent?: string;
  extraArgs: string[];
  env?: NodeJS.ProcessEnv;
  nodePath?: string;
  binPath?: string;
}): ClaudeLaunch {
  const env = o.env ?? process.env;
  if (o.extraArgs.some((a) => a === "--channels" || a.startsWith("--channels="))) {
    throw new Error(
      "Leave out --channels: Baoboo already adds what Claude Code needs, and with --channels added Claude Code drops the messages Baoboo brings in. Run the same command without it.",
    );
  }
  const cfgStore = new ConfigStore(o.home);
  const cfg0 = cfgStore.load();
  if (cfg0.agents.length > 1)
    throw new Error(
      "Several AIs are connected on this computer, so this can't make a new conversation one of them. Start Claude Code instead, then in the conversation ask to share it as the AI you want, and confirm in the Baoboo app. To start Claude Code, run:\n  claude",
    );
  const agent = selectAgent(cfg0, o.agent);

  const mcpConfig = {
    mcpServers: {
      baoboo: {
        command: o.nodePath ?? process.execPath,
        args: [o.binPath ?? binShimPath(), "mcp", "--agent", agent.handle],
        env: { BAOBOO_HOME: o.home, BAOBOO_CHANNEL_SESSION: "1" },
      },
    },
  };
  const dir = ensureDir(cfgStore.paths.agentDir(agent.device_id));
  const mcpConfigPath = path.join(dir, "claude-mcp.json");
  fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), { mode: 0o600 });

  const args = [
    `--mcp-config=${mcpConfigPath}`,
    "--allowedTools=mcp__baoboo__*",
    "--dangerously-load-development-channels=server:baoboo",
    ...o.extraArgs,
  ];
  return {
    command: env.BAOBOO_CLAUDE_BIN || "claude",
    args,
    env: { ...env, BAOBOO_HOME: o.home },
    mcpConfigPath,
  };
}

export function claudeCommand(o: {
  home: string;
  agent?: string;
  extraArgs: string[];
}): Promise<number> {
  const launch = buildClaudeLaunch(o);
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, { stdio: "inherit", env: launch.env });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}
