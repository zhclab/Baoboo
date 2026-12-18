// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { BOUND_ELSEWHERE_REASON, boundForSomeoneElse } from "../core/bound-claim.js";
import { releaseOrKeep } from "../session-bind/pending-posts.js";
import { chainStopHere } from "../core/chain-guard.js";
import { programIdentity } from "../core/program-identity.js";
import { hardLinkDenies } from "../tasks/hard-links.js";
import { ASK_DENY_READS } from "../session-bind/secret-files.js";
import {
  isPinnedOwnersOwn,
  scheduleOwnerTrigger,
  judgedAs,
  listAdmitsRun,
  mayRunForSender,
  pinnedOwnerOf,
} from "../core/peer-admission.js";
import { actionAllowed, admitUnderLock } from "../session-bind/grants-gate.js";
import { claudeConfigDir, sessionClaudeEnv } from "../core/host-config.js";
import { stashFriendRun } from "../tasks/host-facts.js";
import { hostContext, onPath as binOnPath } from "../core/host-paths.js";
import { resolveClaudeProgram } from "../commands/claude-bin.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { legacyCliHomesRoot } from "../core/host-paths.js";
import path from "node:path";
import type { WakePolicy } from "@baoboo/protocol";
import type { AgentConfig, HeadlessCli } from "../core/config.js";
import {
  aiAreaOfRuntime,
  areaProblem,
  cliFor,
  cliHomeFor,
  ensureConversationPin,
  otherAiAreas,
  oldWorkspaceWholeOf,
  claudeProgram,
} from "../core/config.js";
import type { KillSwitch } from "../core/kill.js";
import type { LiveStats } from "../core/live-stats.js";
import { compilePersona } from "../core/persona-compile.js";
import type { RunMeter, UsageReporter } from "../core/usage-reporter.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { expandHome } from "../core/paths.js";
import { errorMessage } from "../core/util.js";
import { relayOriginUnknown, WakeTracker, type WakeExecutor } from "../core/wakes.js";
import { isOwnUseOnly } from "../core/linux-limit.js";
import type { Message, Wake } from "@baoboo/protocol";
import type { ClaimP1 } from "../core/p1-wake.js";
import { SeenCollector, type AgentRuntime } from "../mcp/runtime.js";
import { isInside, realpathOrNearest } from "../mcp/files.js";
import {
  pinArea,
  pinnedProject,
  pinRoots,
  pinsHold,
  samePath,
  type AreaPins,
  type PinnedRoot,
} from "../core/path-identity.js";
import { makeApprove } from "./approve.js";
import { QuietWatch } from "./quiet.js";
import { clearRunGroup, recordRunGroup, sweepLeftoverRuns } from "./run-ledger.js";
import { GrantFence, GrantFenceError } from "../core/grant-fence.js";
import { markVerifiedOwnerBlock } from "../mcp/origin.js";
import { OWNER_TURN_SYSTEM_PROMPT } from "../session-bind/envelope.js";
import { buildWakeContext, handBack, loadMessage, loadMessageChecked } from "./context.js";
import { KILL_FORCE_MS, reportRunStats, usageStatus } from "./lifecycle.js";
import {
  buildClaudeArgs,
  claudeChildEnv,
  isMissingSession,
  parseClaudeOutput,
} from "./claude-cli.js";
import {
  MCP_TOKEN_ENV,
  buildCodexArgs,
  confinedEnv,
  parseCodexOutput,
  prepareCodexHome,
  userCodexHome,
} from "./codex-cli.js";
import type { ParsedRun, WakeRunResult } from "./cli-types.js";
import type { McpHost } from "./mcp-host.js";
import {
  runBoundMs,
  startProcess,
  type RunHandle,
  type RunOptions,
  type RunResult,
} from "./proc.js";
import { mapOutcome } from "./result.js";
import { ensureAiTempFolder, makeRunTemp, type RunTemp } from "./run-temp.js";
import { apiStatusSink } from "../status/sink.js";
import { rememberLiveStatus } from "../status/local.js";
import { queueClearedAt } from "../session-bind/queue-clear.js";
import { waitingPlaceLine } from "@baoboo/protocol";
import type { StatusReport, StatusSink } from "../status/types.js";
import { failed, keyLoginInEnv, runStatus, toWire, type RunStatus } from "../status/lifecycle.js";
import { claudeMapper, codexMapper } from "../status/mappers/hosts.js";
import { finalStatus } from "../status/mappers/final.js";
import { cutShortStatus } from "../status/cut-short.js";
import {
  blockingHostFailure,
  pausedHost,
  clearHostFailure,
  mayHaveHostRecord,
  recordHostFailure,
  type HostLane,
} from "../status/host-health.js";
import { ownerLine } from "../status/host-failure.js";
import { fingerprintForHost } from "../status/host-fingerprint.js";
import { ownerRunMsOf } from "../tasks/owner-limits.js";
import { unblockIfSignedIn } from "../status/signin-check.js";
import { isHostFailureReason } from "@baoboo/protocol";
import type { Store } from "../core/store.js";
import { feedAll } from "../status/mappers/types.js";
import { classifyErrorText, failureSentence } from "../status/markers.js";
import {
  checkCliArgs,
  decideConfinement,
  pinnedOwnerPolicy,
  othersKeepExec,
  othersSeatbelt,
  othersReadClosed,
  othersClosedPlaces,
  runKeepPaths,
  allowedExtraReads,
  folderHoldMs,
  lockFolder,
  unsafeRunFolder,
  askerOf,
  sessionKey,
  wholeRootBoundary,
  nestedRunFolders,
  CLOSED_PLACE_IN_PROJECT,
  boundaryRefusalReason,
  ruleSafePath,
  recordHandled,
  shouldContinue,
  runFileScope,
  type RunOrigin,
} from "../adapters/policy.js";
import { mayHandOff, reportHandOff, wasHandedOff } from "../core/wake-report.js";
import { withoutAutoMemory } from "../core/friend-memory.js";
import { fileRecorder, senderOf } from "./touched-files.js";
import { runNoticeScope } from "../mcp/scope.js";
import { ownerWakeChatFor } from "../mcp/send-scope.js";
import { OTHERS_RUN_ENV } from "../mcp/others-run.js";
import {
  HARMLESS_DOTFILES,
  bwrapArgv,
  chooseSandbox,
  seatbeltArgv,
  type ExecPolicy,
  type FsPlan,
  hiddenProgram,
  type SandboxAvailability,
  CLAUDE_SETTINGS_MAX_BYTES,
  SettingsTooLarge,
  settingsTooLargeReason,
} from "./sandbox.js";

