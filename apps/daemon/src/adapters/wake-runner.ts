// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { BOUND_ELSEWHERE_REASON, boundForSomeoneElse } from "../core/bound-claim.js";
import { releaseOrKeep } from "../session-bind/pending-posts.js";
import { HERMES_FRIENDS_SENTENCE, isHermesAdapter } from "../tasks/hermes-task.js";
import {
  isPinnedOwnersOwn,
  mayRunForSender,
  pinnedOwnerOf,
  scheduleOwnerTrigger,
} from "../core/peer-admission.js";
import {
  blockingHostFailure,
  pausedHost,
  clearHostFailure,
  mayHaveHostRecord,
  recordHostFailure,
} from "../status/host-health.js";
import { ownerLine } from "../status/host-failure.js";
import { fingerprintForHost } from "../status/host-fingerprint.js";
import { isHostFailureReason } from "@baoboo/protocol";
import { resolveExecutable, userHome } from "../core/host-paths.js";
import fs from "node:fs";
import { legacyCliHomesRoot } from "../core/host-paths.js";
import path from "node:path";
import type { ApproveInput, ApproveOutput, Message, Wake, WakePolicy } from "@baoboo/protocol";
import {
  aiAreaOfRuntime,
  areaProblem,
  cliHomeFor,
  ensureConversationPin,
  type AgentConfig,
} from "../core/config.js";
import type { KillSwitch } from "../core/kill.js";
import type { LiveStats } from "../core/live-stats.js";
import type { WakeP1 } from "../core/p1-wake.js";
import { compilePersona } from "../core/persona-compile.js";
import type { RunMeter, UsageReporter } from "../core/usage-reporter.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { expandHome } from "../core/paths.js";
import { errorMessage } from "../core/util.js";
import { cutMasked } from "../api/outgoing.js";
import {
  relayOriginUnknown,
  WakeTracker,
  type ActiveWake,
  type WakeDoneOutcome,
  type WakeExecutor,
} from "../core/wakes.js";
import { SeenCollector, type AgentRuntime } from "../mcp/runtime.js";
import { isInside, realpathOrNearest } from "../mcp/files.js";
import { walkPath } from "../core/path-identity.js";
import {
  pinArea,
  pinRoots,
  pinsHold,
  type AreaPins,
  type PinnedRoot,
} from "../core/path-identity.js";
import { makeRunTemp, type RunTemp } from "../headless/run-temp.js";
import { makeApprove } from "../headless/approve.js";
import { senderOf } from "../headless/touched-files.js";
import { detectSandboxAvailability } from "../headless/executor.js";
import type { McpHost } from "../headless/mcp-host.js";
import type { ParsedRun, WakeRunResult } from "../headless/cli-types.js";
import { runBoundMs, startProcess, type RunHandle, type RunOptions } from "../headless/proc.js";
import { mapOutcome } from "../headless/result.js";
import {
  HARMLESS_DOTFILES,
  bwrapArgv,
  hiddenProgram,
  seatbeltArgv,
  type ExecPolicy,
  type FsPlan,
  type SandboxAvailability,
} from "../headless/sandbox.js";
import {
  buildWakeContext,
  handBack,
  loadMessage,
  loadMessageChecked,
} from "../headless/context.js";
import { KILL_FORCE_MS, reportRunStats, usageStatus } from "../headless/lifecycle.js";
import {
  decideAdapterPolicy,
  checkCliArgs,
  hostLoadingMeasured,
  decideConfinement,
  pinnedOwnerPolicy,
  othersSeatbelt,
  othersReadClosed,
  runKeepPaths,
  allowedExtraReads,
  recordHandled,
  folderHoldMs,
  lockFolder,
  unsafeRunFolder,
  askerOf,
  sessionKey,
  missingSignInReads,
  shouldContinue,
  runFileScope,
  type PolicyDecision,
  type RunOrigin,
} from "./policy.js";
import type { AdapterSpec } from "./spec.js";
import { apiStatusSink } from "../status/sink.js";
import { rememberLiveStatus } from "../status/local.js";
import { queueClearedAt } from "../session-bind/queue-clear.js";
import { waitingPlaceLine } from "@baoboo/protocol";
import type { StatusSink } from "../status/types.js";
import { failed, keyLoginInEnv, runStatus, type RunStatus } from "../status/lifecycle.js";
import { acpMapper, agyMapper, specMapper, versionOf } from "../status/mappers/hosts.js";
import { execFile } from "../core/host-spawn.js";
import { mayHandOff, reportHandOff, wasHandedOff } from "../core/wake-report.js";
import type { HostMapper } from "../status/mappers/types.js";
import { finalStatus } from "../status/mappers/final.js";
import { cutShortStatus } from "../status/cut-short.js";
import { runNoticeScope } from "../mcp/scope.js";
import { ownerWakeChatFor } from "../mcp/send-scope.js";
import { OTHERS_RUN_ENV } from "../mcp/others-run.js";
import { GrantFence, GrantFenceError } from "../core/grant-fence.js";

export interface AdapterRunResult extends Omit<WakeRunResult, "cli"> {
  cli: string;
  transport: "cli" | "acp";
  abandonedMembers?: string[];
}

export interface RunnerOptions {
  spec: AdapterSpec;
  agent: AgentConfig;
  runtime: AgentRuntime;
  host: McpHost;
  agentDir: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  avail?: SandboxAvailability;
  timeoutMs?: number;
  killGraceMs?: number;
  renewEveryMs?: number;
  permissionPollMs?: number;
  permissionTimeoutMs?: number;
  folderWaitMs?: number;
  start?: (o: RunOptions) => RunHandle;
  ownedRoots?: readonly string[];
  log?: Logger;
  kill?: KillSwitch;
  usage?: UsageReporter;
  liveStats?: LiveStats;
  statusSink?: StatusSink;
}

