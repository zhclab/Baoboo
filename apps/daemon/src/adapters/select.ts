// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CONNECT_SAME_AI } from "../core/reconnect.js";
import type { AgentConfig, Config } from "../core/config.js";
import { formatBaobooId } from "@baoboo/protocol";
import type { WakeExecutor } from "../core/wakes.js";
import { AcpExecutor } from "./acp/executor.js";
import { GenericCliExecutor } from "./generic-executor.js";
import { getAdapter, isReservedName, loadUserAdapters } from "./registry.js";
import type { RunnerOptions } from "./wake-runner.js";

export function isAdapterAgent(agent: Pick<AgentConfig, "cli" | "host">): boolean {
  if (agent.host)
    return agent.host !== "claude-code" && agent.host !== "codex" && !agent.host.startsWith("app:");
  return !!agent.cli && !isReservedName(agent.cli);
}

export const adapterNameOf = (agent: Pick<AgentConfig, "cli" | "host">): string | undefined =>
  agent.host && isAdapterAgent(agent) ? agent.host : agent.cli;

export class UnusableAdapterError extends Error {}

export function adapterProblem(
  cfg: Pick<Config, "adapters">,
  agent: Pick<AgentConfig, "cli" | "host" | "handle">,
): string | undefined {
  if (!isAdapterAgent(agent)) return undefined;
  const name = adapterNameOf(agent);
  const id = formatBaobooId(agent.handle);
  const again = `run \`baoboo ai remove ${id}\`, then ${CONNECT_SAME_AI} It then runs in Claude Code`;
  if (!name)
    return `${id} has no app set to run in. To replace its setup here, ${again}. Removing this AI deletes its local data.`;
  if (getAdapter(name, cfg)) return undefined;
  const broken = loadUserAdapters(cfg).problems.find((p) => p.startsWith(`adapter "${name}":`));
  if (broken)
    return `${id} is set to run in "${name}", whose settings in Baoboo's config.yaml can't be used (${broken.slice(`adapter "${name}": `.length)}). Fix this AI's adapter settings in Baoboo's config.yaml.`;
  return `${id} is set to run in "${name}", which Baoboo does not know on this computer. See \`baoboo adapters list\` for the names it knows, then correct the app name in Baoboo's config.yaml.`;
}

export function adapterSettings(
  cfg: Pick<Config, "adapters">,
  agent: Pick<AgentConfig, "cli" | "host">,
): unknown {
  if (!isAdapterAgent(agent)) return undefined;
  const name = adapterNameOf(agent);
  return name ? getAdapter(name, cfg)?.spec : undefined;
}

export function createAdapterExecutor(
  cfg: Pick<Config, "adapters">,
  o: Omit<RunnerOptions, "spec">,
): GenericCliExecutor | AcpExecutor {
  const problem = adapterProblem(cfg, o.agent);
  if (problem) throw new UnusableAdapterError(problem);
  const name = adapterNameOf(o.agent)!;
  const found = getAdapter(name, cfg)!;
  const opts: RunnerOptions = { ...o, spec: found.spec };
  return found.spec.transport === "acp" ? new AcpExecutor(opts) : new GenericCliExecutor(opts);
}

export type { WakeExecutor };
