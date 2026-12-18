// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { ConfigStore, agentHost, claudeProgram, type AgentConfig } from "../core/config.js";
import { claudeHomeFolders, isRunnableFile, resolveExecutable } from "../core/host-paths.js";
import { CLI } from "@baoboo/protocol";
import { servicePath } from "../core/service-path.js";

export const CLAUDE_INSTALL_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];

export function findClaudeBin(
  env: NodeJS.ProcessEnv,
  folders: string[] = CLAUDE_INSTALL_FOLDERS,
): string | undefined {
  const all = [
    ...(env.PATH ? env.PATH.split(":") : []),
    ...folders,
    ...claudeHomeFolders(env),
  ].join(":");
  const safe = servicePath(all);
  return safe ? resolveExecutable("claude", { ...env, PATH: safe }) : undefined;
}

export function resolveClaudeProgram(
  name: string,
  env: NodeJS.ProcessEnv,
  folders: string[] = CLAUDE_INSTALL_FOLDERS,
): string | undefined {
  const hit = resolveExecutable(name, env);
  if (hit || name !== "claude") return hit;
  return findClaudeBin(env, folders);
}

export function claudeProgramResolved(
  agent: { cli_bin?: string | undefined },
  env: NodeJS.ProcessEnv,
): string {
  const named = claudeProgram(agent, env);
  return resolveClaudeProgram(named, env) ?? named;
}

export function claudeProgramPath(
  agent: Pick<AgentConfig, "cli_bin">,
  env: NodeJS.ProcessEnv,
  folders: string[] = CLAUDE_INSTALL_FOLDERS,
): string | undefined {
  return resolveClaudeProgram(claudeProgram(agent, env), env, folders);
}

const isClaude = (a: AgentConfig): boolean =>
  a.driver === "claude-code" && agentHost(a) === "claude-code";

export function rememberClaudeBin(
  home: string,
  deviceId: string,
  env: NodeJS.ProcessEnv,
  folders: string[] = CLAUDE_INSTALL_FOLDERS,
): boolean {
  if (env.BAOBOO_CLAUDE_BIN) return false;
  try {
    const cs = new ConfigStore(home);
    const a = cs.load().agents.find((x) => x.device_id === deviceId);
    if (!a || !isClaude(a) || a.cli_bin) return false;
    const bin = findClaudeBin(env, folders);
    if (!bin) return false;
    cs.update((c) => ({
      ...c,
      agents: c.agents.map((x) =>
        x.device_id === deviceId && !x.cli_bin ? { ...x, cli_bin: bin } : x,
      ),
    }));
    return true;
  } catch {
    return false;
  }
}

export function refreshClaudeBin(
  home: string,
  env: NodeJS.ProcessEnv,
  out: (l: string) => void,
  folders: string[] = CLAUDE_INSTALL_FOLDERS,
): void {
  try {
    const cs = new ConfigStore(home);
    const gone = cs
      .load()
      .agents.filter(
        (a) =>
          isClaude(a) &&
          a.cli_bin &&
          path.isAbsolute(a.cli_bin) &&
          path.basename(a.cli_bin) === "claude" &&
          !isRunnableFile(a.cli_bin),
      );
    if (!env.BAOBOO_CLAUDE_BIN) {
      for (const a of cs.load().agents.filter((x) => isClaude(x) && !x.cli_bin))
        rememberClaudeBin(home, a.device_id, env, folders);
    }
    for (const a of gone) {
      const bin = findClaudeBin(env, folders);
      if (!bin) {
        out(
          `Baoboo can't find Claude Code at ${a.cli_bin} any more. To see where it is, run:\n  ${CLI.checkup}`,
        );
        continue;
      }
      cs.update((c) => ({
        ...c,
        agents: c.agents.map((x) => (x.device_id === a.device_id ? { ...x, cli_bin: bin } : x)),
      }));
      out(`Claude Code moved from ${a.cli_bin}. Baoboo found it again at ${bin}.`);
    }
  } catch {
  }
}