export interface TurnInput {
  wake: Wake;
  claimed: ActiveWake;
  policy: WakePolicy;
  decision: PolicyDecision;
  confine: boolean;
  othersRun?: boolean;
  execPolicy: ExecPolicy;
  workdir: string;
  sessionDir: string;
  managedHome: string;
  runDir: string;
  mcpUrl: string;
  token: string;
  resumeId: string | undefined;
  resolvedBin: string;
  tracker: WakeTracker;
  timeoutMs: number;
  prompt(resumed: boolean): Promise<string>;
  approve: (i: ApproveInput) => Promise<ApproveOutput>;
  roots: string[];
  setCancel(fn: (forceMs?: number) => void): void;
  wrap(command: string, args: string[]): { command: string; args: string[] };
  mapper: HostMapper;
  progress(s: RunStatus): void;
  waitForTree: boolean;
  runEnv?: Record<string, string>;
}

export interface TurnResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  signal?: string | null;
  parsed: ParsedRun;
  stderrTail: string;
  sessionId?: string;
  resumed: boolean;
  durationMs?: number;
  treeAlive?: boolean;
  abandoned?: boolean;
  abandonedMembers?: string[];
  stoppedFor?: "signed_out";
  ourError?: string;
}

export const realDir = (p: string): string => realpathOrNearest(path.resolve(p));

export function turnThrew(e: unknown): TurnResult {
  const error = cutMasked(errorMessage(e), 300);
  return {
    exitCode: 1,
    timedOut: false,
    cancelled: false,
    parsed: { failed: true, error },
    ourError: error,
    stderrTail: "",
    resumed: false,
  };
}

export function resolveBin(bin: string, env: NodeJS.ProcessEnv): string | undefined {
  return resolveExecutable(bin, env);
}

export abstract class AdapterWakeRunner implements WakeExecutor {
  abstract readonly tier: number;
  protected readonly log: Logger;
  protected readonly home: string;
  protected readonly env: NodeJS.ProcessEnv;
  protected readonly avail: SandboxAvailability;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly seen = new Set<string>();
  private readonly running = new Map<
    string,
    {
      cancel: (forceMs?: number) => void;
      cancelled: boolean;
      killed: boolean;
      tracker: WakeTracker;
    }
  >();

  constructor(protected readonly o: RunnerOptions) {
    this.log = o.log ?? o.runtime.log ?? nullLogger;
    this.home = o.home ?? userHome();
    this.env = o.env ?? process.env;
    this.avail = o.avail ?? detectSandboxAvailability(this.env);
    o.kill?.on("killed", () => this.killAll());
  }

  get spec(): AdapterSpec {
    return this.o.spec;
  }

  protected abstract runTurn(t: TurnInput): Promise<TurnResult>;

