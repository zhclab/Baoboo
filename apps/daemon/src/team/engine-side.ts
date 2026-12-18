// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostContext } from "../core/host-paths.js";
import type { AgentContext } from "../core/agent-context.js";
import { readAiSource } from "../core/identity-io.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import { McpHost } from "../headless/mcp-host.js";
import { BindStore } from "../session-bind/bind-store.js";
import { defaultClaudeDir } from "../session-bind/claude-host.js";
import { grantStoreFor } from "../session-bind/grants-store.js";
import { ClaudeHostFacts } from "../tasks/host-facts.js";
import { sharedClaudeDir } from "../status/claude-login-line.js";
import path from "node:path";
import { claudeTeamLauncher } from "./claude-run.js";
import { isTeamMessage } from "./ipc.js";
import { TeamRunner, type TeamLauncher } from "./runner.js";
import { claudeProgram } from "../core/config.js";

export interface EngineTeam {
  onMessage(m: unknown): void;
  disconnected(): void;
  busy(): number;
  stop(): void;
}

export function teamSource(
  ctx: AgentContext,
): { sessionId: string; projectDir: string } | undefined {
  try {
    const v = grantStoreFor(ctx).read();
    const s = v.state === "ok" && v.effective?.stopped === false ? v.document?.source : undefined;
    if (!s || s.host !== "claude-code" || !s.project_dir) return undefined;
    if (readAiSource(ctx).pause) return undefined;
    return { sessionId: s.native_session_id, projectDir: s.project_dir };
  } catch {
    return undefined;
  }
}

export function createEngineTeam(
  ctx: AgentContext,
  o: {
    send: (m: Record<string, unknown>) => void;
    env?: NodeJS.ProcessEnv;
    launcher?: TeamLauncher;
  },
): EngineTeam {
  const env = o.env ?? process.env;
  const claudeBin = claudeProgram(ctx.agent, process.env);
  const host = new McpHost({ version: CLIENT_VERSION, log: ctx.log });
  const claudeDir = (): string =>
    (new BindStore(ctx.store).getBinding()?.nativeSessionId === teamSource(ctx)?.sessionId
      ? sharedClaudeDir(ctx.store)
      : undefined) ?? defaultClaudeDir(env);
  const launcher =
    o.launcher ??
    claudeTeamLauncher({
      claudeBin,
      source: () => teamSource(ctx),
      recordedMode: () => new BindStore(ctx.store).getBinding()?.permissionSnapshot,
      facts: new ClaudeHostFacts({
        claudeDir,
        claudeBin,
        dataDir: ctx.dir,
        env,
      }),
      tasksDir: path.join(ctx.dir, "team-tasks"),
      home: hostContext().home,
      claudeDir,
      dataDir: ctx.cfgStore.paths.home,
      agentDir: ctx.dir,
      env,
      model: ctx.agent.model,
    });
  const runner = new TeamRunner({
    send: o.send,
    launcher,
    tools: host,
    log: (m, d) => ctx.log.info(m, d),
  });
  const onKill = (): void => runner.killed();
  ctx.kill.on("killed", onKill);
  return {
    onMessage: (m) => {
      if (isTeamMessage(m)) runner.onMessage(m);
    },
    disconnected: () => runner.stopAll("the background program stopped"),
    busy: () => runner.busy(),
    stop: () => {
      ctx.kill.off("killed", onKill);
      runner.stopAll("this AI is stopping");
      void host.stop();
    },
  };
}
