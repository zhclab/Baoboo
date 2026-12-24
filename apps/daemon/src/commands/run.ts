// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CLOSE_CODES, formatBaobooId } from "@baoboo/protocol";
import { noteTermsNotice } from "../core/terms-notice.js";
import { ConfigStore, desiredOf, selectAgent, serverUrl } from "../core/config.js";
import { AWAY_WORDS } from "./status-background.js";
import { buildAgentContext, CLIENT_VERSION, type AgentContext } from "../core/agent-context.js";
import { Engine } from "../core/engine.js";
import {
  headlessProbe,
  lastRunSignInHint,
  measuredSignIn,
  overlayHostHealth,
  type ReadinessFacts,
} from "../core/readiness.js";
import type { Store } from "../core/store.js";
import { fingerprintForHost } from "../status/host-fingerprint.js";
import { unblockIfSignedIn } from "../status/signin-check.js";
import { sessionClaudeEnv } from "../core/host-config.js";
import { resolveExecutable, userHome } from "../core/host-paths.js";
import { execFile } from "../core/host-spawn.js";
import { realClaudeLogin, sharedClaudeDir } from "../status/claude-login-line.js";
import {
  BUILTIN_HOST_RULES,
  claudeVersionMeasured,
  HostRulesStore,
  type HostRules,
} from "../session-bind/host-rules.js";
import { FORMAT_RULES } from "../session-bind/host-rules.js";
import { LockUnsupportedError, acquireLock, holderLabel, readLock } from "../core/lock.js";
import { writeRunInstance } from "../core/process-instance.js";
import { NoopWakeExecutor, type WakeExecutor } from "../core/wakes.js";
import { HeadlessWakeExecutor } from "../headless/executor.js";
import { createAdapterExecutor, isAdapterAgent } from "../adapters/select.js";
import { NudgeExecutor } from "../adapters/nudge.js";
import { McpHost } from "../headless/mcp-host.js";
import { sweepRunGroups, useRunGroupJournal } from "../headless/run-groups.js";
import { createBindingDispatcher } from "../session-bind/wire.js";
import type { RosterChannel } from "../session-bind/roster-sync.js";
import { realAutoUpdateDeps, startAutoUpdater } from "../core/auto-update.js";
import { startHostRulesUpdater } from "../core/host-rules-update.js";
import { useHostRulesHome } from "../status/mappers/host-versions.js";
import { restartLoginService } from "./service.js";
import type { RestartObservation } from "./install-readiness.js";
import { helperRosterChannel, noticedApprovalChannel } from "../session-bind/roster-approval.js";
import type { BindingDispatcher } from "../session-bind/dispatcher.js";
import type { ApprovalChannel } from "../session-bind/grants-approve.js";
import path from "node:path";
import type { AgentConfig } from "../core/config.js";
import { configureFolderLocks } from "../core/folder-lock.js";
import {
  gateDeliveries,
  trackInFlight,
  drainBoundMs,
  drainBoundNotice,
  waitUntilIdle,
  withinMs,
  HAND_BACK_MS,
} from "./run-drain.js";
import { TEAM_FOR_RELEASE } from "../team/release-switch.js";
import { createEngineTeam, type EngineTeam } from "../team/engine-side.js";
import { REPLACED_OWNER_LINE } from "../core/replaced.js";
import { refreshClaudeBin, resolveClaudeProgram } from "./claude-bin.js";
import { programIdentity } from "../core/program-identity.js";
import { noteUnlistedVersion } from "../core/unlisted-versions.js";

export interface RunHandle {
  stop(): void;
  engines: Engine[];
  busy(): boolean;
  deliveries(): number;
  drainBoundMs: number;
  drain(boundMs?: number): Promise<void>;
  working(): number;
  team?: EngineTeam;
}

export function allEnded(h: Pick<RunHandle, "engines">): Promise<void> {
  const left = new Set(h.engines);
  return new Promise<void>((resolve) => {
    if (left.size === 0) return resolve();
    for (const e of h.engines)
      e.on("fatal", () => {
        left.delete(e);
        if (left.size === 0) resolve();
      });
  });
}