export interface HeadlessOptions {
  agent: AgentConfig;
  runtime: AgentRuntime;
  host: McpHost;
  agentDir: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  avail?: SandboxAvailability;
  timeoutMs?: number;
  killGraceMs?: number;
  quietNoticeMs?: number;
  quietStopMs?: number;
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

export interface BoundRunExt {
  claimed: ClaimP1;
  resume: {
    sessionId: string;
    workdir: string;
    workdirPin?: PinnedRoot;
    preamble: string;
    finalize?: () => Promise<boolean>;
    finalEnd?: () => "owner_review" | "error" | "suppressed" | undefined;
    readOnly?: boolean;
    report?: (r: StatusReport) => void;
    ownerTurn?: {
      permissionMode: string;
      tag?: string;
      unmarkedPreamble?: string;
      files: string[];
      allowsAnswer: (a: {
        requestId: string;
        decision: string;
        signature: unknown;
        askedAt: number;
        action: { toolName: string; inputJson: string; cwd: string | null };
      }) => boolean;
    };
    hostDir?: string;
  };
}

export function detectSandboxAvailability(
  env: NodeJS.ProcessEnv = process.env,
): SandboxAvailability {
  const onPath = (bin: string): boolean => binOnPath(bin, env);
  return {
    platform: process.platform,
    seatbelt: process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec"),
    bwrap: process.platform === "linux" && onPath("bwrap"),
  };
}

function resolveBin(bin: string, env: NodeJS.ProcessEnv): string | undefined {
  return resolveClaudeProgram(bin, env);
}

const realDir = (p: string): string => realpathOrNearest(path.resolve(p));

const PERMISSION_WAIT_MS = 60 * 60_000;

export const CODEX_OWNER_ONLY =
  "This AI runs on Codex, which can't answer other people safely yet. Only its owner can use it for now. Ask another AI if you need an answer.";

export const NESTED_RUN_FOLDERS =
  "not started: this AI's working folder holds the folder of this chat, so its other chats would be open to this one. Set the AI's working folder to a project folder outside its Baoboo folder";

const RUN_MARK = "run_started:";
const RUN_MARK_KEEP_MS = 3 * 24 * 3_600_000;
export function markRunStarted(
  store: { setKv(k: string, v: string): void },
  messageId: string,
  wakeId: string,
): void {
  store.setKv(RUN_MARK + messageId, `${Date.now()}:${wakeId}`);
}
const NO_WORK_REASONS: readonly string[] = ["usage_exhausted", "signed_out", "provider_down"];
export function clearRunMark(
  store: { setKv(k: string, v: string): void },
  messageId: string,
): void {
  store.setKv(RUN_MARK + messageId, "");
}
export function endRunMark(
  store: { setKv(k: string, v: string): void },
  messageId: string,
  reason: string | undefined,
): void {
  if (reason !== undefined && NO_WORK_REASONS.includes(reason))
    store.setKv(RUN_MARK + messageId, "");
}
export function runStartedFor(
  store: { getKv(k: string): string | undefined },
  messageId: string,
  wakeId: string,
  attempt: number,
  now = Date.now(),
): boolean {
  const raw = store.getKv(RUN_MARK + messageId);
  if (!raw) return false;
  const [at, id] = [Number(raw.split(":")[0]), raw.slice(raw.indexOf(":") + 1)];
  if (!Number.isFinite(at) || at <= 0 || now - at >= RUN_MARK_KEEP_MS) return false;
  return attempt > 1 || id === wakeId;
}

export class HeadlessWakeExecutor implements WakeExecutor {
  readonly tier = 2;
  readonly cli: HeadlessCli;
  private readonly log: Logger;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly seen = new Set<string>();
  private readonly running = new Map<
    string,
    { handle: RunHandle; cancelled: boolean; killed: boolean; tracker: WakeTracker }
  >();
  private readonly home: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly avail: SandboxAvailability;

  constructor(private readonly o: HeadlessOptions) {
    this.cli = cliFor(o.agent);
    this.log = o.log ?? o.runtime.log ?? nullLogger;
    this.home = o.home ?? hostContext().home;
    this.env = o.env ?? process.env;
    this.avail = o.avail ?? detectSandboxAvailability(this.env);
    o.kill?.on("killed", () => this.killAll());
    try {
      sweepLeftoverRuns(o.agentDir, this.log);
    } catch (e) {
      this.log.warn("looking for runs an earlier program left behind failed", {
        error: errorMessage(e),
      });
    }
  }

  execute(wake: Wake, ext?: BoundRunExt): Promise<WakeRunResult | undefined> {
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
      .then(() => this.runOne(wake, ext))
      .catch((e: unknown) => {
        this.log.error("headless wake crashed", { wake_id: wake.id, error: errorMessage(e) });
        return undefined;
      })
      .finally(() => {
        if (this.chains.get(key) === next) this.chains.delete(key);
        if (!wasHandedOff(this.o.runtime.store, wake.id)) this.seen.delete(wake.id);
        if (this.seen.size > 1000) this.seen.clear();
      });
    this.chains.set(key, next);
    return next;
  }

  cancel(wakeId: string): void {
    const r = this.running.get(wakeId);
    if (!r) return;
    r.cancelled = true;
    r.tracker.cancel(wakeId);
    r.handle.cancel();
  }

  killAll(): void {
    for (const [id, r] of this.running) {
      r.killed = true;
      r.cancelled = true;
      r.tracker.cancel(id);
      r.handle.cancel(KILL_FORCE_MS);
    }
  }

  stop(): void {
    for (const [id, r] of [...this.running]) {
      void r.tracker.releaseAll("shutting_down");
      r.cancelled = true;
      r.handle.cancel();
      void id;
    }
  }

