// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { othersRunMarked, othersRunServer } from "../mcp/others-run.js";
import { onNewRegistryField } from "../session-bind/conformance.js";
import { mapperRulesInForce } from "../status/mappers/host-versions.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import type { Engine } from "../core/engine.js";
import { CHANNEL_SESSION_ENV } from "../mcp/channel.js";
import { SERVER_CAPS_KEY } from "../core/store.js";
import { LockUnsupportedError, acquireLock } from "../core/lock.js";
import { fileLogger } from "../core/logger.js";
import { ConfigStore, desiredOf, type AgentConfig } from "../core/config.js";
import fs from "node:fs";
import { createBaobooMcp, type BaobooMcp, type CallIdentity } from "../mcp/server.js";
import {
  aiLabel,
  inSessionHost,
  matchesAgent,
  hostFormatMessage,
  NESTED_SESSION_MESSAGE,
  UNSUPPORTED_APP_MESSAGE,
  type IdentityResolver,
  type Resolution,
  type SessionProbeDeps,
} from "../core/identity.js";
import type { ProcInfo } from "../core/proc.js";
import {
  ContextPool,
  IdentityRelay,
  readAiSource,
  sessionEnvSync,
  sessionlessAppParent,
  identityChanged,
  toolProcessResolver,
} from "../core/identity-io.js";
import { claimsFor } from "../core/session-claims.js";
import { claudeConfigDir } from "../core/host-config.js";
import { userHome } from "../core/host-paths.js";
import { recordSeen, seenFromToolEnv } from "../adapters/host-locations.js";
import { noAiTools } from "../session-bind/bind-tools.js";
import path from "node:path";
import { teamLink } from "../team/link.js";
import { TEAM_FOR_RELEASE } from "../team/release-switch.js";
import { localError } from "../api/errors.js";

export function processAi(
  agents: AgentConfig[],
  o: {
    ai?: string;
    legacyAgent?: string;
    env: NodeJS.ProcessEnv;
    orderTwoAllowed: () => boolean;
  },
): AgentConfig | undefined {
  if (o.ai) {
    if (!inSessionHost(o.env) && o.orderTwoAllowed())
      return agents.find((a) => matchesAgent(a, o.ai!));
    return undefined;
  }
  if (agents.length !== 1) return undefined;
  if (o.legacyAgent && !matchesAgent(agents[0]!, o.legacyAgent)) return undefined;
  return agents[0];
}

export function listingKey(r: Resolution, caps: (a: AgentConfig) => string | undefined): string {
  if (r.kind === "temporary") return "temporary";
  if (r.kind === "ai") return `ai:${r.agent.device_id}:${caps(r.agent) ?? ""}`;
  return `none:${r.reason}`;
}

export interface SessionServerOptions {
  home: string;
  ai?: string;
  agent?: string;
  env?: NodeJS.ProcessEnv;
  userHome?: string;
  ppid?: number;
  claudeDir?: string;
  proc?: (pid: number) => ProcInfo;
  orderTwoAllowed?: () => boolean;
  probe?: Partial<SessionProbeDeps>;
  watchMs?: number;
  relayPollMs?: number;
  connect?: boolean;
}

export interface SessionServer {
  mcp: BaobooMcp;
  resolver: IdentityResolver;
  relay: IdentityRelay;
  pool: ContextPool;
  engine?: Engine;
  close(): Promise<void>;
}