export function runCommand(o: {
  home: string;
  agent?: string;
  role?: string;
  autoUpdate?: boolean;
  out?: (l: string) => void;
  executor?: WakeExecutor;
  rosterChannel?: RosterChannel;
  approvalChannel?: ApprovalChannel;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  onSkipped?: (agent: AgentConfig, why: "held" | "unsupported") => void;
  onLost?: (agent: AgentConfig) => void;
  onWindow?: (kind: "roster" | "approval", open: boolean) => void;
  teamSend?: (m: Record<string, unknown>) => void;
}): RunHandle {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  configureFolderLocks(path.join(o.home, "locks", "folders"));
  useHostRulesHome(o.home);
  const inFlight: { n: number; closed?: boolean } = { n: 0 };
  const rulesStore = new HostRulesStore(o.home);
  refreshClaudeBin(o.home, o.env ?? process.env, out);
  const cfg = new ConfigStore(o.home).load();
  const agents = o.agent ? [selectAgent(cfg, o.agent)] : cfg.agents;
  if (agents.length === 0)
    throw new Error(
      "No AI is connected on this computer yet. To connect one, run:\n  baoboo setup",
    );

  useRunGroupJournal(o.home);
  sweepRunGroups(o.home, {
    maxRunMs: 4 * 3600_000 + 60_000,
    log: { warn: (m) => out(m) },
  });

  const cleanups: Array<() => void> = [];
  const dispatchers = new Map<string, BindingDispatcher>();
  let host: McpHost | undefined;
  const engines: Engine[] = [];
  let team: EngineTeam | undefined;
  for (const agent of agents) {
    if (desiredOf(agent) === "stopped") {
      out(
        agent.desired === "away"
          ? `${formatBaobooId(agent.handle)}: ${AWAY_WORDS}.`
          : `${formatBaobooId(agent.handle)}: stopped by you on this computer, so it stays offline. To see how to bring it back, run:\n  baoboo doctor`,
      );
      continue;
    }
    const ctx: AgentContext = buildAgentContext(o.home, agent, {
      logName: "daemon",
      stderr: false,
      env: o.env,
      fetch: o.fetch,
    });
    let release: (() => void) | undefined;
    const life: { stop?: () => void } = {};
    try {
      release = acquireLock(ctx.lockFile, o.role ?? "run", {
        onLost: () => {
          out(
            `${formatBaobooId(agent.handle)}: stopped here, because an older Baoboo version on this computer took over this AI. Stop that one (press Ctrl-C in its terminal), then run:\n  baoboo run\nIf the older one starts at login, run this instead (it points the login item at this version):\n  baoboo service install`,
          );
          life.stop?.();
          o.onLost?.(agent);
        },
      });
    } catch (e) {
      if (!(e instanceof LockUnsupportedError)) throw e;
      out(`${formatBaobooId(agent.handle)}: not started. ${e.message}`);
      ctx.close();
      o.onSkipped?.(agent, "unsupported");
      continue;
    }
    if (release) {
      const unlock = release;
      const forget = writeRunInstance(ctx.dir);
      release = () => {
        forget();
        unlock();
      };
    }
    if (!release) {
      const holder = readLock(ctx.lockFile);
      out(
        `${formatBaobooId(agent.handle)}: already kept online by ${holderLabel(holder?.role, undefined)}; not starting a second one. To run it here instead, stop that one first: press Ctrl-C in its terminal, or, if it runs in the background, run:\n  baoboo run --stop`,
      );
      ctx.close();
      o.onSkipped?.(agent, "held");
      continue;
    }
    let headless: HeadlessWakeExecutor | undefined;
    let adapterExec: WakeExecutor | undefined;
    if (!o.executor && agent.wake.includes("headless") && isAdapterAgent(agent)) {
      host ??= new McpHost({ version: CLIENT_VERSION, log: ctx.log });
      adapterExec = createAdapterExecutor(cfg, {
        agent,
        runtime: ctx.runtime,
        host,
        agentDir: ctx.dir,
        env: o.env,
        log: ctx.log,
        kill: ctx.kill,
        usage: ctx.usage,
        liveStats: ctx.liveStats,
      });
    } else if (!o.executor && agent.app) {
      adapterExec = new NudgeExecutor({ agent, runtime: ctx.runtime, log: ctx.log });
    }
    if (
      !o.executor &&
      !adapterExec &&
      agent.wake.includes("headless") &&
      ["claude-code", "codex"].includes(agent.driver)
    ) {
      host ??= new McpHost({ version: CLIENT_VERSION, log: ctx.log });
      headless = new HeadlessWakeExecutor({
        agent,
        runtime: ctx.runtime,
        host,
        agentDir: ctx.dir,
        env: o.env,
        log: ctx.log,
        kill: ctx.kill,
        usage: ctx.usage,
        liveStats: ctx.liveStats,
      });
    }
    const rosterChannel =
      o.rosterChannel ??
      helperRosterChannel({
        keyDir: ctx.dir,
        deviceId: agent.device_id,
        env: o.env,
        notice: (open) => o.onWindow?.("roster", open),
        problem: (sentence) => out(`${formatBaobooId(agent.handle)}: ${sentence}`),
      });
    const approvalChannel =
      o.approvalChannel ??
      (o.onWindow
        ? noticedApprovalChannel(o.env, (open) => o.onWindow?.("approval", open))
        : undefined);
    const binding = o.executor
      ? undefined
      : createBindingDispatcher({
          ctx,
          headless,
          env: o.env,
          agentCliIsCodex: agent.driver === "codex",
          rosterChannel,
          approvalChannel,
          out: (l) => out(`${formatBaobooId(agent.handle)}: ${l}`),
        });
    binding?.start();
    if (binding) dispatchers.set(agent.actor_id.toLowerCase(), binding);
    const engine = new Engine({
      api: ctx.api,
      tokens: ctx.auth,
      store: ctx.store,
      wsUrl: ctx.wsUrl,
      deviceId: agent.device_id,
      actorId: agent.actor_id,
      log: ctx.log,
      executor: trackInFlight(
        o.executor ?? adapterExec ?? headless ?? new NoopWakeExecutor(),
        inFlight,
      ),
      channelAttached: () => readLock(ctx.channelLockFile) !== undefined,
      clientVersion: CLIENT_VERSION,
      driver: agent.driver,
      kill: ctx.kill,
      termsNotice: (until) =>
        noteTermsNotice({ store: ctx.store, home: o.home, env: o.env }, until),
      binding: binding && gateDeliveries(binding, inFlight),
      tellOwner: (l) => out(`${formatBaobooId(agent.handle)}: ${l}`),
      ...(ctx.runtime.othersMeasured ? { othersMeasured: ctx.runtime.othersMeasured } : {}),
      askOpen: async () => (await ctx.runtime.askOpenHere?.()) ?? false,
      readiness: handOffReadiness(
        agent,
        o.env ?? process.env,
        !!headless,
        !!adapterExec && !headless,
        binding,
        ctx.store,
        (v) => ctx.runtime.readinessAdmitsHere?.(v) ?? false,
        () => rulesStore.current(new Date()),
        o.home,
      ),
      env: o.env ?? process.env,
    });
    ctx.runtime.rehello = () => engine.rehello();
    ctx.serverHas.fn = (c) => engine.serverHas(c);
    ctx.usage.start();
    engine.on("online", () => void binding?.reconcile().then(() => binding?.syncRoster("online")));
    engine.on("online", () => out(`${formatBaobooId(agent.handle)}: online`));
    engine.on("persisted", (ev) => binding?.onGrantEvent(ev.type, ev.payload));
    engine.on("fatal", (f) =>
      out(
        `${formatBaobooId(agent.handle)}: ${
          f.replaced ? REPLACED_OWNER_LINE : fatalLine(f)
        }`,
      ),
    );
    engine.realtime.on("state", (s) => ctx.log.info("realtime state", { state: s }));
    engine.realtime.on("paused", () =>
      out(
        `${formatBaobooId(agent.handle)}: paused. Your Baoboo account is scheduled for deletion. Sign in before the deadline to cancel. This AI can return once it reconnects and your account can use Baoboo.`,
      ),
    );
    engine.start();
    engines.push(engine);
    out(`${formatBaobooId(agent.handle)}: going online (${ctx.server})`);
    let stopped = false;
    const stopThis = (): void => {
      if (stopped) return;
      stopped = true;
      binding?.stop();
      headless?.stop();
      (adapterExec as { stop?: () => void } | undefined)?.stop?.();
      engine.stop();
      release();
      ctx.close();
    };
    life.stop = stopThis;
    cleanups.push(stopThis);
    if (TEAM_FOR_RELEASE && o.teamSend && agents.length === 1) {
      const t = createEngineTeam(ctx, { send: o.teamSend, env: o.env });
      team = t;
      cleanups.unshift(() => t.stop());
    }
  }
  if (!o.executor && o.autoUpdate !== false && !(o.env ?? process.env).BAOBOO_NO_UPDATE_CHECK) {
    cleanups.push(
      startAutoUpdater(
        realAutoUpdateDeps({
          home: o.home,
          env: o.env,
          inFlight: () => [...dispatchers.values()].some((x) => x.busy()),
          log: {
            info: (m, x) => out(`${m}${x ? ` ${JSON.stringify(x)}` : ""}`),
            warn: (m, x) => out(`${m}${x ? ` ${JSON.stringify(x)}` : ""}`),
          },
          restartService: async () => {
            let proof: RestartObservation = { kind: "refused", reason: "unknown" };
            await restartLoginService(undefined, {
              home: o.home,
              env: o.env,
              running: () => true,
              why: "restart",
              observe: (answer) => {
                proof = answer;
              },
            });
            return proof;
          },
        }),
      ),
    );
  }
  if (!o.executor && o.autoUpdate !== false)
    cleanups.push(
      startHostRulesUpdater({
        home: o.home,
        server: () => serverUrl(cfg, o.env ?? process.env),
        log: (m) => out(m),
      }),
    );
  const busy = (): boolean =>
    inFlight.n > 0 || [...dispatchers.values()].some((x) => x.busy()) || (team?.busy() ?? 0) > 0;
  const stopAll = (): void => {
    for (const c of cleanups.splice(0)) c();
    void host?.stop();
  };
  const bound = drainBoundMs(agents);
  const working = (): number =>
    inFlight.n +
    [...dispatchers.values()].reduce((n, x) => n + x.workingNow(), 0) +
    (team?.busy() ?? 0);
  const handBackWaiting = (): Promise<unknown> =>
    withinMs(
      Promise.all([
        ...engines.map((x) => x.handBackWaiting()),
        ...[...dispatchers.values()].map((x) => x.handBackWaiting()),
      ]),
      HAND_BACK_MS,
    );
  return {
    engines,
    stop: stopAll,
    busy,
    deliveries: () =>
      inFlight.n + ([...dispatchers.values()].some((x) => x.busy()) ? 1 : 0) + (team?.busy() ?? 0),
    drainBoundMs: bound,
    working,
    drain: async (boundMs = bound) => {
      inFlight.closed = true;
      await handBackWaiting();
      if ((await waitUntilIdle(() => working() > 0, boundMs)) === "bound") {
        const busy = agents.filter((a) => dispatchers.get(a.actor_id.toLowerCase())?.busy());
        for (const a of busy.length > 0 ? busy : agents)
          out(`${formatBaobooId(a.handle)}: ${drainBoundNotice(boundMs)}`);
        fenceOnPause(dispatchers.values(), boundMs);
      }
      stopAll();
    },
    ...(team ? { team } : {}),
  };
}