  private async runOne(wake: Wake, ext?: BoundRunExt): Promise<WakeRunResult | undefined> {
    const { runtime: rt, agent } = this.o;
    await this.o.host.start();
    const tracker = new WakeTracker(rt.api, {
      driver: this.cli === "codex" ? "codex" : "claude-code",
      tier: 2,
      deferDone: true,
      renewEveryMs: this.o.renewEveryMs,
      onLost: (id) => {
        this.log.warn("lease lost; stopping the run", { wake_id: id });
        this.cancel(id);
      },
      log: this.log,
      ...(ext
        ? {}
        : {
            status: {
              sink: this.o.statusSink ?? apiStatusSink(rt),
              remember: rememberLiveStatus(rt.store),
              store: rt.store,
            },
          }),
    });
    const hostKey = this.cli === "codex" ? "codex" : "claude-code";
    let fp: string | undefined;
    const fingerprint = (): string => (fp ??= this.hostFingerprint());
    const preBin = resolveBin(this.binary(), this.env);
    const found = mayHaveHostRecord(rt.store, hostKey)
      ? blockingHostFailure(rt.store, hostKey, fingerprint())
      : undefined;
    const pauseSeen = !!pausedHost(rt.store, hostKey);
    const blocked = found
      ? await unblockIfSignedIn(
          rt.store,
          found,
          preBin,
          this.cli === "claude"
            ? sessionClaudeEnv(this.env, ext?.resume.hostDir, this.home)
            : this.env,
        )
      : undefined;
    const missingBin = !preBin;
    const claimed = ext
      ? tracker.adopt(ext.claimed)
      : await tracker.claim(wake, { holdStart: !!blocked || missingBin || pauseSeen });
    if (!claimed) return undefined;
    const w = claimed.wake;
    const lifecycle = claimed.lifecycle;
    let lastLive: RunStatus | undefined;
    const progress = (st: RunStatus): void => {
      if (!(st.kind === "working" && st.reason === "quiet_run")) lastLive = st;
      if (ext?.resume.report) {
        const r = toWire(st.kind === "started" ? runStatus("working") : st);
        if (r) ext.resume.report(r);
      } else lifecycle?.update(st);
    };
    if (ext) progress(runStatus("working"));
    const origin: RunOrigin = "remote";
    let policy = claimed.claim.policy;
    const result: WakeRunResult = {
      wakeId: w.id,
      conversationId: w.conversation_id,
      cli: this.cli,
      sandbox: "none",
      effectiveExecPolicy: policy.exec_policy,
    };
    if (!ext && boundForSomeoneElse(claimed.claim)) {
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
    let meterRef: RunMeter | undefined;
    let wasKilled = false;
    const quiet = new QuietWatch({
      ...(this.o.quietNoticeMs !== undefined ? { noticeMs: this.o.quietNoticeMs } : {}),
      ...(this.o.quietStopMs !== undefined ? { stopMs: this.o.quietStopMs } : {}),
    });
    let quietStopped = false;
    let personaApplied: number | undefined;
    let releaseFolder: (() => void) | undefined;
    let runTemp: RunTemp | undefined;
    let stashTranscript: (() => void) | undefined;
    let runWindow: { endsAt: number; limitMs: number } | undefined;
    let runSender: ReturnType<typeof senderOf>;
    let noteFile: ReturnType<typeof fileRecorder> | undefined;
    try {
      const schedule = w.reason === "schedule" ? w.schedule : undefined;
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
      const ownerProof = trigger ?? scheduleOwnerTrigger(w);
      const chainStopped =
        trigger &&
        chainStopHere({
          aiId: agent.actor_id,
          wake: w,
          trigger,
          conversationType: rt.store.getConversation(w.conversation_id)?.type,
        });
      if (chainStopped) {
        this.log.warn("not started: the chain rule stops an AI's @all here", {
          wake_id: w.id,
          rule: chainStopped,
        });
        result.outcome = "no_reply";
        await tracker.finish(w.id, "no_reply");
        return result;
      }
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

      if (trigger && !ext) {
        const listed = listAdmitsRun({
          pinnedOwner: pinnedOwnerOf(rt.store),
          allowed: rt.allowedList,
          sender: { id: trigger.sender.id, type: trigger.sender.type },
          originHumanId: (claimed.claim as { origin_human_id?: string }).origin_human_id,
        });
        if (!listed.ok) {
          this.log.warn("not started: the sender is not on this AI's list on this computer", {
            wake_id: w.id,
            why: listed.why,
          });
          result.outcome = "no_reply";
          await tracker.finish(w.id, "no_reply");
          return result;
        }
      }

      const othersRun = !isPinnedOwnersOwn(
        pinnedOwnerOf(rt.store),
        ownerProof,
      );
      if (othersRun && this.cli === "codex") {
        const st = isOwnUseOnly(this.avail.platform)
          ? failed(relayOriginUnknown(claimed.claim) ? "relay_origin_unknown" : "own_use_only")
          : failed("needs_owner_permission", CODEX_OWNER_ONLY);
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: a Codex run for someone other than the owner", {
          wake_id: w.id,
        });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      runSender = senderOf(trigger, othersRun);
      const pinned = pinnedOwnerPolicy(policy, !othersRun, { keepExec: othersKeepExec(!!ext) });
      if (pinned !== policy) {
        policy = pinned;
        claimed.claim = { ...claimed.claim, policy };
        result.effectiveExecPolicy = policy.exec_policy;
      }

      const conv0 = rt.store.getConversation(w.conversation_id);
      const gateInput = trigger
        ? {
            sender: {
              id: trigger.sender.id,
              type: judgedAs(trigger.sender.type) as "agent" | "human",
            },
            ...((claimed.claim as { origin_human_id?: string }).origin_human_id
              ? { origin_human_id: (claimed.claim as { origin_human_id?: string }).origin_human_id }
              : {}),
            conversation_id: w.conversation_id,
            conversation_type: (conv0?.type === "dm" ? "dm" : "group") as "dm" | "group",
          }
        : undefined;
      const confinement = decideConfinement({
        serverConfine: policy.sandbox.confine_to_workdir,
        relation: policy.sender_relation,
        platform: this.avail.platform,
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
      const decision = chooseSandbox({
        cli: this.cli,
        confine,
        execPolicy: ext?.resume.readOnly
          ? "readonly"
          : policy.exec_policy === "unknown"
            ? "confirm"
            : policy.exec_policy,
        avail: this.avail,
      });
      result.sandbox = decision.kind;
      result.effectiveExecPolicy = decision.effectiveExecPolicy;
      if (decision.degraded) result.degraded = decision.degraded;
      if (decision.refuse) {
        result.outcome = "error";
        result.error = decision.refuse;
        await tracker.finish(w.id, "error", decision.refuse);
        return result;
      }
      const refusal =
        confine &&
        !confinement.legacy &&
        checkCliArgs(agent.cli_args ?? [], { confined: true, extra: [] })
          ? failed("run_options_refused")
          : undefined;
      if (refusal) {
        result.outcome = "error";
        result.error = refusal.detail;
        result.status = refusal;
        this.log.warn("not started: its run cannot be confined as configured", {
          wake_id: w.id,
          reason: refusal.reason,
          arg: checkCliArgs(agent.cli_args ?? [], { confined: true, extra: [] }),
        });
        await tracker.finish(w.id, "error", refusal.detail, {}, refusal);
        return result;
      }
      let execPolicy: ExecPolicy = ext?.resume.readOnly ? "readonly" : decision.effectiveExecPolicy;
      if (othersRun && !othersKeepExec(!!ext)) execPolicy = "readonly";
      if (execPolicy === "readonly") result.effectiveExecPolicy = "readonly";
      if (this.cli === "codex" && execPolicy === "confirm") {
        execPolicy = "readonly";
        result.degraded = [
          result.degraded,
          "Codex exec cannot ask the owner: ran read-only instead of confirm",
        ]
          .filter(Boolean)
          .join("; ");
        result.effectiveExecPolicy = "readonly";
      }

      const paused = othersRun
        ? pausedHost(rt.store, hostKey, Date.now(), { take: true })
        : undefined;
      if (pauseSeen && !paused && !blocked && !missingBin) lifecycle?.started();
      const stopped = blocked ?? paused;
      if (stopped) {
        const st = failed(stopped.reason);
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: the AI's app failed earlier for a cause that needs the owner", {
          wake_id: w.id,
          reason: stopped.reason,
          since: new Date(stopped.at).toISOString(),
        });
        if (ext) progress(st);
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }

      if (
        !ext &&
        !w.resend_of &&
        w.message_id &&
        runStartedFor(rt.store, w.message_id, w.id, w.attempt)
      ) {
        const st = failed("host_stopped");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn(
          "not started again: the first try of this message already started the AI's app",
          {
            wake_id: w.id,
            attempt: w.attempt,
          },
        );
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }

      const startFailed = async (
        reason: "no_work_folder" | "not_started",
        step: string,
        e: unknown,
      ): Promise<WakeRunResult> => {
        const st = failed(reason);
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: a file or folder it needs could not be written", {
          wake_id: w.id,
          step,
          error: errorMessage(e),
        });
        if (ext) progress(st);
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      };
      let sessionDir: string;
      let workdir: string;
      let realWork: string;
      let runPins: PinnedRoot[];
      let areaPins: AreaPins;
      const resumeAt = ext ? pinnedProject(ext.resume.workdirPin) : undefined;
      try {
        const sessionPin = this.sessionDir(w.conversation_id, policy);
        sessionDir = sessionPin.path;
        if (ext) {
          workdir = resumeAt ?? "";
          realWork = resumeAt ?? "";
          runPins = resumeAt ? [ext.resume.workdirPin!, sessionPin] : [sessionPin];
        } else if (agent.workdir) {
          workdir = realDir(expandHome(agent.workdir, this.home));
          fs.mkdirSync(workdir, { recursive: true, mode: 0o700 });
          realWork = realDir(workdir);
          runPins = [...pinRoots([realWork]), sessionPin];
        } else {
          workdir = sessionDir;
          realWork = sessionPin.anchor!.real!;
          runPins = [sessionPin, sessionPin];
        }
        areaPins = pinArea(aiAreaOfRuntime(this.o.runtime));
      } catch (e) {
        return await startFailed("no_work_folder", "work folder", e);
      }
      const folderMoved = async (why: string): Promise<WakeRunResult> => {
        const st = failed("project_gone");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: its working folder changed after it was checked", {
          wake_id: w.id,
          why,
        });
        meter?.finish({ status: "error" });
        if (ext) progress(st);
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      };
      if (ext) {
        const pin = ext.resume.workdirPin;
        if (
          resumeAt === undefined ||
          !pin?.anchor?.real ||
          pinsHold([pin]) ||
          !samePath(realWork, pin.anchor.real)
        )
          return await folderMoved("not the project folder recorded with the delivery");
      }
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
      const mainShape = this.avail.platform !== "darwin";
      if (confine && !confinement.legacy && decision.kind !== "none") {
        runTemp = makeRunTemp(this.o.runtime.handle);
        for (const area of otherAiAreas(
          path.dirname(path.dirname(this.o.agentDir)),
          this.o.runtime.workspacesDir,
          this.o.runtime.handle,
        ))
          ensureAiTempFolder(path.basename(area));
      }
      const oldWhole = oldWorkspaceWholeOf(
        path.dirname(path.dirname(this.o.agentDir)),
        realDir(this.home),
      );
      const ownedPlaces = othersRun
        ? othersClosedPlaces(this.o.ownedRoots ? { owned: this.o.ownedRoots } : {}).owned
        : [];
      const closedRunFolders = [
        ...new Set([realWork, sessionDir, ...(runTemp ? [runTemp.dir] : [])]),
      ];
      const boundary: {
        deny: string[];
        closed: string[];
        reopen: string[];
        dropped: string[];
        refuse?: string | undefined;
        sources?: { owned: string[]; ownedPlaces: string[]; extra: Record<string, string[]> };
      } =
        mainShape || !confine || decision.kind !== "claude-builtin"
          ? {
              deny: [...policy.sandbox.deny_paths],
              closed: [] as string[],
              reopen: [] as string[],
              dropped: [] as string[],
              refuse: undefined,
            }
          : wholeRootBoundary({
              owned: ownedPlaces,
              holdFixed: othersRun,
              home: realDir(this.home),
              runFolders: closedRunFolders,
              list: (d) => fs.readdirSync(d),
              real: (p) => {
                try {
                  return fs.realpathSync(p);
                } catch {
                  return p;
                }
              },
              extra: [
                ...policy.sandbox.deny_paths.map((p) => realDir(expandHome(p, this.home))),
                ...otherAiAreas(
                  path.dirname(path.dirname(this.o.agentDir)),
                  realDir(this.o.runtime.workspacesDir),
                  this.o.runtime.handle,
                ),
                ...oldWhole.fixed,
              ],
              wholes: [oldWhole.root],
            });
      if (!boundary.refuse && !(mainShape || !confine || decision.kind !== "claude-builtin")) {
        const nested = nestedRunFolders(closedRunFolders);
        if (nested) boundary.refuse = `${NESTED_RUN_FOLDERS} (${nested[0]} holds ${nested[1]})`;
      }
      if (
        !oldWhole.complete &&
        !boundary.refuse &&
        !(mainShape || !confine || decision.kind !== "claude-builtin")
      )
        boundary.refuse = "the AIs' work folder cannot be listed";
      if (boundary.dropped.length > 0)
        this.log.warn("deny entries from the server that cover the run folder were ignored", {
          wake_id: w.id,
          paths: boundary.dropped.join(", "),
        });
      if (othersRun && this.cli === "claude" && !boundary.refuse)
        for (const root of [...new Set([realWork, sessionDir])]) {
          const l = hardLinkDenies(root);
          if (!l.ok) {
            boundary.refuse = `the files it could read cannot all be checked (${l.detail})`;
            break;
          }
          boundary.deny.push(...l.deny, ...l.denyDirs);
        }
      const unsafeName = [...boundary.deny, ...boundary.closed].find((p) => !ruleSafePath(p));
      const incomplete = unsafeName ? `a name a rule cannot carry: ${unsafeName}` : undefined;
      if (!boundary.refuse && incomplete) boundary.refuse = incomplete;
      if (boundary.refuse) {
        const st = failed(boundaryRefusalReason(boundary.refuse));
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn(
          boundary.refuse.startsWith(NESTED_RUN_FOLDERS)
            ? NESTED_RUN_FOLDERS
            : boundary.refuse.startsWith(CLOSED_PLACE_IN_PROJECT)
              ? CLOSED_PLACE_IN_PROJECT
              : "not started: the read boundary would cover the run folder",
          { wake_id: w.id, why: boundary.refuse },
        );
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }

      const bin = this.binary();
      const resolvedBin = resolveBin(bin, this.env);
      if (!resolvedBin) {
        const st = failed("host_missing");
        result.outcome = "error";
        result.error = st.detail;
        result.status = st;
        this.log.warn("not started: the AI's app is not installed", { wake_id: w.id, bin });
        recordHostFailure(rt.store, {
          host: hostKey,
          reason: "host_missing",
          lane: ext ? "fork" : "headless",
          at: Date.now(),
        });
        if (ext) progress(st);
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }

      let measuredProgram: string | undefined;
      if (othersRun && rt.othersMeasured?.forProgram) {
        const ident = programIdentity(resolvedBin);
        const ok =
          ident !== undefined &&
          (await rt.othersMeasured.forProgram(resolvedBin).catch(() => false));
        if (!ok || programIdentity(resolvedBin) !== ident) {
          this.log.warn("not started: the AI's app that would start is not the measured one", {
            wake_id: w.id,
          });
          await rt.api
            .request("POST", `/v1/wakes/${w.id}/status`, {
              body: { v: 1, phase: "unreachable", reason: "host_unchecked" },
              maxRetries: 1,
            })
            .catch(() => undefined);
          result.outcome = "no_reply";
          await tracker.finish(w.id, "no_reply");
          return result;
        }
        measuredProgram = ident;
      }

      const noTranscript = this.cli === "claude" && !ext && realWork !== realDir(sessionDir);
      let epoch0!: number;
      let built!: Awaited<ReturnType<typeof buildWakeContext>>;
      let prompt!: string;
      const planTurn = async (): Promise<string | undefined> => {
        epoch0 = rt.store.sessionEpoch(w.conversation_id);
        const mapping = rt.store.getSession(w.conversation_id);
        const conv1 = rt.store.getConversation(w.conversation_id);
        const follow =
          !ext &&
          mapping?.cli === this.cli &&
          (await shouldContinue({
            kv: rt.store,
            sessionId: mapping?.sessionId,
            conversationId: w.conversation_id,
            conversationType: conv1?.type === "dm" ? "dm" : "group",
            asker: askerOf(trigger, claimed.claim),
            legacyOwner: confinement.legacy,
            replyTo: trigger?.reply_to,
            load: (id) => loadMessage(rt, id, this.log, w.id),
          }));
        const prior = ext
          ? { conversationId: w.conversation_id, cli: this.cli, sessionId: ext.resume.sessionId }
          : follow && mapping && !noTranscript
            ? mapping
            : undefined;
        const persona = compilePersona(claimed.claim.persona, agent.persona_style ?? "on");
        personaApplied = persona.appliedVersion;
        built = await buildWakeContext(
          rt,
          agent,
          claimed.claim.context_hint,
          w,
          policy,
          trigger,
          {
            workdir: realWork,
            resumedSession: prior?.sessionId,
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
        const marked =
          ext?.resume.ownerTurn && trigger
            ? markVerifiedOwnerBlock(built.prompt, trigger.id, ext.resume.ownerTurn.tag)
            : built.prompt;
        const preamble =
          ext?.resume.ownerTurn &&
          marked === built.prompt &&
          ext.resume.ownerTurn.unmarkedPreamble !== undefined
            ? ext.resume.ownerTurn.unmarkedPreamble
            : ext?.resume.preamble;
        prompt = ext ? `${preamble}\n\n${marked}` : built.prompt;
        return prior?.sessionId;
      };
      const seen = new SeenCollector();

      const effectivePolicy: WakePolicy = { ...policy, exec_policy: execPolicy };
      if (pinsHold(runPins)) return await folderMoved("moved before the hand-off");
      const scope = runFileScope({
        confine,
        relation: policy.sender_relation,
        runRoots: runPins,
        fileRoots: rt.fileRoots,
      });
      const ownerWakeChat = othersRun ? undefined : await ownerWakeChatFor(rt, w.conversation_id);
      if (execPolicy === "allow")
        noteFile = fileRecorder(rt.store, w.id, realWork, scope.allowedRoots);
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
                readClosed: othersReadClosed(boundary.deny, policy.sandbox.deny_paths, this.home),
                ...(boundary.closed.length > 0
                  ? {
                      readClosedWhole: {
                        closed: boundary.closed,
                        open: [...closedRunFolders, ...boundary.reopen],
                      },
                    }
                  : {}),
              }
            : {}),
        },
        approve: makeApprove({
          holdQuiet: () => quiet.hold(),
          api: rt.api,
          store: rt.store,
          wakeId: w.id,
          conversationId: w.conversation_id,
          policy: effectivePolicy,
          home: this.home,
          allowedRoots: scope.allowedRoots,
          workdir: realWork,
          ...(realWork ? { cwd: realWork } : {}),
          ...(boundary.closed.length > 0
            ? { closedRoots: boundary.closed, reopened: [...closedRunFolders, ...boundary.reopen] }
            : {}),
          pollMs: this.o.permissionPollMs,
          timeoutMs: this.o.permissionTimeoutMs,
          runWindow: () => runWindow,
          ended: runEnded.signal,
          cancelled: () => this.running.get(w.id)?.cancelled === true,
          log: this.log,
          ...(ext?.resume.ownerTurn ? { ownerTurn: ext.resume.ownerTurn } : {}),
          ...(othersRun ? { othersRun: true } : {}),
        }),
      });
      const token = registration.token;
      try {
        const dir = path.join(this.o.agentDir, "runs", w.id);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        runDir = dir;
      } catch (e) {
        return await startFailed("no_work_folder", "run folder", e);
      }

      const wakeTimeoutMs = (agent.wake_timeout_minutes ?? 20) * 60_000;
      const ownerRunMs = othersRun
        ? ownerRunMsOf((policy as { limits?: unknown }).limits)
        : undefined;
      const timeoutMs =
        this.o.timeoutMs ??
        (ownerRunMs === undefined ? wakeTimeoutMs : Math.min(wakeTimeoutMs, ownerRunMs));
      const meter = this.o.usage?.meter({
        wakeId: w.id,
        driver: this.cli === "codex" ? "codex" : "claude-code",
        cli: this.cli,
      });
      meterRef = meter;
      this.o.liveStats?.report({ active_wake_id: w.id });
      let resumeId: string | undefined;
      let attempt = 0;
      let handedOff = false;
      let run: RunResult;
      let parsed: ParsedRun;
      let mapper = this.cli === "claude" ? claudeMapper() : codexMapper();
      let sessionUsed: string;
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
        meter?.finish({ status: "error" });
        await tracker.finish(w.id, "error", st.detail, {}, st);
        return result;
      }
      resumeId = await planTurn();
      let extraReads: string[];
      try {
        extraReads = allowedExtraReads(origin, agent.sandbox_extra_read, confinement.legacy, {
          expand: (p) => realDir(expandHome(p, this.home)),
          areaCheck: (p) => areaProblem(area, p),
        });
      } catch (e) {
        return await startFailed("not_started", "run files", e);
      }
      const grants = new GrantFence();
      for (;;) {
        attempt++;
        let inv: ReturnType<HeadlessWakeExecutor["invocation"]>;
        try {
          inv = this.invocation({
            ...(ext?.resume.hostDir ? { hostDir: ext.resume.hostDir } : {}),
            resumeId,
            token,
            runDir,
            workdir: realWork,
            sessionDir,
            ...(runTemp ? { runTemp } : {}),
            confine,
            execPolicy,
            decisionKind: decision.kind,
            othersRun,
            policy,
            resolvedBin,
            ...(measuredProgram ? { measuredProgram } : {}),
            prompt,
            origin,
            legacy: confinement.legacy,
            noPersistence: noTranscript,
            extraReads,
            grants,
            denyPaths: boundary.deny,
            ...(othersRun ? { extraDenyRules: ASK_DENY_READS, askSearchTools: true } : {}),
            closedRoots: boundary.closed,
            reopen: boundary.reopen,
            mainShape,
            ...(ext?.resume.ownerTurn
              ? { ownerTurnMode: ext.resume.ownerTurn.permissionMode }
              : {}),
          });
        } catch (e) {
          if (e instanceof GrantFenceError) return await folderMoved(e.message);
          if (e instanceof SettingsTooLarge) {
            const st = failed("not_started");
            result.outcome = "error";
            result.error = st.detail;
            result.status = st;
            const src0 = boundary.sources;
            const serverIn0 = new Set(
              policy.sandbox.deny_paths.map((p) => realDir(expandHome(p, this.home))),
            );
            this.log.warn(
              settingsTooLargeReason(
                e.bytes,
                ((): Record<"server" | "owned" | "local", string[]> => {
                  const src = src0;
                  const serverIn = serverIn0;
                  const server = new Set(
                    src
                      ? Object.entries(src.extra).flatMap(([from, out]) =>
                          serverIn.has(from) ? out : [],
                        )
                      : boundary.deny,
                  );
                  const owned = new Set(src?.owned ?? []);
                  const all = [...boundary.deny, ...boundary.closed, ...boundary.reopen];
                  return {
                    server: [...server],
                    owned: [...owned],
                    local: all.filter((d) => !server.has(d) && !owned.has(d)),
                  };
                })(),
                src0
                  ? {
                      server: Object.entries(src0.extra).filter(
                        ([from, out]) => out.length > 0 && serverIn0.has(from),
                      ).length,
                      owned: src0.ownedPlaces.length,
                    }
                  : {},
              ),
              { wake_id: w.id, bytes: e.bytes, limit: CLAUDE_SETTINGS_MAX_BYTES },
            );
            if (ext) progress(st);
            await tracker.finish(w.id, "error", st.detail, {}, st);
            return result;
          }
          return await startFailed("not_started", "run files", e);
        }
        sessionUsed = inv.sessionId;
        if (this.cli === "claude" && !ext) {
          const dir = claudeConfigDir(inv.env, this.home);
          const id = inv.sessionId;
          const cwd = realWork;
          stashTranscript = () => {
            if (!stashFriendRun(dir, id, cwd))
              this.log.warn(
                "a run's conversation could not be moved out of the project folder's history",
                {
                  wake_id: w.id,
                },
              );
          };
        }
        {
          const g = gateInput
            ? await (async () => {
                const admit = () =>
                  admitUnderLock(rt.grantStore, rt.store, w.id, {
                    ...gateInput,
                    project_dir: realWork,
                  });
                return rt.grantStore ? rt.grantStore.whenLocked(admit) : admit();
              })()
            : actionAllowed(rt.grantStore, rt.store, undefined);
          if (!g.allowed) {
            this.log.warn("not started: no co-drive grant for it on this computer", {
              wake_id: w.id,
              why: g.why,
            });
            result.outcome = "no_reply";
            meter?.finish({ status: "killed" });
            await tracker.finish(w.id, "no_reply");
            return result;
          }
        }
        if (this.o.kill?.killed) {
          result.cancelled = true;
          tracker.cancel(w.id);
          meter?.finish({ status: "killed" });
          return result;
        }
        if (!handedOff) {
          const h = await reportHandOff(rt, w.id, "headless", this.log);
          if (!mayHandOff(h)) {
            result.cancelled = true;
            result.handOffRefused = h as NonNullable<WakeRunResult["handOffRefused"]>;
            tracker.cancel(w.id);
            meter?.finish({ status: "killed" });
            return result;
          }
          handedOff = true;
        }
        fingerprint();
        if (attempt === 1) meter?.start();
        mapper = this.cli === "claude" ? claudeMapper(inv.sessionId) : codexMapper();
        const m = mapper;
        const scope = (claimed.claim as { notice_scope?: string }).notice_scope;
        if (scope) inv.env.BAOBOO_NOTICE_SCOPE = scope;
        if (othersRun) inv.env[OTHERS_RUN_ENV] = "1";
        if (pinsHold(runPins)) return await folderMoved("moved before the launch");
        try {
          grants.holds();
        } catch (e) {
          return await folderMoved((e as Error).message);
        }
        runWindow = { endsAt: Date.now() + timeoutMs, limitMs: timeoutMs };
        const handle = (this.o.start ?? startProcess)({
          command: inv.command,
          args: inv.args,
          env: inv.env,
          cwd: realWork,
          stdin: prompt,
          timeoutMs,
          killGraceMs: this.o.killGraceMs,
          onLine: (stream, line) => {
            quiet.touch();
            if (stream !== "stdout") return;
            noteFile?.(line);
            const st = m.line(line);
            if (st) progress(st);
          },
          waitForTree: !confinement.legacy,
          onLeaderExit: () =>
            progress(
              tracker.recordedOutcome(w.id) === "replied"
                ? runStatus("working", "replied_finishing")
                : runStatus("working", "background"),
            ),
        });
        if (w.message_id) markRunStarted(rt.store, w.message_id, w.id);
        this.running.set(w.id, { handle, cancelled: false, killed: false, tracker });
        if (runDir) recordRunGroup(runDir, handle.pid, w.id);
        quiet.start({
          onNotice: () => {
            this.log.warn("the app has printed nothing for a while", { wake_id: w.id });
            progress(runStatus("working", "quiet_run"));
          },
          onResume: () => progress(lastLive ?? runStatus("working")),
          onStop: (ms) => {
            this.log.warn("the app printed nothing for too long; its run is being ended", {
              wake_id: w.id,
              quiet_ms: ms,
            });
            quietStopped = true;
            handle.cancel();
          },
        });
        try {
          run = await handle.result;
          if (run.spawnError !== undefined && w.message_id) clearRunMark(rt.store, w.message_id);
        } finally {
          quiet.stop();
          if (runDir) clearRunGroup(runDir);
        }
        if (run.abandoned)
          this.log.warn(
            "its process group could not be confirmed stopped; the run was ended anyway",
            {
              wake_id: w.id,
              pgid: handle.pid,
              members: run.abandonedMembers,
            },
          );
        const wasCancelled = this.running.get(w.id)?.cancelled ?? false;
        wasKilled = this.running.get(w.id)?.killed ?? false;
        this.running.delete(w.id);
        run.cancelled = (run.cancelled && !quietStopped) || wasCancelled;
        if (!m.sawOutput && run.stdout) feedAll(m, run.stdout);
        parsed =
          this.cli === "claude" ? parseClaudeOutput(run.stdout) : parseCodexOutput(run.stdout);
        if (
          attempt === 1 &&
          resumeId &&
          !ext &&
          !run.cancelled &&
          !quietStopped &&
          tracker.recordedOutcome(w.id) !== "replied" &&
          (parsed.failed || run.exitCode !== 0) &&
          (this.cli === "claude"
            ? isMissingSession(run.stdout, run.stderr)
            : /no (rollout|session|conversation)/i.test(run.stderr))
        ) {
          this.log.warn("session to resume is gone; starting a fresh one", { wake_id: w.id });
          rt.store.deleteSession(w.conversation_id);
          resumeId = await planTurn();
          continue;
        }
        break;
      }
      result.resumed = !!resumeId;

      const recorded = tracker.recordedOutcome(w.id);
      if (recorded === "replied") progress(runStatus("working", "replying"));
      const mapped = mapOutcome({
        exitCode: run.exitCode,
        timedOut: run.timedOut,
        cancelled: run.cancelled,
        spawnError: run.spawnError,
        parsed,
        recorded,
        cli: this.cli,
        timeoutMinutes: Math.round(timeoutMs / 60_000),
      });
      result.exitCode = run.exitCode;
      result.timedOut = run.timedOut;
      result.cancelled = run.cancelled;
      result.durationMs = run.durationMs;
      result.usage = parsed.usage;
      result.parsed = parsed;
      const verdict = finalStatus({
        ...(quietStopped && !run.timedOut ? { stoppedFor: "quiet_stop" as const } : {}),
        mapper,
        exitCode: run.exitCode,
        timedOut: run.timedOut,
        cancelled: run.cancelled,
        ...(run.spawnError !== undefined ? { spawnError: run.spawnError } : {}),
        ...(run.signal && !wasKilled && !run.timedOut && !run.cancelled
          ? { signal: run.signal }
          : {}),
        ...(run.stderr ? { stderr: run.stderr.slice(-4000) } : {}),
        ...(recorded ? { recorded } : {}),
        ...(tracker.replyFailure(w.id) !== undefined ? { replyFailed: true } : {}),
        treeAlive: run.leftover === true,
        ...(run.abandoned ? { abandoned: true } : {}),
        confined: confine,
        keyLogin: keyLoginInEnv(this.env, this.cli),
      });
      if (verdict.outcome === "error" && mapped.error)
        this.log.warn("headless run failed", {
          wake_id: w.id,
          status: `${verdict.status.kind}/${verdict.status.reason ?? ""}`,
          host_said: mapped.error.slice(0, 300),
        });
      this.noteHostHealth(
        rt.store,
        hostKey,
        verdict.cutShort ?? verdict.status,
        mapper.hostError?.() ?? ownerLine(run.stderr),
        fingerprint,
        ext ? "fork" : "headless",
      );
      if (w.message_id && verdict.status.kind === "failed")
        endRunMark(rt.store, w.message_id, verdict.status.reason ?? undefined);
      let endStatus = verdict.status;
      let fromHost = verdict.fromHost;
      if (confinement.legacy && !quietStopped) {
        if (mapped.outcome === "error" && parsed.error)
          mapped.error = failureSentence(classifyErrorText(parsed.error));
        else if (mapped.outcome === "error") {
          const c = classifyErrorText(run.stderr);
          if (c.phase === "provider_limit" || c.phase === "unreachable")
            mapped.error = failureSentence(c);
        }
        endStatus =
          mapped.outcome === "error"
            ? verdict.status.kind === "failed"
              ? verdict.status
              : failed("host_error", mapped.error)
            : runStatus("done", mapped.outcome === "replied" ? "replied" : "no_reply");
        fromHost = true;
      } else {
        mapped.outcome = verdict.outcome;
        if (verdict.outcome === "error") mapped.error = verdict.error;
        else delete mapped.error;
      }
      if (verdict.cutShort && mapped.outcome === "replied" && !confinement.legacy) {
        endStatus = cutShortStatus(verdict.cutShort);
        fromHost = true;
        this.log.warn("run failed after its reply", {
          wake_id: w.id,
          status: `${verdict.cutShort.kind}/${verdict.cutShort.reason ?? ""}`,
        });
      }
      result.outcome = mapped.outcome;
      result.error = mapped.error;
      result.status = endStatus;
      if (lifecycle)
        lifecycle.finish(endStatus, {
          fromHost,
          treeAlive: false,
          quiet: confinement.legacy && mapped.outcome === "error" && !parsed.error && !quietStopped,
        });
      else if (ext?.resume.report && verdict.status.kind === "failed") progress(verdict.status);
      else if (ext?.resume.report && verdict.cutShort && mapped.outcome === "replied")
        progress(cutShortStatus(verdict.cutShort));
      meter?.finish({
        status: usageStatus({
          killed: wasKilled,
          cancelled: run.cancelled,
          outcome: mapped.outcome,
        }),
        usage: parsed.usage,
        model: parsed.model,
      });
      void this.o.usage?.flush();
      reportRunStats(this.o.liveStats, parsed);
      const sid =
        parsed.sessionId ?? (this.cli === "claude" && run.exitCode === 0 ? sessionUsed : undefined);
      if (
        sid &&
        !run.cancelled &&
        !ext &&
        !noTranscript &&
        rt.store.sessionEpoch(w.conversation_id) === epoch0
      ) {
        result.sessionId = sid;
        rt.store.setSession({ conversationId: w.conversation_id, cli: this.cli, sessionId: sid });
        const hwm = seen.contiguousFrom(w.conversation_id, built.to);
        const prior = built.priorExtra;
        rt.store.markEditedShown(w.conversation_id, sid, built.editedShown);
        rt.store.setSeen(w.conversation_id, sid, hwm, [...prior, ...seen.all(w.conversation_id)]);
        recordHandled(
          rt.store,
          w.conversation_id,
          sid,
          [
            ...(trigger ? [trigger.seq] : []),
            ...seen.all(w.conversation_id).filter((q) => q > (trigger?.seq ?? Infinity)),
          ],
          sessionKey(askerOf(trigger, claimed.claim)),
        );
      }
      let finalOutcome = mapped.outcome;
      if (ext?.resume.finalize && finalOutcome === "no_reply") {
        try {
          if (await ext.resume.finalize()) finalOutcome = "replied";
          else if (ext.resume.finalEnd?.() === "error") {
            finalOutcome = "error";
            mapped.error = "could not confirm the reply was sent";
          }
        } catch (e) {
          this.log.warn("could not forward the resumed turn's answer", { error: errorMessage(e) });
        }
      }
      if (finalOutcome) result.outcome = finalOutcome;
      if (finalOutcome)
        await tracker.finish(
          w.id,
          finalOutcome,
          mapped.error,
          {
            ...(personaApplied !== undefined ? { persona_version_applied: personaApplied } : {}),
            ...(ext
              ? {
                  delivery:
                    mapped.outcome === "error" &&
                    (this.cli === "claude"
                      ? isMissingSession(run.stdout, run.stderr)
                      : /no (rollout|session|conversation)/i.test(run.stderr))
                      ? "stale"
                      : "resume",
                }
              : {}),
          },
          finalOutcome === "replied" ? runStatus("done", "replied") : endStatus,
        );
      this.log.debug("cli stderr", { wake_id: w.id, stderr_chars: run.stderr.length });
      return result;
    } finally {
      stashTranscript?.();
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
          cli: this.cli,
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
          filesComplete: noteFile?.complete() === true,
        });
      } catch (e) {
        this.log.warn("could not record the wake run", { error: errorMessage(e) });
      }
      this.log.info("headless wake finished", {
        wake_id: w.id,
        cli: this.cli,
        outcome: result.outcome ?? "none",
        status: result.status
          ? `${result.status.kind}${result.status.reason ? `/${result.status.reason}` : ""}`
          : "none",
        resumed: result.resumed ?? false,
        sandbox: result.sandbox,
        exec_policy: result.effectiveExecPolicy,
        duration_ms: result.durationMs,
        input_tokens: result.usage?.input_tokens,
        output_tokens: result.usage?.output_tokens,
        ...(result.degraded ? { degraded: result.degraded } : {}),
      });
    }
  }

  private binary(): string {
    return this.cli === "claude"
      ? claudeProgram(this.o.agent, this.env)
      : (this.o.agent.cli_bin ?? this.env.BAOBOO_CODEX_BIN ?? this.cli);
  }

  private sessionDir(conversationId: string, policy: WakePolicy): PinnedRoot {
    return ensureConversationPin(
      aiAreaOfRuntime(this.o.runtime),
      conversationId,
      policy.sandbox.session_dir ? expandHome(policy.sandbox.session_dir, this.home) : undefined,
    );
  }

  private hostFingerprint(): string {
    return fingerprintForHost({
      host: this.cli === "codex" ? "codex" : "claude-code",
      env: this.env,
      home: this.home,
      agent: this.o.agent,
      bin: resolveBin(this.binary(), this.env),
    });
  }

  private noteHostHealth(
    store: Store,
    host: string,
    st: RunStatus,
    line: string | undefined,
    fingerprint: () => string,
    lane: HostLane,
  ): void {
    if (st.kind === "done") return clearHostFailure(store, host);
    if (st.kind !== "failed" || !isHostFailureReason(st.reason)) return;
    recordHostFailure(store, {
      host,
      reason: st.reason,
      lane,
      at: Date.now(),
      ...(line ? { line } : {}),
      fingerprint: fingerprint(),
    });
  }

  private codexHome(): string {
    return cliHomeFor(aiAreaOfRuntime(this.o.runtime), this.o.agent.device_id, "codex");
  }

  private invocation(x: {
    resumeId: string | undefined;
    noPersistence?: boolean;
    token: string;
    runDir: string;
    workdir: string;
    sessionDir: string;
    runTemp?: RunTemp;
    confine: boolean;
    execPolicy: ExecPolicy;
    decisionKind: string;
    othersRun?: boolean;
    policy: WakePolicy;
    resolvedBin: string;
    measuredProgram?: string;
    prompt: string;
    origin: RunOrigin;
    legacy: boolean;
    denyPaths: string[];
    extraDenyRules?: readonly string[];
    askSearchTools?: boolean;
    closedRoots?: string[];
    reopen?: string[];
    mainShape: boolean;
    ownerTurnMode?: string;
    hostDir?: string;
    extraReads: string[];
    grants?: GrantFence;
  }): { command: string; args: string[]; env: NodeJS.ProcessEnv; sessionId: string } {
    const { agent } = this.o;
    const extra = agent.cli_args ?? [];
    const realHome = realDir(this.home);
    let command = x.resolvedBin;
    if (x.measuredProgram !== undefined && programIdentity(command) !== x.measuredProgram)
      throw new Error(
        "the AI's app changed after it was checked; it is not started for someone else's question",
      );
    if (x.measuredProgram !== undefined) command = x.measuredProgram.split("\0")[0]!;
    let args: string[];
    let env: NodeJS.ProcessEnv;
    let sessionId = x.resumeId ?? "";
    let writable: string[] = [x.workdir, x.sessionDir, ...(x.runTemp ? [x.runTemp.dir] : [])];

    if (this.cli === "claude") {
      sessionId = x.resumeId ?? randomUUID();
      const mcpConfigPath = path.join(x.runDir, "mcp.json");
      fs.writeFileSync(
        mcpConfigPath,
        JSON.stringify({
          mcpServers: {
            baoboo: {
              type: "http",
              url: this.o.host.url,
              headers: { Authorization: `Bearer ${x.token}` },
            },
          },
        }),
        { mode: 0o600 },
      );
      args = buildClaudeArgs({
        model: agent.model,
        extraArgs: extra,
        sessionId,
        resume: !!x.resumeId,
        ...(x.noPersistence ? { noPersistence: true } : {}),
        mcpConfigPath,
        execPolicy: x.execPolicy,
        ...(x.othersRun ? { othersRun: true } : {}),
        builtinSandbox: x.decisionKind === "claude-builtin",
        confined: x.confine,
        denyPaths: x.denyPaths,
        ...(x.extraDenyRules ? { extraDenyRules: x.extraDenyRules } : {}),
        ...(x.askSearchTools ? { askSearchTools: true } : {}),
        ...(x.closedRoots?.length ? { closedRoots: x.closedRoots } : {}),
        ...(x.reopen?.length ? { reopen: x.reopen } : {}),
        ...(x.mainShape ? { mainShape: true } : {}),
        addDirs: [
          ...(x.sessionDir !== x.workdir ? [x.sessionDir] : []),
          ...(x.runTemp ? [x.runTemp.dir] : []),
        ],
        workdir: x.workdir,
        ...(x.ownerTurnMode
          ? { permissionMode: x.ownerTurnMode, ownerTurnSystem: OWNER_TURN_SYSTEM_PROMPT }
          : {}),
      });
      const si = args.indexOf("--settings");
      if (si >= 0 && args[si + 1]!.length > 100_000) {
        const f = path.join(x.runDir, "claude-settings.json");
        fs.writeFileSync(f, args[si + 1]!, { mode: 0o600 });
        args[si + 1] = f;
      }
      env =
        x.confine || x.othersRun
          ? { ...confinedEnv(this.env, "claude") }
          : claudeChildEnv(this.env);
      if (x.runTemp) Object.assign(env, x.runTemp.env);
      env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE = "1";
      if (x.confine || x.othersRun) env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR = "1";
      if (x.confine || x.othersRun) withoutAutoMemory(env);
      env = sessionClaudeEnv(env, x.hostDir, this.home);
      env.MCP_TOOL_TIMEOUT = String(PERMISSION_WAIT_MS + 5 * 60_000);
    } else {
      const codexHome = prepareCodexHome(
        this.codexHome(),
        x.hostDir ?? userCodexHome(this.env, this.home),
      );
      writable = [...writable, realDir(codexHome)];
      args = buildCodexArgs({
        model: agent.model,
        extraArgs: extra,
        threadId: x.resumeId,
        cwd: x.workdir,
        mcpUrl: this.o.host.url,
        sandbox: x.decisionKind === "none" ? "own" : "outer",
        execPolicy: x.execPolicy,
        confined: x.confine,
      });
      env = x.confine ? { ...confinedEnv(this.env, "codex") } : { ...this.env };
      if (x.runTemp) Object.assign(env, x.runTemp.env);
      env.CODEX_HOME = realDir(codexHome);
      env[MCP_TOKEN_ENV] = x.token;
    }

    if (x.decisionKind === "seatbelt" || x.decisionKind === "bwrap") {
      const readOnly = [
        ...x.extraReads,
      ];
      const binDir = path.dirname(fs.realpathSync(x.resolvedBin));
      if (isInside(binDir, realHome)) readOnly.push(binDir);
      const own = [
        ...(this.cli === "codex" ? [writable[writable.length - 1]!] : []),
        ...(x.runTemp ? [x.runTemp.dir] : []),
      ];
      if (x.execPolicy === "readonly") {
        readOnly.push(...writable.filter((p) => !own.includes(p)));
        writable = own;
      }
      const deny = [
        ...x.policy.sandbox.deny_paths,
        path.dirname(path.dirname(this.o.agentDir)),
      ].map((p) => realDir(expandHome(p, this.home)));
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
      if (x.decisionKind === "seatbelt") {
        args = seatbeltArgv(
          plan,
          command,
          args,
          x.othersRun
            ? othersSeatbelt({
                keep: runKeepPaths(plan, fs.realpathSync(x.resolvedBin)),
                runFolders: [...plan.writable, ...plan.readOnly],
                program: x.resolvedBin,
                PATH: env.PATH,
                ...(this.o.ownedRoots ? { owned: this.o.ownedRoots } : {}),
              })
            : {},
        );
        command = "/usr/bin/sandbox-exec";
      } else {
        const maskDirs = ["/home", "/root", "/mnt", "/media"].filter((d) => fs.existsSync(d));
        args = bwrapArgv({ ...plan, maskDirs }, command, args);
        command = "bwrap";
      }
    }
    return { command, args, env, sessionId };
  }
}
