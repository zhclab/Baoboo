// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { isAdapterAgent } from "../adapters/select.js";
import { measuredHostOf } from "./peer-admission.js";
import { claudeProgram, cliFor } from "./config.js";

export function measuredLauncherOf(agent: {
  driver: string | undefined;
  host?: string | undefined;
  cli?: string | undefined;
  app?: string | undefined;
}): string | undefined {
  if (isAdapterAgent({ host: agent.host, cli: agent.cli })) return undefined;
  if (agent.app) return undefined;
  if (agent.host && measuredHostOf(agent.host) && agent.host !== agent.driver) return undefined;
  if (
    measuredHostOf(agent.driver) &&
    (launchedCli(agent) === "codex") !== (agent.driver === "codex")
  )
    return undefined;
  return agent.driver;
}

export function launchedProgramOf(
  agent: {
    cli_bin?: string | undefined;
    driver: string | undefined;
    host?: string | undefined;
    cli?: string | undefined;
  },
  env: { BAOBOO_CLAUDE_BIN?: string | undefined; BAOBOO_CODEX_BIN?: string | undefined },
): string {
  return launchedCli(agent) === "codex"
    ? (agent.cli_bin ?? env.BAOBOO_CODEX_BIN ?? "codex")
    : claudeProgram(agent, env);
}

const launchedCli = (agent: {
  driver: string | undefined;
  host?: string | undefined;
  cli?: string | undefined;
}) =>
  cliFor({ cli: agent.cli, driver: agent.driver ?? "", host: agent.host } as Parameters<
    typeof cliFor
  >[0]);

export { programIdentity } from "./program-identity.js";