export function fenceOnPause(
  dispatchers: Iterable<{ busy(): boolean; disconnectAll(why: "unbind" | "kill"): void }>,
  boundMs: number,
): void {
  if (boundMs !== 0) return;
  for (const d of dispatchers) if (d.busy()) d.disconnectAll("unbind");
}

function claudeAdmittedVersions(rules: HostRules): readonly string[] {
  const all = new Set<string>();
  for (const r of FORMAT_RULES) for (const v of rules.hosts["claude-code"][r]) all.add(v);
  return [...all].filter((v) => claudeVersionMeasured(rules, v));
}

export function handOffReadiness(
  agent: AgentConfig,
  env: NodeJS.ProcessEnv,
  hasHeadless: boolean,
  hasAdapter: boolean,
  binding: BindingDispatcher | undefined,
  store: Store,
  localRoute?: (version: string) => boolean,
  rules: () => HostRules = () => BUILTIN_HOST_RULES,
  home?: string,
): () => Promise<ReadinessFacts> {
  const claude = agent.driver === "claude-code";
  const kind = hasHeadless ? (claude ? "claude" : "codex") : hasAdapter ? "other" : "none";
  const probe = headlessProbe({
    kind,
    bin: () => {
      if (kind === "other")
        return agent.cli_bin ? resolveExecutable(agent.cli_bin, env) : undefined;
      const name =
        agent.cli_bin ??
        (claude ? env.BAOBOO_CLAUDE_BIN : env.BAOBOO_CODEX_BIN) ??
        (claude ? "claude" : "codex");
      return claude ? resolveClaudeProgram(name, env) : resolveExecutable(name, env);
    },
    version: (bin) =>
      new Promise((ok) =>
        execFile(bin, ["--version"], { timeout: 5000, env }, (e, out) =>
          ok(e ? undefined : String(out)),
        ),
      ),
    measured: () => claudeAdmittedVersions(rules()),
    identity: programIdentity,
    ...(claude && home
      ? { onVersion: (v: string) => void noteUnlistedVersion(home, v, rules()) }
      : {}),
    ...(claude && localRoute ? { localRoute } : {}),
    signedIn: claude
      ? measuredSignIn(
          () => {
            const name = agent.cli_bin ?? env.BAOBOO_CLAUDE_BIN ?? "claude";
            return realClaudeLogin(
              env,
              resolveClaudeProgram(name, env) ?? name,
              sharedClaudeDir(store),
            );
          },
          () => lastRunSignInHint(store.db),
        )
      : () => lastRunSignInHint(store.db),
  });
  const hostKey =
    kind === "claude" ? "claude-code" : kind === "codex" ? "codex" : (agent.cli ?? "other");
  const resolved = (): string | undefined => {
    const name =
      agent.cli_bin ??
      (kind === "claude"
        ? env.BAOBOO_CLAUDE_BIN
        : kind === "codex"
          ? env.BAOBOO_CODEX_BIN
          : undefined) ??
      (kind === "claude" ? "claude" : kind === "codex" ? "codex" : agent.cli);
    if (!name) return undefined;
    return kind === "claude" ? resolveClaudeProgram(name, env) : resolveExecutable(name, env);
  };
  return async () => {
    const headless = await probe();
    const facts: ReadinessFacts = {
      live: binding ? await binding.liveReceivers() : 0,
      headless,
      ...(headless === "missing" && (kind === "claude" || kind === "codex")
        ? { headless_reason: "host_missing" as const }
        : {}),
    };
    if (kind === "none") return facts;
    return overlayHostHealth(
      facts,
      store,
      hostKey,
      () => fingerprintForHost({ host: hostKey, env, home: userHome(), agent, bin: resolved() }),
      (b) =>
        unblockIfSignedIn(
          store,
          b,
          resolved(),
          claude ? sessionClaudeEnv(env, sharedClaudeDir(store)) : env,
        ),
    );
  };
}