export function createSessionServer(o: SessionServerOptions): SessionServer {
  const env = o.env ?? process.env;
  const started = { ...env };
  const legacyAgent = o.agent ?? env.BAOBOO_AGENT;
  const log = fileLogger(path.join(new ConfigStore(o.home).paths.logsDir, "mcp.log"), {
    stderr: false,
    name: "mcp",
  });
  onNewRegistryField((line) => log.info(line));
  const pool = new ContextPool(o.home, env);
  let allowed: boolean | undefined;
  const two = (): boolean => (allowed ??= (o.orderTwoAllowed ?? (() => sessionlessAppParent()))());
  const claims = claimsFor(o.home, { claudeDir: o.claudeDir ?? claudeConfigDir(env) });
  const resolver = toolProcessResolver({
    pool,
    env,
    ai: o.ai,
    legacyAgent,
    ppid: o.ppid,
    log,
    claudeDir: o.claudeDir,
    proc: o.proc,
    orderTwoAllowed: two,
    probe: o.probe,
    claims,
  });
  const sync = sessionEnvSync(env);
  const terminal =
    !!started.CLAUDE_CODE_SESSION_ID && started.CLAUDE_CODE_ENTRYPOINT !== "claude-desktop";
  const sources = () => pool.agents().map((a) => readAiSource(pool.get(a)));

  const mine = processAi(pool.agents(), {
    ai: o.ai,
    legacyAgent,
    env: started,
    orderTwoAllowed: two,
  });
  const ctx = mine ? pool.get(mine) : undefined;
  const stoppedHere = (): boolean => {
    if (!mine) return false;
    try {
      const row = new ConfigStore(o.home).load().agents.find((a) => a.device_id === mine.device_id);
      return !row || desiredOf(row) === "stopped";
    } catch {
      return true;
    }
  };
  const take = o.connect !== false && !(mine && desiredOf(mine) === "stopped");
  if (mine && desiredOf(mine) === "stopped")
    log.info("this AI is stopped on this computer; this conversation does not take it online", {});
  const once = (f: (() => void) | undefined): (() => void) | undefined => {
    if (!f) return undefined;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      f();
    };
  };
  const lockOrNot = (file: string, onLost: () => void): (() => void) | undefined => {
    try {
      return acquireLock(file, "mcp", { onLost });
    } catch (e) {
      if (!(e instanceof LockUnsupportedError)) throw e;
      log.warn(e.message, {});
      return undefined;
    }
  };
  let channelHeld = false;
  const releaseChannel = once(
    ctx && take && started[CHANNEL_SESSION_ENV] === "1"
      ? lockOrNot(ctx.channelLockFile, () => {
          channelHeld = false;
          log.warn("an older Baoboo release took this AI's channel; this one stepped back", {});
        })
      : undefined,
  );
  channelHeld = !!releaseChannel;
  log.info("mcp starting", {
    process_ai: mine?.handle ?? null,
    channel: !!releaseChannel,
    owns_connection: false,
  });

  const keys = new WeakMap<CallIdentity, string>();
  const keyOf = (id: CallIdentity): string | undefined => keys.get(id);
  const identity = async (): Promise<CallIdentity> => {
    const r = await resolver.resolve();
    sync(r);
    const id = toCall(r);
    keys.set(
      id,
      listingKey(r, (a) => pool.get(a).store.getKv(SERVER_CAPS_KEY) ?? undefined),
    );
    return id;
  };
  const toCall = (r: Resolution): CallIdentity => {
    if (r.kind === "temporary")
      return { kind: "temporary", code: "registry_unavailable", message: r.message };
    const notice = r.notice
      ? {
          notice: r.notice.text,
          noticeShown: () => resolver.noticeShown(r.notice!.agent),
        }
      : {};
    if (r.kind === "ai")
      return {
        kind: "ai",
        runtime: pool.get(r.agent).runtime,
        call: {
          session: r.session,
          sources,
          claims,
          ...(r.sessionDoubt ? { doubt: r.sessionDoubt } : {}),
          ...(r.sessionDoubtVersion ? { doubtVersion: r.sessionDoubtVersion } : {}),
          env: started,
          claude: !!started.CLAUDE_CODE_SESSION_ID,
          desktop: started.CLAUDE_CODE_ENTRYPOINT === "claude-desktop",
          recheck: async () => {
            const again = await resolver.resolve();
            if (again.kind === "temporary")
              throw localError("registry_unavailable", again.message, true);
            if (again.kind !== "ai" || again.agent.device_id !== r.agent.device_id)
              throw identityChanged(aiLabel(r.agent));
            if (
              terminal &&
              !again.session &&
              again.kind === "ai" &&
              again.sessionDoubt === "unsupported_app"
            )
              throw localError("unsupported", `Not sent. ${UNSUPPORTED_APP_MESSAGE}`);
            if (terminal && !again.session && again.sessionDoubt === "nested_session")
              throw localError("unsupported", `Not sent. ${NESTED_SESSION_MESSAGE}`);
            if (terminal && !again.session && again.sessionDoubt === "nonconforming")
              throw localError(
                "unsupported",
                `Not sent. ${hostFormatMessage(again.sessionDoubtVersion, mapperRulesInForce())}`,
              );
            if (
              terminal &&
              !again.session &&
              !(again.kind === "ai" && again.sessionDoubt === "unmeasured_version")
            )
              throw localError(
                "registry_unavailable",
                "Not sent: Baoboo could not identify this local conversation, so it did not send the reply. Try again shortly. If it persists, tell the owner to reopen the conversation from a terminal.",
                true,
              );
          },
        },
        ...notice,
      };
    return {
      kind: "none",
      reason: r.reason,
      message: r.message,
      tools: noAiTools({
        reason: r.reason,
        message: r.message,
        agents: r.agents,
        session: r.session,
        sources,
        runtimeOf: (a) => pool.get(a).runtime,
        env: started,
        claims,
        ...(r.sessionDoubt ? { doubt: r.sessionDoubt } : {}),
        ...(r.sessionDoubtVersion ? { doubtVersion: r.sessionDoubtVersion } : {}),
      }),
      ...(started.CODEX_THREAD_ID && r.agents[0]
        ? { listFullWith: pool.get(r.agents[0]).runtime }
        : {}),
      ...notice,
    };
  };

  const mcp = createBaobooMcp({
    runtime: ctx?.runtime,
    identity,
    onListed: (id) => {
      listed = keyOf(id);
      told = undefined;
    },
    version: CLIENT_VERSION,
    enableChannel: !!releaseChannel,
    pushAllowed: async () => {
      const r = await resolver.resolve();
      return channelHeld && r.kind === "ai" && r.agent.device_id === mine?.device_id;
    },
  });
  mcp.server.oninitialized = () => noteHostStart(o.home, env, o.userHome);
  if (TEAM_FOR_RELEASE && terminal) teamLink(o.home);

  const caps = (a: AgentConfig) => pool.get(a).store.getKv(SERVER_CAPS_KEY) ?? undefined;
  let listed: string | undefined;
  let told: string | undefined;
  let cfgStamp: number | undefined;
  const stepBackIfStopped = (): void => {
    if (!releaseChannel) return;
    let stamp = -1;
    try {
      stamp = fs.statSync(new ConfigStore(o.home).paths.config).mtimeMs;
    } catch {
    }
    if (stamp === cfgStamp) return;
    cfgStamp = stamp;
    if (!stoppedHere()) return;
    log.info("this AI was stopped on this computer; this conversation let its channel go", {});
    channelHeld = false;
    releaseChannel?.();
  };
  const watch = setInterval(() => {
    stepBackIfStopped();
    void resolver
      .resolve()
      .then((r) => {
        const key = listingKey(r, caps);
        if (key === "temporary" || listed === undefined || key === listed || key === told) return;
        told = key;
        mcp.notifyToolsChanged();
      })
      .catch(() => undefined);
  }, o.watchMs ?? 1000);
  watch.unref();

  const relay = new IdentityRelay(resolver, pool, started, { log, pollMs: o.relayPollMs });
  let closing = false;
  return {
    mcp,
    resolver,
    relay,
    pool,
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(watch);
      relay.stop();
      await mcp.close().catch(() => undefined);
      releaseChannel?.();
      pool.closeAll();
    },
  };
}

export async function mcpCommand(
  o: SessionServerOptions,
  transport: Transport = new StdioServerTransport(),
): Promise<void> {
  if (othersRunMarked(o.env ?? process.env)) {
    const none = othersRunServer(CLIENT_VERSION);
    if (transport instanceof StdioServerTransport) none.onclose = () => process.exit(0);
    await none.connect(transport);
    return;
  }
  const s = createSessionServer(o);
  const shutdown = (): Promise<void> => s.close();
  s.mcp.server.onclose = () => void shutdown().finally(() => process.exit(0));
  process.on("SIGINT", () => void shutdown().finally(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
  s.relay.start();
  await s.mcp.connect(transport);
}

export function noteHostStart(
  baobooHome: string,
  env: NodeJS.ProcessEnv,
  home: string = userHome(),
): void {
  try {
    const seen = seenFromToolEnv(env, home);
    if (seen) recordSeen(baobooHome, seen);
  } catch {
  }
}
