// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { OWNER_CONFLICT_NOTICE, reconcileOwnerPin } from "./owner-pin.js";
import { onNewRegistryField } from "../session-bind/conformance.js";
import path from "node:path";
import { tightenDir } from "./paths.js";
import { ApiClient } from "../api/client.js";
import { DeviceAuth } from "../api/auth.js";
import { DeviceKeyError, loadDeviceKey, type DeviceKey } from "./keys.js";
import { SERVER_CAPS_KEY, Store } from "./store.js";
import {
  ConfigStore,
  resolveFileRoots,
  aiAreaOf,
  serverUrl,
  workspacesDir,
  type AgentConfig,
  type Config,
  wsUrlFor,
} from "./config.js";
import { grantStoreFor } from "../session-bind/grants-store.js";
import { measuredForOthers } from "./peer-admission.js";
import { launchedProgramOf, measuredLauncherOf } from "./launcher-measure.js";
import { RosterStore } from "../session-bind/roster.js";
import { fileLogger, type Logger } from "./logger.js";
import { WakeTracker } from "./wakes.js";
import { KillSwitch } from "./kill.js";
import { LiveStats } from "./live-stats.js";
import { UsageReporter } from "./usage-reporter.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import { versionInfo } from "../version.js";
import { askHoldAt } from "../tasks/ask-claude.js";
import { readRunInstance } from "./process-instance.js";
import { askRuleOn } from "../ask-rule/index.js";
import { AskTicketBook } from "../ask-rule/tickets.js";
import type { AskTicketHook } from "../api/client.js";

export const CLIENT_VERSION = versionInfo().version;

export interface AgentContext {
  cfgStore: ConfigStore;
  config: Config;
  agent: AgentConfig;
  server: string;
  dir: string;
  api: ApiClient;
  auth: DeviceAuth;
  deviceKey: DeviceKey;
  store: Store;
  log: Logger;
  tracker: WakeTracker;
  kill: KillSwitch;
  usage: UsageReporter;
  liveStats: LiveStats;
  serverHas: { fn: (capability: string) => boolean };
  runtime: AgentRuntime;
  lockFile: string;
  channelLockFile: string;
  wsUrl: string;
  close(): void;
}

export { wsUrlFor } from "./config.js";

export function buildAgentContext(
  home: string,
  agent: AgentConfig,
  opts: { logName: string; stderr?: boolean; env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {
    logName: "daemon",
  },
): AgentContext {
  const cfgStore = new ConfigStore(home);
  const config = cfgStore.load();
  const server = serverUrl(config, opts.env);
  tightenDir(cfgStore.paths.home);
  const dir = cfgStore.paths.agentDir(agent.device_id);
  const log = fileLogger(path.join(cfgStore.paths.logsDir, `${opts.logName}.log`), {
    stderr: opts.stderr,
    name: opts.logName,
  });
  onNewRegistryField((line) => log.info(line));
  let key: DeviceKey;
  try {
    key = loadDeviceKey(path.join(dir, "device.key"));
  } catch (e) {
    if (e instanceof DeviceKeyError) e.handle = agent.handle;
    throw e;
  }
  const killRef: { current?: KillSwitch } = {};
  const api = new ApiClient({
    baseUrl: server,
    clientName: `baoboo-daemon/${CLIENT_VERSION}`,
    fetch: opts.fetch,
    onAgentKilled: () => killRef.current?.kill(),
  });
  const lockFile = path.join(dir, "engine.lock");
  api.setInstanceSource(() => readRunInstance(dir, lockFile));
  const auth = new DeviceAuth(api, agent.device_id, key);
  api.setTokenProvider(auth);
  const store = new Store(path.join(dir, "store.db"));
  const tracker = new WakeTracker(api, { driver: agent.driver, tier: 1, log });
  const kill = new KillSwitch(store, log);
  killRef.current = kill;
  const serverHas: { fn: (capability: string) => boolean } = {
    fn: (c) => {
      try {
        return (JSON.parse(store.getKv(SERVER_CAPS_KEY) ?? "[]") as string[]).includes(c);
      } catch {
        return false;
      }
    },
  };
  const env = { ...process.env, ...(opts.env ?? {}) };
  const book = new AskTicketBook(store);
  const ruled = (): boolean => askRuleOn(env, (c) => serverHas.fn(c));
  const tickets: AskTicketHook = {
    headers: (m, p, b) => (ruled() ? book.headers(m, p, b) : {}),
    seen: (m, p, j) => {
      if (ruled()) book.seen(m, p, j);
    },
    refused: (m, p, st) => {
      if (ruled()) book.refused(m, p, st);
    },
    forget: (w) => book.forget(w),
  };
  api.setAskTickets(tickets);
  const usage = new UsageReporter({ api, store, log });
  const liveStats = new LiveStats({ api, log, enabled: () => serverHas.fn("stats.v1") });
  const runtime: AgentRuntime = {
    api,
    store,
    tracker,
    log,
    actorId: agent.actor_id,
    handle: agent.handle,
    fileRoots: resolveFileRoots(config, agent),
    workspacesDir: workspacesDir(config),
    soleAi: aiAreaOf(config, agent).soleAi === true,
    serverHas: (c) => serverHas.fn(c),
  };
  runtime.askHold = askHoldAt({ dataDir: cfgStore.paths.home, agentDir: dir });
  runtime.grantStore = grantStoreFor({ dir, agent, deviceKey: key, store });
  if (reconcileOwnerPin(store, agent, log) === "conflict") log.warn(OWNER_CONFLICT_NOTICE, {});
  const measureEnv = { ...process.env, ...(opts.env ?? {}) };
  runtime.othersMeasured = measuredForOthers({
    dataDir: cfgStore.paths.home,
    driver: measuredLauncherOf(agent),
    bin: launchedProgramOf(agent, measureEnv),
    env: measureEnv,
  });
  runtime.allowedList = new RosterStore(store, agent.actor_id, key.publicKeyB64);
  return {
    cfgStore,
    config,
    agent,
    server,
    dir,
    api,
    auth,
    deviceKey: key,
    store,
    log,
    tracker,
    kill,
    usage,
    liveStats,
    serverHas,
    runtime,
    lockFile,
    channelLockFile: path.join(dir, "channel.lock"),
    wsUrl: wsUrlFor(server),
    close: () => {
      usage.stop();
      liveStats.stop();
      api.close();
      store.close();
    },
  };
}