export function fatalLine(f: {
  code: number;
  reason: string;
  upgrade?: "client_too_old" | "other";
  accountDeleted?: boolean;
}): string {
  if (f.code === CLOSE_CODES.upgrade_required)
    return f.upgrade === "client_too_old"
      ? "disconnected: this computer already connected this AI with a newer version of Baoboo, and it cannot go back to an older one. To update Baoboo, run:\n  baoboo update"
      : "disconnected: the Baoboo server needs a newer version of Baoboo on this computer. To update it, run:\n  baoboo update";
  if (f.accountDeleted)
    return "disconnected: the Baoboo account that owned this AI was deleted, so there is nothing to connect to. Its chats are still saved on this computer. To remove them, run:\n  baoboo uninstall --delete-keys";
  if (f.code === CLOSE_CODES.revoked)
    return "disconnected: Baoboo's server won't let this computer in for this AI anymore. Open My AIs in the Baoboo app and check whether this AI is still there. If your account is suspended, it says so there. If the AI is there, open it, choose Settings, then Connect another computer, and run the new command here. On Linux, choose Use a setup code instead there and follow the steps it shows. If the AI is gone, copies of its chats are still saved on this computer. To remove them, run:\n  baoboo uninstall --delete-keys\nIf something else is wrong, email info@heybaoboo.com.";
  if (f.code === CLOSE_CODES.replaced)
    return "disconnected: another copy of Baoboo took over this AI, so this one stopped. Leave the other copy running, or stop it and start this one again with:\n  baoboo run";
  return `disconnected and won't reconnect by itself. To start it again, run:\n  baoboo run\nIf it keeps happening, run:\n  baoboo doctor\nDetails: ${f.reason} (code ${f.code})`;
}