  execute(wake: Wake): Promise<AdapterRunResult | undefined> {
    if (this.seen.has(wake.id)) return Promise.resolve(undefined);
    if (this.o.kill?.killed) {
      this.log.info("not starting a wake: this AI is stopped by its owner", { wake_id: wake.id });
      return Promise.resolve(undefined);
    }
    this.seen.add(wake.id);
    const key = `${wake.actor_id}:${wake.conversation_id}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.runOne(wake))
      .catch((e: unknown) => {
        this.log.error("adapter wake crashed", {
          wake_id: wake.id,
          adapter: this.spec.name,
          error: errorMessage(e),
        });
        return undefined;
      })
      .finally(() => {
        if (this.chains.get(key) === next) this.chains.delete(key);
        if (!wasHandedOff(this.o.runtime.store, wake.id)) this.seen.delete(wake.id);
        if (this.seen.size > 1000) this.seen.clear();
      });
    this.chains.set(key, next);
    return next as Promise<AdapterRunResult | undefined>;
  }

  cancel(wakeId: string): void {
    const r = this.running.get(wakeId);
    if (!r) return;
    r.cancelled = true;
    r.tracker.cancel(wakeId);
    r.cancel();
  }

  killAll(): void {
    for (const [id, r] of this.running) {
      r.killed = true;
      r.cancelled = true;
      r.tracker.cancel(id);
      r.cancel(KILL_FORCE_MS);
    }
  }

  stop(): void {
    for (const r of this.running.values()) {
      void r.tracker.releaseAll("shutting_down");
      r.cancelled = true;
      r.cancel();
    }
  }

  protected hostVersion(bin: string): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      try {
        execFile(bin, ["--version"], { timeout: 5000, env: this.env }, (e, out) =>
          resolve(e ? undefined : versionOf(String(out))),
        );
      } catch {
        resolve(undefined);
      }
    });
  }

  binary(): string {
    const name = this.spec.name.toUpperCase().replace(/-/g, "_");
    return this.o.agent.cli_bin ?? this.env[`BAOBOO_${name}_BIN`] ?? this.spec.bin;
  }

  managedHome(): string {
    return cliHomeFor(aiAreaOfRuntime(this.o.runtime), this.o.agent.device_id, this.spec.name);
  }

  private sessionDir(conversationId: string, policy: WakePolicy): PinnedRoot {
    return ensureConversationPin(
      aiAreaOfRuntime(this.o.runtime),
      conversationId,
      policy.sandbox.session_dir ? expandHome(policy.sandbox.session_dir, this.home) : undefined,
    );
  }

  protected stateDirs(managedHome: string, hostState: boolean): string[] {
    return [
      ...(hostState ? this.spec.state_dirs.map((d) => realDir(expandHome(d, this.home))) : []),
      realDir(managedHome),
    ];
  }

  private async runOne(wake: Wake): Promise<AdapterRunResult | undefined> {
    const { runtime: rt, agent, spec } = this.o;
    await this.o.host.start();
    const tracker = new WakeTracker(rt.api, {
      driver: "other",
      tier: this.tier,
      deferDone: true,
      renewEveryMs: this.o.renewEveryMs,
      onLost: (id) => {
        this.log.warn("lease lost; stopping the run", { wake_id: id });
        this.cancel(id);
      },
      log: this.log,
      status: {
        sink: this.o.statusSink ?? apiStatusSink(rt),
        remember: rememberLiveStatus(rt.store),
        store: rt.store,
      },
    });
    const preBin = resolveBin(this.binary(), this.env);
    let fp: string | undefined;
    const fingerprint = (): string =>
      (fp ??= fingerprintForHost({
        host: spec.name,
        env: this.env,
        home: this.home,
        agent: this.o.agent,
        bin: preBin,
      }));
    const blocked = mayHaveHostRecord(rt.store, spec.name)
      ? (blockingHostFailure(rt.store, spec.name, fingerprint()) ?? pausedHost(rt.store, spec.name))
      : undefined;
    const claimed = await tracker.claim(wake, { holdStart: !!blocked || !preBin });
    if (!claimed) return undefined;
    const w = claimed.wake;
    const lifecycle = claimed.lifecycle;
    const progress = (st: RunStatus): void => lifecycle?.update(st);
    this.log.info("adapter wake started", {
      wake_id: w.id,
      adapter: spec.name,
      transport: spec.transport,
    });
    const origin: RunOrigin = "remote";
    let policy = claimed.claim.policy;
    const result: AdapterRunResult = {
      wakeId: w.id,
      conversationId: w.conversation_id,
      cli: spec.name,
      transport: spec.transport,
      sandbox: "none",
      effectiveExecPolicy: policy.exec_policy,
    };
    if (boundForSomeoneElse(claimed.claim)) {
      this.log.warn("not started: this AI's conversation is shared, and not from this computer", {
        wake_id: w.id,
      });
      tracker.cancel(w.id);
      await handBack(rt, w.id, BOUND_ELSEWHERE_REASON);
      result.outcome = "no_reply";
      return result;
    }
    let registration: ReturnType<McpHost["register"]> | undefined;
    const runEnded = new AbortController();
    let runDir: string | undefined;
    let runWindow: { endsAt: number; limitMs: number } | undefined;
    let runTemp: RunTemp | undefined;
    let meterRef: RunMeter | undefined;
    let wasKilled = false;
    let personaApplied: number | undefined;
    let releaseFolder: (() => void) | undefined;
    let runSender: ReturnType<typeof senderOf>;
    try {
      const schedule = (w as WakeP1).reason === "schedule" ? (w as WakeP1).schedule : undefined;
      if (w.reason === "schedule" && !schedule) {
        result.outcome = "error";
        result.error = "scheduled wake without its schedule";
        await tracker.finish(w.id, "error", result.error);
        return result;
      }
      const looked = schedule
        ? undefined
        : await loadMessageChecked(rt, w.message_id ?? undefined, this.log, w.id);
      if (looked?.kind === "unavailable") {
        tracker.cancel(w.id);
        await handBack(rt, w.id, "state_unknown");
        result.outcome = "no_reply";
        return result;
      }
      const trigger: Message | undefined = looked?.kind === "found" ? looked.m : undefined;
      if (!schedule && !trigger) {
        result.outcome = "no_reply";
        await tracker.finish(w.id, "no_reply");
        return result;
      }
      const ownerProof = trigger ?? scheduleOwnerTrigger(w as WakeP1);
      const may = await mayRunForSender(rt, ownerProof);
      if (may.run === "undecided") {
        this.log.warn(
          "not started: cannot tell now whether this sender may run here; handed back",
          { wake_id: w.id },
        );
        tracker.cancel(w.id);
        await releaseOrKeep(rt.api, rt.store, w.id, "state_unknown");
        result.outcome = "no_reply";
        return result;
      }
      if (may.run === false) {
        this.log.warn("not started: own use only on this computer", {
          wake_id: w.id,
          reason: may.reason,
        });
        await rt.api
          .request("POST", `/v1/wakes/${w.id}/status`, {
            body: { v: 1, phase: "unreachable", reason: may.reason },
            maxRetries: 1,
          })
          .catch(() => undefined);
        result.outcome = "no_reply";
        await tracker.finish(w.id, "no_reply");
        return result;
      }

      const othersRun = !isPinnedOwnersOwn(
        pinnedOwnerOf(rt.store),
        ownerProof,
      );
      runSender = senderOf(trigger, othersRun);
      const pinned = pinnedOwnerPolicy(policy, !othersRun, {});
      if (pinned !== policy) {
        policy = pinned;
        claimed.claim = { ...claimed.claim, policy };
        result.effectiveExecPolicy = policy.exec_policy;
      }

      const confinement = decideConfinement({
        serverConfine: policy.sandbox.confine_to_workdir,
        relation: policy.sender_relation,
        platform: this.avail.platform,
        hostMeasured: hostLoadingMeasured(spec.verification),
      });
      if (confinement.ownUseOnly) {
        const st = failed(
          relayOriginUnknown(claimed.claim) ? "relay_origin_unknown" : "own_use_only",
        );
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: on this computer the AI is for its owner's use only", {
          wake_id: w.id,
        });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      if (confinement.overruledServer)
        this.log.info("the server asked for an unconfined run; it runs confined", {
          wake_id: w.id,
        });
      const confine = confinement.confine;
      const decision = decideAdapterPolicy({
        spec,
        confine,
        requested: policy.exec_policy === "unknown" ? "confirm" : policy.exec_policy,
        avail: this.avail,
        strictConfinement: confine && !confinement.legacy,
        othersRun,
      });
      result.sandbox = decision.sandbox;
      result.effectiveExecPolicy = decision.effectiveExecPolicy;
      if (decision.degraded) result.degraded = decision.degraded;
      if (decision.refuse) {
        result.outcome = "error";
        result.error = decision.refuse;
        this.log.warn("adapter wake refused", {
          wake_id: w.id,
          adapter: spec.name,
          reason: decision.refuse,
        });
        await tracker.finish(w.id, "error", decision.refuse);
        return result;
      }
      const policyFlags = [
        ...Object.values(spec.policies).flatMap((pol) =>
          (pol?.args ?? []).filter((a): a is string => typeof a === "string"),
        ),
        ...(spec.sandbox.strategy === "own"
          ? spec.sandbox.own_args.filter((a): a is string => typeof a === "string")
          : []),
      ].filter((a) => a.startsWith("-"));
      const badArg =
        confine && !confinement.legacy
          ? checkCliArgs(agent.cli_args ?? [], { confined: true, extra: policyFlags })
          : undefined;
      const refusal = badArg ? failed("run_options_refused") : undefined;
      if (refusal) {
        result.outcome = "error";
        result.error = refusal.detail;
        result.status = refusal;
        this.log.warn("not started: its run cannot be confined as configured", {
          wake_id: w.id,
          adapter: spec.name,
          reason: refusal.reason,
          ...(badArg ? { arg: badArg } : {}),
        });
        await tracker.finish(w.id, "error", refusal.detail, {}, refusal);
        return result;
      }
      const allowedReads = allowedExtraReads(origin, agent.sandbox_extra_read, confinement.legacy, {
        expand: (p) => realDir(expandHome(p, this.home)),
        areaCheck: (p) => areaProblem(aiAreaOfRuntime(this.o.runtime), p),
      });
      const missing = missingSignInReads({
        needed: spec.opt_in_read_dirs,
        outerSandbox: decision.sandbox === "seatbelt" || decision.sandbox === "bwrap",
        allowed: allowedReads,
        resolve: (p) => realDir(expandHome(p, this.home)),
        exists: (p) => fs.existsSync(p),
      });
      if (missing.length > 0) {
        const st = failed("needs_owner_permission");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn(
          "not started: its app needs a read that only the owner's own work may get here",
          { wake_id: w.id, adapter: spec.name, paths: missing.join(", "), origin },
        );
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      if (confine && !confinement.legacy && isHermesAdapter(spec)) {
        const st = failed("needs_owner_permission", HERMES_FRIENDS_SENTENCE);
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn(
          "not started: Hermes answers other people only through its protected levels",
          {
            wake_id: w.id,
            adapter: spec.name,
          },
        );
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      const execPolicy = decision.effectiveExecPolicy;

      const folderFailed = async (step: string, e: unknown): Promise<AdapterRunResult> => {
        const st = failed("no_work_folder");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: a folder it needs could not be created", {
          wake_id: w.id,
          adapter: spec.name,
          step,
          error: errorMessage(e),
        });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      };
      let sessionDir: string;
      let realWork: string;
      let runPins: PinnedRoot[];
      let areaPins: AreaPins;
      try {
        const sessionPin = this.sessionDir(w.conversation_id, policy);
        sessionDir = sessionPin.path;
        if (agent.workdir) {
          const workdir = realDir(expandHome(agent.workdir, this.home));
          fs.mkdirSync(workdir, { recursive: true, mode: 0o700 });
          realWork = realDir(workdir);
          runPins = [...pinRoots([realWork]), sessionPin];
        } else {
          realWork = sessionPin.anchor!.real!;
          runPins = [sessionPin, sessionPin];
        }
        areaPins = pinArea(aiAreaOfRuntime(this.o.runtime));
      } catch (e) {
        return await folderFailed("work folder", e);
      }
      const folderMoved = async (why: string): Promise<AdapterRunResult> => {
        const st = failed("project_gone");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: its working folder changed after it was checked", {
          wake_id: w.id,
          adapter: spec.name,
          why,
        });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      };
      if (pinsHold(runPins)) return await folderMoved("moved before the check");
      const area = { ...aiAreaOfRuntime(this.o.runtime), pins: areaPins };
      const unsafe =
        confine && !confinement.legacy
          ? unsafeRunFolder({
              home: this.home,
              dataDir: path.dirname(path.dirname(this.o.agentDir)),
              runFolders: [realWork, sessionDir],
              real: realDir,
              areaCheck: (f) => areaProblem(area, f),
              extra: [
                this.o.runtime.workspacesDir,
                legacyCliHomesRoot(path.resolve(this.o.runtime.workspacesDir)),
              ],
            })
          : (areaProblem(area, realWork) ?? areaProblem(area, sessionDir));
      if (unsafe) {
        const st = failed("unsafe_workdir");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn(
          "not started: its working folder contains private settings; choose a project folder",
          {
            wake_id: w.id,
            workdir: realWork,
            covers: unsafe,
          },
        );
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      if (pinsHold(runPins)) return await folderMoved("moved during the check");
      if (confine && !confinement.legacy && rt.soleAi !== true && spec.state_dirs.length > 0) {
        result.outcome = "error";
        result.error = `cannot start ${spec.title ?? spec.name}: it keeps its settings and sign-in in ${spec.state_dirs.join(", ")}, which every AI on this computer would share and could change. With more than one AI here, give this AI Claude Code or Codex, which get a folder of their own.`;
        this.log.warn("not started: its tool folder would be shared between AIs", {
          wake_id: w.id,
          folders: spec.state_dirs.join(", "),
        });
        await tracker.finish(w.id, "error", result.error);
        return result;
      }
      const bin = this.binary();
      const resolvedBin = resolveBin(bin, this.env);
      if (!resolvedBin) {
        const st = failed("host_missing");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: the AI's app is not installed", {
          wake_id: w.id,
          adapter: spec.name,
          bin,
        });
        recordHostFailure(rt.store, {
          host: spec.name,
          reason: "host_missing",
          lane: "adapter",
          at: Date.now(),
        });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      if (blocked) {
        const st = failed(blocked.reason);
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: the AI's app failed earlier for a cause that needs the owner", {
          wake_id: w.id,
          adapter: spec.name,
          reason: blocked.reason,
        });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      const managedHome = this.managedHome();
      try {
        fs.mkdirSync(managedHome, { recursive: true, mode: 0o700 });
        const runsDir = path.join(realDir(managedHome), "runs");
        if (
          typeof walkPath(runsDir) === "string" ||
          typeof walkPath(path.join(runsDir, w.id)) === "string"
        ) {
          result.outcome = "error";
          result.error = `cannot start ${spec.name}: its run folder is a link to somewhere else`;
          await tracker.finish(w.id, "error", result.error);
          return result;
        }
        const dir = path.join(runsDir, w.id);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        runDir = dir;
      } catch (e) {
        return await folderFailed("app folder", e);
      }

      let epoch0 = rt.store.sessionEpoch(w.conversation_id);
      const mapping = rt.store.getSession(w.conversation_id);
      const canResume =
        spec.session.mode !== "none" &&
        (spec.resume_args || spec.transport === "acp") &&
        mapping?.cli === spec.name;
      let prior =
        canResume &&
        (await shouldContinue({
          kv: rt.store,
          sessionId: mapping?.sessionId,
          conversationId: w.conversation_id,
          conversationType:
            rt.store.getConversation(w.conversation_id)?.type === "dm" ? "dm" : "group",
          asker: askerOf(trigger, claimed.claim),
          legacyOwner: confinement.legacy,
          replyTo: trigger?.reply_to,
          load: (id) => loadMessage(rt, id, this.log, w.id),
        }))
          ? mapping
          : undefined;
      const effectivePolicy: WakePolicy = { ...policy, exec_policy: execPolicy };
      const roots = [realWork, sessionDir];
      if (pinsHold(runPins)) return await folderMoved("moved before the hand-off");
      const scope = runFileScope({
        confine,
        relation: policy.sender_relation,
        runRoots: runPins,
        fileRoots: rt.fileRoots,
      });
      const persona = compilePersona(claimed.claim.persona, agent.persona_style ?? "on");
      personaApplied = persona.appliedVersion;
      const seen = new SeenCollector();
      let built: {
        to: number;
        priorExtra: number[];
        editedShown: Array<{ id: string; edited_at: string }>;
      } = { to: 0, priorExtra: [], editedShown: [] };
      const prompt = async (resumed: boolean): Promise<string> => {
        const b = await buildWakeContext(
          rt,
          agent,
          claimed.claim.context_hint,
          w,
          policy,
          trigger,
          {
            workdir: realWork,
            resumedSession: resumed ? prior?.sessionId : undefined,
            confined: confine,
            ...(runTemp ? { tempDir: runTemp.dir } : {}),
            execPolicy,
            degraded: result.degraded,
            style: persona.fragment,
            schedule,
            chatOnly: othersRun,
            forOthers: othersRun,
          },
          this.log,
        );
        built = b;
        return b.prompt;
      };

      const approve = makeApprove({
        api: rt.api,
        store: rt.store,
        wakeId: w.id,
        conversationId: w.conversation_id,
        policy: effectivePolicy,
        home: this.home,
        allowedRoots: scope.allowedRoots,
        workdir: realWork,
        ...(realWork ? { cwd: realWork } : {}),
        pollMs: this.o.permissionPollMs,
        timeoutMs: this.o.permissionTimeoutMs,
        runWindow: () => runWindow,
        ended: runEnded.signal,
        log: this.log,
        ...(othersRun ? { othersRun: true } : {}),
      });
      const ownerWakeChat = othersRun ? undefined : await ownerWakeChatFor(rt, w.conversation_id);
      registration = this.o.host.register({
        runtime: {
          ...rt,
          fileRoots: scope.fileRoots,
          areaPins,
          tracker,
          seen,
          ...runNoticeScope(claimed.claim),
          runWakeId: w.id,
          ...(othersRun ? { sendOnlyTo: w.conversation_id } : {}),
          ...(ownerWakeChat !== undefined ? { ownerWakeChat } : {}),
          ...(othersRun
            ? {
                readClosed: othersReadClosed(
                  [path.dirname(path.dirname(this.o.agentDir))],
                  policy.sandbox.deny_paths,
                  this.home,
                ),
              }
            : {}),
        },
        approve,
      });

      const timeoutMs = this.o.timeoutMs ?? (agent.wake_timeout_minutes ?? 20) * 60_000;
      const meter = this.o.usage?.meter({ wakeId: w.id, driver: "other", cli: spec.name });
      meterRef = meter;
      this.o.liveStats?.report({ active_wake_id: w.id });
      if (this.o.kill?.killed) {
        result.cancelled = true;
        tracker.cancel(w.id);
        meter?.finish({ status: "killed" });
        return result;
      }
      const mapper: HostMapper =
        spec.transport === "acp"
          ? acpMapper()
          : spec.name === "agy"
            ? agyMapper(await this.hostVersion(resolvedBin))
            : specMapper(spec.output.format, { hasStatusRule: spec.output.status !== undefined });
      if (!mapper.hasEvents) progress(runStatus("working", "no_progress_events"));
      meter?.start();
      const entry = {
        cancel: (() => undefined) as (forceMs?: number) => void,
        cancelled: false,
        killed: false,
        tracker,
      };
      this.running.set(w.id, entry);
      const holdMs = folderHoldMs(runBoundMs(timeoutMs, this.o.killGraceMs));
      const waitFrom = Date.now();
      const cleared = (): boolean => (queueClearedAt(rt.store) ?? -1) >= waitFrom;
      const sayWait = (place?: number): void =>
        progress(
          runStatus(
            "waiting_for_owner",
            "earlier_message",
            place === undefined ? undefined : waitingPlaceLine(place),
          ),
        );
      releaseFolder = await lockFolder(realWork, sayWait, {
        cleared,
        onPlace: sayWait,
        waitMs: this.o.folderWaitMs ?? holdMs,
        holdMs,
        owner:
          !!trigger &&
          trigger.sender.type === "human" &&
          trigger.sender.id.toLowerCase() === pinnedOwnerOf(rt.store),
        onHoldExpired: () =>
          this.log.warn("a run held its working folder past its limit; the folder was freed", {
            wake_id: w.id,
          }),
      });
      if (!releaseFolder) {
        const st = failed(cleared() ? "line_cleared" : "folder_busy");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.running.delete(w.id);
        meter?.finish({ status: "error" });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      if (rt.store.sessionEpoch(w.conversation_id) !== epoch0) {
        epoch0 = rt.store.sessionEpoch(w.conversation_id);
        prior = undefined;
      }
      {
        const h = await reportHandOff(rt, w.id, "headless", this.log);
        if (!mayHandOff(h)) {
          result.cancelled = true;
          this.running.delete(w.id);
          tracker.cancel(w.id);
          meter?.finish({ status: "killed" });
          return result;
        }
      }
      const noticeScope = (claimed.claim as { notice_scope?: string }).notice_scope;
      if (confine && (decision.sandbox === "seatbelt" || decision.sandbox === "bwrap"))
        runTemp = makeRunTemp(rt.handle);
      fingerprint();
      runWindow = { endsAt: Date.now() + timeoutMs, limitMs: timeoutMs };
      const grants = new GrantFence();
      const turn: TurnResult = await this.runTurn({
        ...(noticeScope || othersRun
          ? {
              runEnv: {
                ...(noticeScope ? { BAOBOO_NOTICE_SCOPE: noticeScope } : {}),
                ...(othersRun ? { [OTHERS_RUN_ENV]: "1" } : {}),
              },
            }
          : {}),
        wake: w,
        claimed,
        policy: effectivePolicy,
        decision,
        confine,
        othersRun,
        execPolicy,
        workdir: realWork,
        sessionDir,
        managedHome: realDir(managedHome),
        runDir,
        mcpUrl: this.o.host.url,
        token: registration.token,
        resumeId: prior?.sessionId,
        resolvedBin,
        tracker,
        timeoutMs,
        prompt,
        approve,
        roots,
        setCancel: (fn) => (entry.cancel = fn),
        wrap: (command, args) => {
          const moved = (): Error =>
            new Error(
              "Not started: the working folder was moved or replaced after it was checked. Send the message again.",
            );
          if (pinsHold(runPins)) throw moved();
          try {
            grants.holds();
          } catch {
            throw moved();
          }
          const wrapped = (): { command: string; args: string[] } =>
            this.wrapSandbox(decision, command, args, {
              workdir: realWork,
              sessionDir,
              managedHome: realDir(managedHome),
              resolvedBin,
              policy,
              extraReads: allowedReads,
              hostState: confinement.legacy,
              othersRun,
              ...(runTemp ? { runTemp } : {}),
              grants,
            });
          try {
            return wrapped();
          } catch (e) {
            if (e instanceof GrantFenceError) throw moved();
            throw e;
          }
        },
        mapper,
        progress,
        waitForTree: !confinement.legacy,
      }).catch(turnThrew);
      const wasCancelled = this.running.get(w.id)?.cancelled ?? false;
      wasKilled = this.running.get(w.id)?.killed ?? false;
      this.running.delete(w.id);
      turn.cancelled = turn.cancelled || wasCancelled;

      const recorded = tracker.recordedOutcome(w.id);
      if (recorded === "replied") progress(runStatus("working", "replying"));
      const mapped = mapOutcome({
        exitCode: turn.exitCode,
        timedOut: turn.timedOut,
        cancelled: turn.cancelled,
        spawnError: turn.spawnError,
        parsed: turn.parsed,
        recorded,
        cli: spec.name,
        timeoutMinutes: Math.round(timeoutMs / 60_000),
      });
      const verdict = finalStatus({
        mapper,
        exitCode: turn.exitCode,
        timedOut: turn.timedOut,
        cancelled: turn.cancelled,
        ...(turn.spawnError !== undefined ? { spawnError: turn.spawnError } : {}),
        ...(turn.signal && !wasKilled && !turn.timedOut && !turn.cancelled
          ? { signal: turn.signal }
          : {}),
        ...(turn.stderrTail ? { stderr: turn.stderrTail.slice(-4000) } : {}),
        ...(recorded ? { recorded } : {}),
        ...(tracker.replyFailure(w.id) !== undefined ? { replyFailed: true } : {}),
        ...(turn.treeAlive ? { treeAlive: true } : {}),
        ...(turn.abandoned ? { abandoned: true } : {}),
        ...(turn.stoppedFor ? { stoppedFor: turn.stoppedFor } : {}),
        confined: confine,
        keyLogin: keyLoginInEnv(this.env, spec.name),
      });
      const hostSaid = mapped.error;
      let status = verdict.status;
      let fromHost = verdict.fromHost;
      if (confinement.legacy) {
        const end = ownerSideEnd(mapped, verdict);
        status = end.status;
        mapped.outcome = end.outcome;
        if (end.error !== undefined) mapped.error = end.error;
        fromHost = true;
      } else {
        mapped.outcome = verdict.outcome;
        if (verdict.outcome !== "error") delete mapped.error;
        else mapped.error = turn.ourError ?? verdict.error;
      }
      if (verdict.cutShort && mapped.outcome === "replied" && !confinement.legacy) {
        status = cutShortStatus(verdict.cutShort);
        fromHost = true;
        this.log.warn("adapter run failed after its reply", {
          wake_id: w.id,
          adapter: spec.name,
          why: verdict.cutShort.reason,
        });
      }
      if (mapped.outcome === "error") {
        const hint = this.optInHint(`${turn.parsed.error ?? ""}\n${turn.stderrTail}`, allowedReads);
        if (hint) {
          mapped.error = hint;
          if (!confinement.legacy || status.kind === "failed") status = failed("sandbox_denied");
        }
        this.log.warn("adapter wake failed", {
          wake_id: w.id,
          adapter: spec.name,
          status: `${status.kind}/${status.reason ?? ""}`,
          exit_code: turn.exitCode,
          ...(hostSaid ? { host_said: hostSaid.slice(0, 300) } : {}),
        });
      }
      lifecycle?.finish(status, { fromHost, treeAlive: false, quiet: confinement.legacy });
      result.status = status;
      if (turn.abandoned) result.abandonedMembers = turn.abandonedMembers ?? [];
      const hostEnd =
        verdict.cutShort && status.reason === "reply_cut_short" ? verdict.cutShort : status;
      if (hostEnd.kind === "done") clearHostFailure(rt.store, spec.name);
      else if (hostEnd.kind === "failed" && isHostFailureReason(hostEnd.reason))
        recordHostFailure(rt.store, {
          host: spec.name,
          reason: hostEnd.reason,
          lane: "adapter",
          at: Date.now(),
          fingerprint: fingerprint(),
          ...((mapper.hostError?.() ?? ownerLine(turn.stderrTail))
            ? { line: (mapper.hostError?.() ?? ownerLine(turn.stderrTail))! }
            : {}),
        });
      result.resumed = turn.resumed;
      result.exitCode = turn.exitCode;
      result.timedOut = turn.timedOut;
      result.cancelled = turn.cancelled;
      result.durationMs = turn.durationMs;
      result.usage = turn.parsed.usage;
      meter?.finish({
        status: usageStatus({
          killed: wasKilled,
          cancelled: turn.cancelled,
          outcome: mapped.outcome,
        }),
        usage: turn.parsed.usage,
        model: turn.parsed.model,
      });
      void this.o.usage?.flush();
      reportRunStats(this.o.liveStats, turn.parsed);
      result.outcome = mapped.outcome;
      result.error = mapped.error;
      if (
        turn.sessionId &&
        !turn.cancelled &&
        rt.store.sessionEpoch(w.conversation_id) === epoch0
      ) {
        result.sessionId = turn.sessionId;
        rt.store.setSession({
          conversationId: w.conversation_id,
          cli: spec.name,
          sessionId: turn.sessionId,
        });
        const hwm = seen.contiguousFrom(w.conversation_id, built.to);
        rt.store.markEditedShown(w.conversation_id, turn.sessionId, built.editedShown);
        rt.store.setSeen(w.conversation_id, turn.sessionId, hwm, [
          ...built.priorExtra,
          ...seen.all(w.conversation_id),
        ]);
        recordHandled(
          rt.store,
          w.conversation_id,
          turn.sessionId,
          [
            ...(trigger ? [trigger.seq] : []),
            ...seen.all(w.conversation_id).filter((q) => q > (trigger?.seq ?? Infinity)),
          ],
          sessionKey(askerOf(trigger, claimed.claim)),
        );
      }
      if (mapped.outcome)
        await tracker.finish(
          w.id,
          mapped.outcome,
          mapped.error,
          {
            ...(personaApplied !== undefined ? { persona_version_applied: personaApplied } : {}),
          },
          status,
        );
      this.log.debug("adapter stderr", { wake_id: w.id, stderr_chars: turn.stderrTail.length });
      return result;
    } finally {
      releaseFolder?.();
      meterRef?.finish({ status: wasKilled ? "killed" : "error" });
      this.running.delete(w.id);
      runEnded.abort();
      registration?.unregister();
      await tracker.settle(this.log);
      if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
      try {
        runTemp?.remove();
      } catch {
      }
      try {
        rt.store.recordWakeRun({
          wakeId: w.id,
          conversationId: w.conversation_id,
          cli: spec.name,
          outcome: result.outcome,
          error: result.error,
          sandbox: result.sandbox,
          execPolicy: result.effectiveExecPolicy,
          degraded: result.degraded,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          resumed: result.resumed,
          sessionId: result.sessionId,
          durationMs: result.durationMs,
          usage: result.usage,
          ...(runSender ? { sender: runSender } : {}),
          couldWrite: result.effectiveExecPolicy === "allow",
        });
      } catch (e) {
        this.log.warn("could not record the wake run", { error: errorMessage(e) });
      }
      this.log.info("adapter wake finished", {
        wake_id: w.id,
        adapter: spec.name,
        transport: spec.transport,
        outcome: result.outcome ?? "none",
        status: result.status
          ? `${result.status.kind}${result.status.reason ? `/${result.status.reason}` : ""}`
          : "none",
        resumed: result.resumed ?? false,
        input_tokens: result.usage?.input_tokens,
        output_tokens: result.usage?.output_tokens,
        sandbox: result.sandbox,
        exec_policy: result.effectiveExecPolicy,
        duration_ms: result.durationMs,
        ...(result.degraded ? { degraded: result.degraded } : {}),
      });
    }
  }

  private optInHint(text: string, granted: readonly string[]): string | undefined {
    for (const e of this.spec.opt_in_read_dirs) {
      const dir = realDir(expandHome(e.path, this.home));
      if (!granted.includes(dir) && new RegExp(e.failure_regex, "i").test(text)) return e.reason;
    }
    return undefined;
  }

  protected wrapSandbox(
    decision: PolicyDecision,
    command: string,
    args: string[],
    x: {
      workdir: string;
      sessionDir: string;
      managedHome: string;
      resolvedBin: string;
      policy: WakePolicy;
      extraReads: readonly string[];
      hostState: boolean;
      othersRun?: boolean;
      runTemp?: RunTemp;
      grants?: GrantFence;
    },
  ): { command: string; args: string[] } {
    if (decision.sandbox !== "seatbelt" && decision.sandbox !== "bwrap") return { command, args };
    const realHome = realDir(this.home);
    const state = this.stateDirs(x.managedHome, x.hostState);
    const temp = x.runTemp ? [x.runTemp.dir] : [];
    let writable = [x.workdir, x.sessionDir, ...state, ...temp];
    const readOnly = [
      ...this.spec.read_dirs.map((p) => realDir(expandHome(p, this.home))),
      ...x.extraReads,
    ];
    const binDir = path.dirname(fs.realpathSync(x.resolvedBin));
    if (isInside(binDir, realHome) || /^\/(Volumes|Users)\//.test(binDir)) readOnly.push(binDir);
    if (decision.effectiveExecPolicy === "readonly") {
      readOnly.push(...writable.filter((p) => !state.includes(p) && !temp.includes(p)));
      writable = [...state, ...temp];
    }
    const deny = [...x.policy.sandbox.deny_paths, path.dirname(path.dirname(this.o.agentDir))].map(
      (p) => realDir(expandHome(p, this.home)),
    );
    const plan: FsPlan = {
      home: realHome,
      writable: [...new Set(writable)],
      readOnly: [...new Set(readOnly)],
      readOnlyFiles: HARMLESS_DOTFILES.map((f) => path.join(realHome, f)).filter((f) =>
        fs.existsSync(f),
      ),
      deny: [...new Set(deny)],
    };
    x.grants?.check([...plan.writable, ...plan.readOnly]);
    const hidden = hiddenProgram(plan.deny, fs.realpathSync(x.resolvedBin));
    if (hidden)
      throw new Error(
        `the AI's app cannot be started: Baoboo keeps every run out of the folder it is in (Baoboo's own data folder or a protected one); install or point to it elsewhere. Folder: ${hidden}. The AI's app is at ${x.resolvedBin}`,
      );
    const [cmd, argv] = x.runTemp
      ? [
          "/usr/bin/env",
          [...Object.entries(x.runTemp.env).map(([k, v]) => `${k}=${v}`), command, ...args],
        ]
      : [command, args];
    if (decision.sandbox === "seatbelt")
      return {
        command: "/usr/bin/sandbox-exec",
        args: seatbeltArgv(
          plan,
          cmd,
          argv,
          x.othersRun
            ? othersSeatbelt({
                keep: runKeepPaths(plan, fs.realpathSync(x.resolvedBin)),
                runFolders: [...plan.writable, ...plan.readOnly],
                program: x.resolvedBin,
                PATH: this.env.PATH,
                ...(this.o.ownedRoots ? { owned: this.o.ownedRoots } : {}),
              })
            : {},
        ),
      };
    const maskDirs = ["/home", "/root", "/mnt", "/media"].filter((d) => fs.existsSync(d));
    return { command: "bwrap", args: bwrapArgv({ ...plan, maskDirs }, cmd, argv) };
  }

  protected spawn(o: RunOptions): RunHandle {
    return (this.o.start ?? startProcess)({ killGraceMs: this.o.killGraceMs, ...o });
  }
}

export function ownerSideEnd(
  mapped: { outcome?: WakeDoneOutcome; error?: string },
  verdict: { status: RunStatus; outcome?: WakeDoneOutcome; error?: string },
): { status: RunStatus; outcome?: WakeDoneOutcome; error?: string } {
  if (
    mapped.outcome !== "error" &&
    mapped.outcome !== "replied" &&
    verdict.status.kind === "failed" &&
    verdict.status.reason === "empty_result"
  )
    return {
      status: verdict.status,
      outcome: "error",
      ...(verdict.error !== undefined ? { error: verdict.error } : {}),
    };
  const status =
    mapped.outcome === "error"
      ? verdict.status.kind === "failed"
        ? verdict.status
        : failed("host_error", mapped.error)
      : runStatus("done", mapped.outcome === "replied" ? "replied" : "no_reply");
  return { status, ...(mapped.outcome !== undefined ? { outcome: mapped.outcome } : {}) };
}
