// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

import { appBundleOf } from "../commands/app-entry.js";
import { withoutMentions } from "./ask-no-handoff.js";
import { IdPins } from "../session-bind/id-pins.js";
import { OWNER_PIN_KEY } from "../core/owner-pin.js";
import { IdGate, type IdentityWhere, type IdentityWho } from "../session-bind/id-gate.js";
import { dirNow, sessionClaudeEnv, type DirSource } from "../core/host-config.js";
import {
  codexCopyLedger,
  forgetCodexCopy,
  recordCodexCopy,
  sweepCodexCopies,
  forkPointMeasured,
  guardHolds,
  presenceAllowsFork,
  writeCodexCopy,
  type ForkPointTable,
  type ForkPointWhy,
  type SourceGuard,
} from "./fork-point.js";
import { postWithRetry, serverUnreachable } from "./post-retry.js";
import { ApiError } from "../api/errors.js";
import type { AppliedLimits } from "./owner-limits.js";
import { mayHandOff, reportHandOff, reportRelease } from "../core/wake-report.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ASK_CONCURRENT_DEFAULT,
  LIMITS,
  DEFAULT_BUDGET_PRESET,
  GRANTS_CAPABILITY,
  RUN_GUARD_MS,
  TASK_LIMITS,
  type BudgetPreset,
  type DoneDeliveryReason,
  type GrantLevel,
  quoteName,
  taskStatus,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import type { Logger } from "../core/logger.js";
import { nullLogger } from "../core/logger.js";
import { errorMessage, newId } from "../core/util.js";
import { killGroup, type RunHandle } from "../headless/proc.js";
import { processInfo } from "../core/proc.js";
import { orphanGroupIsOurs } from "./orphan-group.js";
import { levelVerdict, versionVerdict, type HostRules } from "../session-bind/host-rules.js";
import { hostContext } from "../core/host-paths.js";
import { resolveClaudeProgram } from "../commands/claude-bin.js";
import { unsafeRunFolder } from "../adapters/policy.js";
import { aiAreaOfRuntime, areaProblem, areaUncheckable } from "../core/config.js";
import { pinnedProject } from "../core/path-identity.js";
import { IDENTITY_TOLERANCE_MS } from "../session-bind/presence.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import { relayMentions } from "../mcp/members.js";
import type { BindingRecord } from "../session-bind/bind-store.js";
import { BindStore } from "../session-bind/bind-store.js";
import type { EnvelopeRole } from "../session-bind/types.js";
import type { AudienceAttestation } from "@baoboo/protocol";
import {
  AudienceMemory,
  evaluateOnComputer,
  groupOpen,
  ownerCarriedMark,
} from "../session-bind/grants-audience.js";
import { askRuleOn } from "../ask-rule/index.js";
import { evaluateGrant, type GrantEvaluation } from "../session-bind/grants-eval.js";
import {
  latestRestriction,
  narrowRestrictions,
  type Restrictions,
} from "../session-bind/grants-gate.js";
import type { GrantStore, GrantStoreView } from "../session-bind/grants-store.js";
import type { MaStatus, Presence } from "../session-bind/presence.js";
import { MASKED_ANSWER, maskSecrets, maskedNotice, type Masked } from "./secret-mask.js";
import { NO_ANSWER_LINE, REPLY_KEPT_NOTE, pickAnswer } from "./reply-pick.js";
import { fitAnswer } from "../api/outgoing.js";
import { programId } from "./preflight/cache.js";
import { RunLifecycle, failed, toWire, type WireReporter } from "../status/lifecycle.js";
import type { StatusReport } from "../status/types.js";
import {
  CODEX_ASK_FOR_FRIENDS,
  CODRIVE_UNMEASURED,
  decideAdmission,
  hostLevelsFor,
  type CodriveMeasurement,
  type LevelGateSource,
  type LevelGates,
  type Admission,
  type BudgetVerdict,
  type HostName,
  type WireStatus,
} from "./admission.js";
import {
  AskBoundaryRefused,
  askEnv,
  askHoldFor,
  askForkRules,
  askPrompt,
  isAskHoldReason,
  parseStream,
  projectGoneAt,
  runAsk,
  taskDirFor,
} from "./ask-claude.js";
import type { HostFacts } from "./host-facts.js";
import { threadModel, type RolloutRecord } from "../session-bind/codex-rollout.js";
import {
  checkInventory,
  codexForkUsable,
  codexFreshTokens,
  codexDevRootsNow,
  codexSecretFiles,
  codexTaskEnv,
  prepareAskGitView,
  subagentThreads,
  lineageLines,
  rolloutInventory,
  runCodexTask,
  findRollout,
  readRolloutLines,
} from "./codex-task.js";
import { listPinnedProjectFolder } from "./list-folder.js";
import { TaskReplyHost, type ReplyOutcome } from "./reply-mcp.js";
import {
  KEPT_UNSAVED_WHY,
  KEPT_WHY,
  REPLY_KEEP_MS,
  ReplyOutbox,
  type KeptReply,
  type KeptResult,
} from "./reply-outbox.js";
import { TaskStore, type TaskRow } from "./task-store.js";
import { SandboxLane, type SandboxHost, type Slot } from "./sandbox-task.js";
import { forkModel } from "./fork-model.js";
import { untilChecked, type LockWaiter } from "../session-bind/grants-files.js";
import { askAnswerBoundMs } from "./answer-guard.js";

export function askAnswerContent(m: Masked): string {
  return fitAnswer(m.text, LIMITS.content_max_codepoints);
}

function liveGrantRows(view: GrantStoreView): Set<string> {
  return new Set([
    ...view.effective!.grants.map((g) => `${g.grant_id}:${g.rev}`),
    ...view.effective!.audiences.map((r) => `${r.audience_id}:${r.rev}`),
    `${ownerCarriedMark(view).grant_id}:0`,
  ]);
}

export interface TaskWake {
  wakeId: string;
  conversationId: string;
  conversationType: "dm" | "group";
  messageId: string;
  senderId: string;
  senderType: "human" | "agent";
  senderName: string;
  senderHandle: string | undefined;
  originHumanId: string | undefined;
  originHandle?: string | undefined;
  fromPinnedOwner: boolean;
  role: Exclude<EnvelopeRole, "owner_instruction">;
  roleLabel?: "group_member";
  text: string;
  parts?: string[];
  flagged: boolean;
  hopCount: number;
  arrivedAt: number;
  context: string[];
  restrictions: Restrictions | undefined;
  limits?: AppliedLimits;
  audience?: AudienceAttestation | undefined;
  askRule?: boolean;
  hadFile?: boolean;
}

export interface TaskIo {
  wire: WireReporter;
  aborted(): boolean;
  stopped(): boolean;
  admitted?(): void;
  restart?(): boolean;
  silence?(): void;
  finish(f: {
    outcome: "replied" | "no_reply" | "error";
    delivery:
      "fork" | "held" | "dropped" | "unsupported" | "disconnected" | "no_reply" | "owner_review";
    error?: string;
    deliveryReason?: DoneDeliveryReason;
  }): Promise<void>;
}

export type RouteResult =
  | { kind: "legacy"; why: "owner" | "no_grant_store" }
  | { kind: "handled" }
  | { kind: "hold"; reason: string }
  | { kind: "background"; done: Promise<void> }
  | { kind: "live" | "resume"; taskId: string; level: GrantLevel };

export const formatNotMeasuredOwnerLine = (execPath: string = process.execPath): string =>
  `Baoboo couldn't read the format of this conversation. The request may still be waiting. ${
    appBundleOf(execPath)
      ? "To get a newer Baoboo, open the Baoboo menu on your Mac and choose Check for Updates."
      : "To get a newer Baoboo, run:\n  baoboo update"
  }\nThen check the original chat. If the request ended without an answer, ask the sender to try again.`;

export interface TaskEngineOptions {
  rt: AgentRuntime;
  concurrentAsk?: boolean;
  askNoProgressMs?: number;
  grants: () => GrantStore | undefined;
  binding: () => BindingRecord | undefined;
  facts: HostFacts;
  claims?: (
    b: BindingRecord,
  ) => "yes" | "no" | "unavailable" | Promise<"yes" | "no" | "unavailable">;
  sourcePaused?: () => boolean;
  sourceSwitched?: (b: BindingRecord) => boolean;
  liveInFlight?: () => boolean;
  platform?: NodeJS.Platform;
  claudeBin: string;
  agentDir: string;
  env: NodeJS.ProcessEnv;
  model?: string | undefined;
  replyHost?: TaskReplyHost;
  pollMs?: number;
  now?: () => number;
  replyKeepMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: Logger;
  onGrantNeeded?: (w: TaskWake) => void;
  grantMayReopen?: (w: TaskWake) => boolean;
  tellOwner?: (line: string) => void;
  ownerDeclined?: (senderId: string) => boolean;
  home?: string;
  dataDir?: string;
  deviceKey?: DeviceKey;
  askForFriends?: boolean;
  codexAskForFriends?: boolean;
  codriveMeasured?: readonly CodriveMeasurement[];
  levels?: LevelGateSource;
  legacyOwnerRuns?: boolean;
  sandboxForFriends?: boolean;
  sandboxMeasured?: readonly string[];
  ownerId?: () => string | undefined;
  cacheDir?: string;
  onChangesUpdated?: () => void;
  sandboxSeams?: SandboxHost["seams"];
  codexFacts?: HostFacts;
  codexBin?: string;
  codexHome?: DirSource;
  codexFeatureCheck?: () => Promise<boolean>;
  codexMeasured?: Readonly<Record<"ask" | "sandbox", readonly string[]>>;
  forkPointVersions?: ForkPointTable;
  holdBoundMs?: number;
}

export const isFileSystemError = (e: unknown): boolean => {
  const x = e as { code?: unknown; syscall?: unknown } | null;
  return (
    !!x &&
    typeof x.code === "string" &&
    typeof x.syscall === "string" &&
    ["mkdir", "open", "write", "rename", "copyfile", "symlink", "chmod"].includes(x.syscall)
  );
};

const forkKey = (source: string, conv: string, level: string, who = ""): string =>
  crypto
    .createHash("sha256")
    .update(`${source}\n${conv}\n${level}${who ? `\n${who}` : ""}`)
    .digest("hex")
    .slice(0, 32);

function deviceStatus(s: WireStatus, grantsSupported: boolean): StatusReport {
  const r: StatusReport = {
    phase: s.phase as StatusReport["phase"],
    ...(s.reason ? { reason: s.reason } : {}),
  };
  if (s.phase === "stopped")
    return { phase: "unreachable", ...(s.reason ? { reason: s.reason } : {}) };
  if (!grantsSupported && s.phase === "limit_reached")
    return { phase: "error", ...(s.reason ? { reason: s.reason } : {}) };
  return r;
}

export const REPLY_POST_TIMEOUT_MS = 10_000;

export const OWNER_COPY_LANE = "owner_copy";
export type OwnerCopyResult =
  | { kind: "background"; done: Promise<void> }
  | {
      kind: "not_ready";
      why: "not_owner" | "host" | "ask_unavailable" | "no_fork_point" | "running" | "store";
      hold?: string;
      wait?: OwnerCopyWait;
    };
export type OwnerCopyWait =
  | "busy"
  | "waiting_on_you"
  | "open_twice"
  | "state_unknown"
  | "settling"
  | "turn_open"
  | "no_finished_turn"
  | "compacting"
  | "unreadable"
  | "format_not_measured";
export { REPLY_RETRY_TOTAL_MS } from "./post-retry.js";

const refusesReplyTo = (e: ApiError): boolean => {
  const f = (e.details as { fields?: unknown } | undefined)?.fields;
  return (
    e.code === "validation_failed" && Array.isArray(f) && f.length === 1 && f[0] === "reply_to"
  );
};

const ENDS_THE_RUN_ONLY: ReadonlySet<string> = new Set([
  "shutting_down",
  "unbind",
  "part_recalled",
]);

export class TaskEngine {
  readonly tasks: TaskStore;
  private readonly bs: BindStore;
  private readonly log: Logger;
  private readonly idGate: IdGate;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly asksRunning = new Set<string>();
  private readonly ownerCopies = new Set<string>();
  private stopping = false;
  private readonly keepWake = new AbortController();
  private readonly resumed = new Map<string, Promise<KeptResult>>();

  private readonly running = new Map<
    string,
    { handle?: RunHandle; cancelled?: string; post?: AbortController; takenBack?: boolean }
  >();
  private readonly asked = new Set<string>();
  private readonly toldFormat = new Set<string>();

  private tellFormatOnce(b: BindingRecord): void {
    if (this.toldFormat.has(b.nativeSessionId)) return;
    this.toldFormat.add(b.nativeSessionId);
    try {
      this.o.tellOwner?.(formatNotMeasuredOwnerLine());
    } catch (err) {
      this.log.warn("could not tell the owner", { error: errorMessage(err) });
    }
  }
  private readonly replyHost: TaskReplyHost;
  private ownReplyHost = false;
  readonly facts: HostFacts;
  readonly sandbox: SandboxLane;
  private codexVersion: string | undefined;

  constructor(private readonly o: TaskEngineOptions) {
    this.tasks = new TaskStore(o.rt.store);
    this.bs = new BindStore(o.rt.store, {
      area: () => aiAreaOfRuntime(o.rt),
      fileRoots: () => o.rt.fileRoots,
    });
    this.log = o.log ?? o.rt.log ?? nullLogger;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.replyHost = o.replyHost ?? new TaskReplyHost({ log: this.log });
    this.idGate = new IdGate(new IdPins(o.agentDir), {
      warn: (msg, data) => this.log.warn(msg, data),
      tellOwner: (line) => this.o.tellOwner?.(line),
    });
    this.ownReplyHost = !o.replyHost;
    this.facts = o.facts;
    this.sandbox = new SandboxLane(this.sandboxHost());
  }

  private sandboxHost(): SandboxHost {
    const o = this.o;
    return {
      rt: o.rt,
      tasks: this.tasks,
      bs: this.bs,
      facts: o.facts,
      log: this.log,
      now: () => this.now(),
      replyHost: this.replyHost,
      ensureReplyHost: async () => {
        if (this.ownReplyHost) await this.replyHost.start();
      },
      allowedNow: (w, b, task, lw) => {
        const store = o.grants();
        return (
          !!store && store.checkNow(() => store.withLock(() => this.stillAllowed(w, b, task)), lw)
        );
      },
      stillHolds: (grantsJson) => this.grantsHold(grantsJson),
      post: (w, b, task, slot, body, clientMsgId) =>
        this.postOnce(w, b, task, slot, body, clientMsgId),
      track: (id, slot) => void this.running.set(id, slot),
      askerMark: (w) => this.askerMark(w),
      untrack: (id) => void this.running.delete(id),
      ownerId: () => o.ownerId?.(),
      reportIndex: () => o.onChangesUpdated?.(),
      claudeBin: o.claudeBin,
      agentDir: o.agentDir,
      env: o.env,
      model: o.model,
      home: o.home ?? hostContext().home,
      dataDir: o.dataDir ?? path.dirname(path.dirname(o.agentDir)),
      cacheDir: o.cacheDir,
      pollMs: o.pollMs ?? 1000,
      seams: o.sandboxSeams,
      ...(o.codexFacts && o.codexHome
        ? {
            codex: {
              facts: o.codexFacts,
              bin: o.codexBin ?? "codex",
              home: o.codexHome,
              ...(o.codexFeatureCheck ? { featureCheck: o.codexFeatureCheck } : {}),
            },
          }
        : {}),
    };
  }

  private grantsHold(grantsJson: string): boolean {
    const view = this.o.grants()?.read();
    if (!view || view.state !== "ok" || view.effective?.stopped) return false;
    const live = liveGrantRows(view);
    let gs: Array<{ grant_id: string; rev: number }> = [];
    try {
      gs = JSON.parse(grantsJson) as typeof gs;
    } catch {
      return false;
    }
    return gs.length > 0 && gs.every((g) => live.has(`${g.grant_id}:${g.rev}`));
  }

  heldAllowed(wakeId: string): boolean | undefined {
    const t = this.tasks.forWake(wakeId);
    if (!t) return undefined;
    const now = this.o.binding();
    if (!now?.confirmed || (now.stopped && !this.stopIsSwitch(now))) return false;
    for (const who of [t.grantee, t.origin_human]) {
      if (who && latestRestriction(this.o.rt.store, who)?.allowed === false) return false;
    }
    if (t.grants_json === "[]") {
      const pin = this.o.rt.store.getKv(OWNER_PIN_KEY)?.toLowerCase() || undefined;
      if (!pin || t.grantee.toLowerCase() !== pin || t.origin_human) return false;
      return new IdPins(this.o.agentDir).all() !== "unreadable";
    }
    return this.grantsHold(t.grants_json);
  }

  private get grantsSupported(): boolean {
    return this.o.rt.serverHas ? this.o.rt.serverHas(GRANTS_CAPABILITY) : false;
  }

  private factsOf(b: BindingRecord | undefined): HostFacts {
    return this.factsOfHost(b?.host);
  }

  private factsOfHost(host: string | undefined): HostFacts {
    return host === "codex" ? (this.o.codexFacts ?? this.o.facts) : this.o.facts;
  }

  private levelsFor(b: BindingRecord, gates?: LevelGates) {
    const host = this.host(b);
    return hostLevelsFor(
      host,
      this.o.platform ?? process.platform,
      this.o.askForFriends,
      host === "codex"
        ? {
            version: this.o.codexFacts ? this.versionIfSame("codex") : undefined,
            ...(this.o.codexMeasured ? { measured: this.o.codexMeasured } : {}),
          }
        : this.versionIfSame("claude"),
      this.o.codriveMeasured,
      gates ?? this.o.levels?.current({ host, workdir: b.workdir }),
      this.o.sandboxForFriends,
      this.o.sandboxMeasured,
    );
  }

  private host(b: BindingRecord): HostName {
    return b.host === "codex"
      ? "codex"
      : b.host === "claude-desktop"
        ? "claude-desktop"
        : "claude-code";
  }

  evaluate(w: TaskWake, b: BindingRecord): GrantEvaluation {
    const store = this.o.grants();
    const who = this.identityOf(w);
    const pinned = this.idGate.before(who);
    if (pinned) return pinned;
    if (this.ticketUnruled(w))
      return { ok: false, reason: "grant_store_unavailable", store_state: this.grantStoreState() };
    if (this.computerRuled(w)) {
      const view = store?.read();
      const c = this.evaluateAsComputer(w, b, view);
      if (c) return this.idGate.after(who, this.whereOf(w, b), c, view);
    }
    if (!store) return { ok: false, reason: "no_grant", store_state: "missing" };
    const restrictions = narrowRestrictions(
      w.restrictions,
      latestRestriction(this.o.rt.store, w.senderId),
      w.originHumanId ? latestRestriction(this.o.rt.store, w.originHumanId) : undefined,
    );
    const view = store.read();
    const r = evaluateGrant(view, {
      sender: {
        id: w.senderId,
        type: w.senderType,
        ...(w.senderHandle ? { handle: w.senderHandle } : {}),
      },
      ...(w.originHumanId ? { origin_human_id: w.originHumanId } : {}),
      conversation_id: w.conversationId,
      conversation_type: w.conversationType,
      project_dir: b.workdir,
      host_levels: this.levelsFor(b),
      ...(restrictions ? { restrictions } : {}),
      ...(w.audience ? { audience: w.audience } : {}),
      now: this.now(),
    });
    if (!r.ok && r.reason === "no_grant" && this.hadGrant(store, [w.senderId, w.originHumanId]))
      return { ok: false, reason: "permission_changed", store_state: r.store_state };
    return this.idGate.after(who, this.whereOf(w, b), r, view);
  }

  private whereOf(w: TaskWake, b: BindingRecord): IdentityWhere {
    return { conversation_id: w.conversationId, project_dir: b.workdir, now: this.now() };
  }

  private identityOf(w: TaskWake): IdentityWho {
    return {
      sender: { id: w.senderId, handle: w.senderHandle },
      ...(w.originHumanId ? { carried: { id: w.originHumanId, handle: w.originHandle } } : {}),
    };
  }

  private ticketUnruled(w: TaskWake): boolean {
    return w.askRule === true && !w.fromPinnedOwner && !this.computerRuled(w);
  }

  private computerRuled(w: TaskWake): boolean {
    return w.askRule === true && !w.fromPinnedOwner && askRuleOn(this.o.env, this.o.rt.serverHas);
  }

  private evaluateAsComputer(
    w: TaskWake,
    b: BindingRecord,
    view: GrantStoreView | undefined,
  ): GrantEvaluation | undefined {
    const restrictions = narrowRestrictions(
      w.restrictions,
      latestRestriction(this.o.rt.store, w.senderId),
      w.originHumanId ? latestRestriction(this.o.rt.store, w.originHumanId) : undefined,
    );
    const memory = new AudienceMemory(this.o.rt.store);
    return evaluateOnComputer(
      this.o.env,
      view,
      {
        sender: { id: w.senderId, type: w.senderType },
        origin_human_id: w.originHumanId,
        conversation_id: w.conversationId,
        conversation_type: w.conversationType,
        project_dir: b.workdir,
        host_levels: this.levelsFor(b),
        allowed: restrictions?.allowed,
        budget: restrictions?.budget,
        only_confirmed: memory.onlyConfirmed(b.nativeSessionId),
        group_stopped:
          memory.wasStopped(w.conversationId) &&
          !(view?.state === "ok" && groupOpen(view, w.conversationId)),
        link_held: !!(w.audience?.link_confirm_each || w.audience?.origin_link_confirm_each),
        now: this.now(),
      },
      this.o.rt.serverHas,
    );
  }

  private hadGrant(store: GrantStore, ids: Array<string | undefined>): boolean {
    const v = store.read();
    const want = new Set(ids.filter((x): x is string => !!x).map((x) => x.toLowerCase()));
    return (v.document?.grants ?? []).some((g) => want.has(g.grantee));
  }

  private otherLevelsOff(b: BindingRecord): boolean {
    const l = this.levelsFor(b);
    const off = (s: { state: string; reason?: string }, why: readonly string[]) =>
      s.state !== "supported" && why.includes(s.reason ?? "");
    return (
      off(l.sandbox, ["host_path_off"]) && off(l.codrive, [CODRIVE_UNMEASURED, "host_path_off"])
    );
  }

  codriveSupportedNow(b: BindingRecord | undefined = this.o.binding()): boolean {
    if (!b) return false;
    return this.levelsFor(b).codrive.state === "supported";
  }

  async askCheckingNow(b: BindingRecord | undefined = this.o.binding()): Promise<boolean> {
    if (!b) return false;
    const target = { host: this.host(b), workdir: b.workdir };
    const gates = this.o.levels ? await this.o.levels.check(target) : undefined;
    return this.levelsFor(b, gates).ask.state === "unverified";
  }

  async askSupportedNow(
    b: BindingRecord | undefined = this.o.binding(),
    o: { ownersOwn?: boolean } = {},
  ): Promise<boolean> {
    return (await this.askHoldNow(b, o)) === undefined;
  }

  async askHoldNow(
    b: BindingRecord | undefined = this.o.binding(),
    o: { ownersOwn?: boolean } = {},
  ): Promise<string | undefined> {
    if (!b) return "no_binding";
    if (b.host === "codex" && this.o.codexFacts) {
      this.versionProgram.codex = this.programNow("codex");
      this.codexVersion = await this.o.codexFacts.hostVersion();
    }
    const target = {
      host: this.host(b),
      workdir: b.workdir,
      ...(o.ownersOwn === true ? { ownersOwn: true } : {}),
    };
    const gates = this.o.levels ? await this.o.levels.check(target) : undefined;
    const levels = this.levelsFor(b, gates);
    if (levels.ask.state !== "supported") return levels.ask.reason ?? levels.ask.state;
    if (b.host === "codex") return undefined;
    return versionVerdict(
      this.askRulesFor(b) ?? this.o.facts.rules(),
      "registry",
      await this.o.facts.hostVersion(),
    ) !== "unchecked"
      ? undefined
      : "version_unchecked";
  }

  private askRulesFor(b: BindingRecord, sourceVersions: readonly string[] = []) {
    if (this.host(b) !== "claude-code") return undefined;
    return this.o.levels?.askTable?.({ host: "claude-code", workdir: b.workdir }, sourceVersions);
  }

  sandboxSupportedNow(b: BindingRecord | undefined = this.o.binding()): boolean {
    if (!b) return false;
    return this.levelsFor(b).sandbox.state === "supported";
  }

  private factCache:
    | {
        key: string;
        at: number;
        presence: Presence;
        hostVersion: string | undefined;
        checkpoint: boolean;
        forkPointReady: boolean;
        forkFormatNotMeasured: boolean;
        forkPointWhy?: ForkPointWhy | "no_source" | undefined;
        askRules?: HostRules | undefined;
      }
    | undefined;

  stopIsSwitch(b: BindingRecord): boolean {
    return this.o.sourceSwitched?.(b) === true;
  }

  async askStaysAfterSwitch(b: BindingRecord): Promise<boolean> {
    try {
      return forkPointMeasured(
        this.host(b),
        await this.factsOf(b).hostVersion(),
        this.o.forkPointVersions,
      );
    } catch {
      return false;
    }
  }

  private async forkSourceOf(b: BindingRecord, rules?: HostRules) {
    const facts = this.factsOf(b);
    if (!forkPointMeasured(this.host(b), await facts.hostVersion(), this.o.forkPointVersions))
      return undefined;
    return facts.forkSource?.(b.nativeSessionId, b.workdir, rules);
  }

  private async factsFor(
    b: BindingRecord,
    forAsk = false,
  ): Promise<{
    presence: Presence;
    hostVersion: string | undefined;
    checkpoint: boolean;
    forkPointReady: boolean;
    forkFormatNotMeasured: boolean;
    forkPointWhy?: ForkPointWhy | "no_source" | undefined;
    askRules?: HostRules | undefined;
  }> {
    const ask = forAsk ? this.askRulesFor(b) : undefined;
    const key = `${b.nativeSessionId}\n${b.workdir}${ask ? "\nask" : ""}`;
    const ttl = Math.min(this.o.pollMs ?? 1000, 1000);
    const c = this.factCache;
    if (c && c.key === key && this.now() - c.at < ttl) return c;
    const facts = this.factsOf(b);
    let presence = await facts.presence(b.nativeSessionId, b.workdir);
    const hostVersion = await facts.hostVersion();
    let askRules: HostRules | undefined;
    if (ask) {
      const seen = new Set<string>();
      if (presence.state === "unknown" && presence.why === "unchecked_version" && presence.version)
        seen.add(presence.version);
      for (const r of facts.records(b.nativeSessionId, b.workdir) ?? [])
        if (typeof r.version === "string") seen.add(r.version);
      askRules = this.askRulesFor(b, [...seen]);
      if (askRules) presence = await facts.presence(b.nativeSessionId, b.workdir, askRules);
    }
    const source = await this.forkSourceOf(b, askRules);
    const point = source?.point;
    const readsPoint =
      forkPointMeasured(this.host(b), hostVersion, this.o.forkPointVersions) &&
      typeof facts.forkSource === "function";
    const checkpoint =
      (!readsPoint || (!!point && point.kind !== "none")) &&
      facts.checkpoint(b.nativeSessionId, b.workdir, presence, askRules);
    const forkPointReady =
      !!point && point.kind !== "none" && presenceAllowsFork(this.host(b), presence);
    this.factCache = {
      key,
      at: this.now(),
      presence,
      hostVersion,
      checkpoint,
      forkPointReady,
      forkFormatNotMeasured: point?.kind === "none" && point.why === "format_not_measured",
      forkPointWhy: point?.kind === "none" ? point.why : point ? undefined : "no_source",
      askRules,
    };
    return this.factCache;
  }

  private safeRecords(sessionId: string, cwd: string): ReturnType<HostFacts["records"]> {
    try {
      return this.o.facts.records(sessionId, cwd);
    } catch {
      return null;
    }
  }

  private taskAllowed(w: TaskWake, b: BindingRecord, t: TaskRow): boolean {
    return t.lane === OWNER_COPY_LANE ? this.ownerCopyHolds(w, b) : this.stillAllowed(w, b, t);
  }

  private ownerCopyHolds(w: TaskWake, b: BindingRecord): boolean {
    if (!w.fromPinnedOwner || w.senderType !== "human") return false;
    const pinned = this.o.ownerId?.();
    if (pinned !== undefined && pinned.toLowerCase() !== w.senderId.toLowerCase()) return false;
    if (!this.sameShare(b) || this.o.binding()?.stopped) return false;
    if (this.o.sourcePaused?.() ?? false) return false;
    const st = this.grantStoreState();
    return st === "ok" || st === "missing";
  }

  private sameShare(b: BindingRecord): boolean {
    const now = this.o.binding();
    return (
      !!now?.confirmed &&
      now.nativeSessionId === b.nativeSessionId &&
      now.workdir === b.workdir &&
      (now.boundAt ?? "") === (b.boundAt ?? "")
    );
  }

  private purgeOwnerCopy(b: BindingRecord, forkId: string, dir?: string): void {
    try {
      if (!this.factsOf(b).purgeFork(forkId, b.workdir, dir))
        this.log.warn("the owner's copy could not be removed yet; the sweep tries again", {
          fork_id: forkId,
        });
    } catch (err) {
      this.log.warn("could not remove the owner's copy", { error: errorMessage(err) });
    }
  }

  async ownerCopy(w: TaskWake, io: TaskIo): Promise<OwnerCopyResult> {
    const b = this.o.binding();
    if (!b || !this.ownerCopyHolds(w, b)) return { kind: "not_ready", why: "not_owner" };
    if (this.host(b) !== "claude-code") return { kind: "not_ready", why: "host" };
    if (this.running.has(w.wakeId)) return { kind: "not_ready", why: "running" };
    if (this.ownerCopies.has(w.conversationId)) return { kind: "not_ready", why: "running" };
    const hold = await this.askHoldNow(b, { ownersOwn: true });
    if (hold !== undefined) return { kind: "not_ready", why: "ask_unavailable", hold };
    const f = await this.factsFor(b, true);
    const readsPoint =
      forkPointMeasured(this.host(b), f.hostVersion, this.o.forkPointVersions) &&
      typeof this.factsOf(b).forkSource === "function";
    if (!(readsPoint ? f.forkPointReady : f.checkpoint))
      return {
        kind: "not_ready",
        why: "no_fork_point",
        wait: this.ownerCopyWait(b, f, readsPoint),
      };
    const taskId = newId();
    const taken = this.tasks.admit({
      task_id: taskId,
      wake_id: w.wakeId,
      message_id: w.messageId,
      conversation_id: w.conversationId,
      grantee: w.senderId,
      origin_human: null,
      level: "ask",
      lane: OWNER_COPY_LANE,
      budget: DEFAULT_BUDGET_PRESET,
      grants: [],
      charged: [],
      host: this.host(b),
      host_version: f.hostVersion ?? null,
      source_session: b.nativeSessionId,
      hop_count: 0,
      now: this.now(),
    });
    if (!taken.ok) return { kind: "not_ready", why: "store" };
    this.ownerCopies.add(w.conversationId);
    const free = this.freeAsk(this.ownerCopies, w.conversationId);
    const done = this.runFork(w, io, b, taskId, { copy: true }, free).finally(free);
    return { kind: "background", done };
  }

  private ownerCopyWait(
    b: BindingRecord,
    f: Awaited<ReturnType<TaskEngine["factsFor"]>>,
    readsPoint: boolean,
  ): OwnerCopyWait {
    if (readsPoint && f.forkPointWhy !== undefined)
      return f.forkPointWhy === "no_source" || f.forkPointWhy === "unreadable"
        ? "unreadable"
        : f.forkPointWhy;
    const p = f.presence;
    if (p.state === "open_twice") return "open_twice";
    if (p.state === "unknown" || p.state === "unavailable") return "state_unknown";
    if (p.state === "open" && p.activity === "waiting") return "waiting_on_you";
    if (p.state === "open" && p.activity !== "idle") return "busy";
    if (readsPoint) return "state_unknown";
    const r = this.factsOf(b).checkpointWhy?.(b.nativeSessionId, b.workdir, f.presence, f.askRules);
    if (!r || r.kind === "ready") return "state_unknown";
    if (r.kind === "unreadable") return "unreadable";
    if (r.kind === "cannot_tell") return "format_not_measured";
    if (r.why === "growing") return "settling";
    if (r.why === "busy") return "busy";
    if (r.why === "no_reply") return "no_finished_turn";
    return "turn_open";
  }

  private freeAsk(set: Set<string>, key: string): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      set.delete(key);
    };
  }

  private askSlot(w: TaskWake): string {
    return `${w.conversationId}|${(w.originHumanId ?? w.senderId).toLowerCase()}`;
  }

  stillAllowed(w: TaskWake, b: BindingRecord, t: Pick<TaskRow, "level" | "grants_json">): boolean {
    const now = this.o.binding();
    if (!now?.confirmed || (now.stopped && !this.stopIsSwitch(now))) return false;
    const g = this.evaluate(w, b);
    return g.ok && g.level === t.level && JSON.stringify(g.grants) === t.grants_json;
  }

  private grantStoreState(): "missing" | "ok" | "damaged" | "rolled_back" {
    const s = this.o.grants();
    return s ? s.read().state : "missing";
  }

  private hostVersionNow: string | undefined;
  private versionProgram: { claude?: string | undefined; codex?: string | undefined } = {};
  private programNow(which: "claude" | "codex"): string | undefined {
    return programId(
      which === "codex" ? (this.o.codexBin ?? "codex") : this.o.claudeBin,
      this.o.env.PATH,
    );
  }
  private versionIfSame(which: "claude" | "codex"): string | undefined {
    if (this.programNow(which) !== this.versionProgram[which]) return undefined;
    return which === "codex" ? this.codexVersion : this.hostVersionNow;
  }

  async decide(w: TaskWake, b: BindingRecord): Promise<Admission> {
    const host = this.host(b);
    this.versionProgram.claude = this.programNow("claude");
    this.hostVersionNow = await this.o.facts.hostVersion();
    if (host === "codex" && this.o.codexFacts) {
      this.versionProgram.codex = this.programNow("codex");
      this.codexVersion = await this.o.codexFacts.hostVersion();
    }
    const askSupported = await this.askSupportedNow(b);
    const grantStore = this.grantStoreState();
    const grant =
      grantStore === "missing" && !this.computerRuled(w) && !this.ticketUnruled(w)
        ? ({ ok: false, reason: "no_grant", store_state: "missing" } as const)
        : this.evaluate(w, b);
    const budget: BudgetVerdict = grant.ok
      ? this.tasks.check({
          charged: grant.charged_actors,
          budget: grant.budget,
          hop_count: w.hopCount,
          now: this.now(),
        })
      : { ok: true };
    const needPresence =
      !(w.fromPinnedOwner && (this.o.legacyOwnerRuns ?? true)) &&
      grantStore !== "missing" &&
      grant.ok &&
      budget.ok;
    const facts = needPresence
      ? await this.factsFor(b, grant.ok && grant.level !== "codrive")
      : undefined;
    const presence = facts?.presence ?? ({ state: "unavailable" } as const);
    const hostVersion = facts?.hostVersion;
    return decideAdmission({
      fromPinnedOwner: w.fromPinnedOwner,
      grantStore,
      claims: this.o.claims ? await this.o.claims(b) : "yes",
      sourcePaused: this.o.sourcePaused?.() ?? false,
      sourceSwitched: this.stopIsSwitch(b),
      forkPointReady: facts?.forkPointReady ?? false,
      forkFormatNotMeasured: facts?.forkFormatNotMeasured ?? false,
      grant,
      budget,
      host,
      hostVersion,
      rules: this.factsOf(b).rules(),
      askRules: facts?.askRules,
      presence,
      atCheckpoint: facts?.checkpoint ?? false,
      liveInFlight: this.o.liveInFlight?.() ?? false,
      liveAllowed: host === "claude-code",
      resumeAllowed: host !== "claude-desktop",
      waitedMs: this.now() - w.arrivedAt,
      ruleUnknown: this.ticketUnruled(w),
      ...(this.o.holdBoundMs !== undefined ? { waitBoundMs: this.o.holdBoundMs } : {}),
      ownerDeclined: w.senderType === "human" && (this.o.ownerDeclined?.(w.senderId) ?? false),
      askSupported,
      askHold: ((r) => (isAskHoldReason(r) ? r : undefined))(this.levelsFor(b).ask.reason),
      askHostProblem:
        host === "claude-code"
          ? this.o.levels?.askHostProblem?.({ host, workdir: b.workdir })
          : undefined,
      askLimit: host === "claude-code" && this.o.levels?.askLimited?.() !== undefined,
      askLogin: host === "claude-code" ? this.o.levels?.loginProblem?.() : undefined,
      sandboxSupported: this.sandboxSupportedNow(b),
      levelChecking: Object.values(this.o.levels?.current({ host, workdir: b.workdir }) ?? {}).some(
        (s) => s?.reason === "preflight_running",
      ),
      askVersionListed:
        host === "claude-code" &&
        levelVerdict(this.factsOf(b).rules(), "claude-code", "ask", this.hostVersionNow) ===
          "listed",
      otherLevelsOff: this.otherLevelsOff(b),
      ...(this.o.legacyOwnerRuns !== undefined ? { legacyOwnerRuns: this.o.legacyOwnerRuns } : {}),
    });
  }

  async route(w: TaskWake, io: TaskIo): Promise<RouteResult> {
    {
      if (io.stopped()) return { kind: "handled" };
      if (io.aborted()) {
        this.asked.delete(w.wakeId);
        await io.finish({ outcome: "no_reply", delivery: "disconnected" });
        return { kind: "handled" };
      }
      const b = this.o.binding();
      if (!b?.confirmed || (b.stopped && !this.stopIsSwitch(b))) {
        this.asked.delete(w.wakeId);
        await io.finish({ outcome: "no_reply", delivery: "disconnected" });
        return { kind: "handled" };
      }
      const a0 = await this.decide(w, b);
      const a = this.projectGone(
        await this.sessionGone(this.hostMissing(this.codexNextUpdate(a0, b), b), b),
        b,
      );
      if (a.kind === "legacy") return { kind: "legacy", why: a.why };
      if (a.reportVersion)
        this.log.info("host version not in the checked table", { version: a.reportVersion });
      if ((a.kind === "hold" || a.kind === "refuse") && a.reason === "format_not_measured")
        this.tellFormatOnce(b);
      if (a.kind === "hold") {
        io.wire.set(deviceStatus(a.status, this.grantsSupported));
        if (
          a.reason === "no_grant" &&
          (!this.asked.has(w.wakeId) || this.o.grantMayReopen?.(w) === true)
        ) {
          this.asked.add(w.wakeId);
          try {
            this.o.onGrantNeeded?.(w);
          } catch (err) {
            this.log.warn("could not ask the owner", { error: errorMessage(err) });
          }
        }
        return { kind: "hold", reason: a.reason };
      }
      this.asked.delete(w.wakeId);
      if (a.kind === "refuse") {
        this.log.info("delivery refused", { wake_id: w.wakeId, reason: a.reason, cell: a.cell });
        if (a.delivery === "unfinished") {
          await io.finish({ outcome: "error", delivery: "no_reply", error: "unfinished" });
          return { kind: "handled" };
        }
        io.wire.set(deviceStatus(a.status, this.grantsSupported));
        await io.finish({ outcome: "no_reply", delivery: a.delivery });
        return { kind: "handled" };
      }
      const asParallel = this.o.concurrentAsk === true && a.lane === "fork" && a.level === "ask";
      if (
        asParallel &&
        (this.asksRunning.has(this.askSlot(w)) ||
          this.asksRunning.size >= (w.limits?.concurrent ?? ASK_CONCURRENT_DEFAULT))
      ) {
        const ownAhead = this.asksRunning.has(this.askSlot(w));
        io.wire.set(
          deviceStatus(
            { phase: "queued", reason: ownAhead ? "own_earlier_message" : "answering_other" },
            this.grantsSupported,
          ),
        );
        return { kind: "hold", reason: "answering_other" };
      }
      const taskId = newId();
      const taken = this.tasks.admit({
        task_id: taskId,
        wake_id: w.wakeId,
        message_id: w.messageId,
        conversation_id: w.conversationId,
        grantee: w.senderId,
        origin_human: w.originHumanId ?? null,
        level: a.level,
        lane: a.lane,
        budget: a.budget,
        grants: a.grants,
        charged: a.charged,
        host: this.host(b),
        host_version: (await this.factsOf(b).hostVersion()) ?? null,
        source_session: b.nativeSessionId,
        hop_count: w.hopCount,
        now: this.now(),
      });
      if (!taken.ok) {
        io.wire.set(
          deviceStatus(
            {
              phase: "limit_reached",
              reason: taken.reason === "budget_usage" ? "budget_usage" : "budget_tasks",
            },
            this.grantsSupported,
          ),
        );
        await io.finish({ outcome: "no_reply", delivery: "dropped" });
        return { kind: "handled" };
      }
      if (a.lane === "fork") {
        io.admitted?.();
        if (a.level === "sandbox") await this.sandbox.run(w, io, b, taskId);
        else if (asParallel) {
          const slot = this.askSlot(w);
          this.asksRunning.add(slot);
          const free = this.freeAsk(this.asksRunning, slot);
          const done = this.runFork(w, io, b, taskId, undefined, free).finally(free);
          return { kind: "background", done };
        } else await this.runFork(w, io, b, taskId);
        return { kind: "handled" };
      }
      return { kind: a.lane, taskId, level: a.level };
    }
  }

  private codexNextUpdate(a: Admission, b: BindingRecord): Admission {
    if (a.kind === "legacy" || this.host(b) !== "codex") return a;
    if (this.o.codexAskForFriends ?? CODEX_ASK_FOR_FRIENDS) return a;
    return {
      kind: "refuse",
      reason: "host_next_update",
      status: { phase: "unreachable", reason: "host_next_update" },
      delivery: "unsupported",
    };
  }

  private hostMissing(a: Admission, b: BindingRecord): Admission {
    if (a.kind !== "hold" && a.kind !== "run") return a;
    if (this.host(b) !== "claude-code") return a;
    if (resolveClaudeProgram(this.o.claudeBin, this.o.env)) return a;
    return {
      kind: "refuse",
      reason: "host_missing",
      status: { phase: "unreachable", reason: "host_missing" },
      delivery: "unsupported",
    };
  }

  private async sessionGone(a: Admission, b: BindingRecord): Promise<Admission> {
    const forkWait = a.kind === "hold" && (a.reason === "busy" || a.reason === "no_checkpoint");
    const forkRun = a.kind === "run" && a.lane === "fork";
    if (!forkWait && !forkRun) return a;
    if (this.host(b) !== "claude-code") return a;
    const facts = this.factsOf(b);
    if (facts.transcriptState?.(b.nativeSessionId, b.workdir) !== "missing") return a;
    const p = await facts.presence(b.nativeSessionId, b.workdir);
    if (p.state !== "closed") return a;
    return {
      kind: "refuse",
      reason: "session_gone",
      status: { phase: "unreachable", reason: "session_gone" },
      delivery: "unsupported",
    };
  }

  private projectGone(a: Admission, b: BindingRecord): Admission {
    const forkWait = a.kind === "hold" && (a.reason === "busy" || a.reason === "no_checkpoint");
    const forkRun = a.kind === "run" && a.lane === "fork";
    if (!forkWait && !forkRun) return a;
    if (!projectGoneAt(b.workdir)) return a;
    return {
      kind: "refuse",
      reason: "project_gone",
      status: { phase: "unreachable", reason: "project_gone" },
      delivery: "unsupported",
    };
  }

  cancel(wakeId: string, why = "cancelled"): void {
    const takenBack = !ENDS_THE_RUN_ONLY.has(why);
    if (takenBack) this.dropWhere((e) => e.wake_id === wakeId && !e.posted);
    const r = this.running.get(wakeId);
    if (!r) return;
    if (takenBack || !r.takenBack) r.cancelled = why;
    r.takenBack ||= takenBack;
    r.post?.abort();
    r.handle?.cancel();
  }

  messageRecalled(messageId: string, wakeIds: string[] = [], conversationId?: string): void {
    const tasks = this.tasks.forMessages(messageId, wakeIds);
    const wakes = new Set([...wakeIds, ...tasks.map((t) => t.wake_id)]);
    const own = new Set(tasks.filter((t) => t.message_id === messageId).map((t) => t.wake_id));
    for (const w of wakes) this.cancel(w, own.has(w) ? "message_revoked" : "part_recalled");
    const forks = new Set(tasks.flatMap((t) => (t.fork_key ? [t.fork_key] : [])));
    if (conversationId) for (const k of this.tasks.forksOf(conversationId)) forks.add(k);
    for (const k of forks) this.tasks.voidFork(k);
    this.dropWhere((e) => wakes.has(e.wake_id) || e.wake.messageId === messageId);
    if (forks.size > 0) {
      try {
        this.sweepForks();
      } catch (err) {
        this.log.warn("could not remove the forks of a recalled message yet", {
          error: errorMessage(err),
        });
      }
    }
  }

  private async runFork(
    w: TaskWake,
    io: TaskIo,
    b: BindingRecord,
    taskId: string,
    owner?: { copy: true },
    free?: () => void,
  ): Promise<void> {
    const task = this.tasks.get(taskId)!;
    const life = new RunLifecycle({
      wakeId: w.wakeId,
      conversationId: w.conversationId,
      wire: io.wire,
      now: this.now,
    });
    life.started();
    this.tasks.update(taskId, { state: "preparing" });
    this.bs.insertDelivery({
      wake_id: w.wakeId,
      conversation_id: w.conversationId,
      session_id: b.nativeSessionId,
      nonce: "",
      state: "active",
      role: w.role,
      chat_id: w.conversationId,
      deny_paths: [],
      workdir: b.workdir,
      offset: 0,
      created_at: new Date(this.now()).toISOString(),
      message_id: w.messageId,
      kind: "fork",
    });
    const slot: {
      handle?: RunHandle;
      cancelled?: string;
      post?: AbortController;
      guard?: SourceGuard;
      kept?: Promise<KeptResult>;
      versionPending?: boolean;
      calls?: string[];
    } = {};
    this.running.set(w.wakeId, slot);
    const key = owner
      ? forkKey(b.nativeSessionId, w.conversationId, "owner_copy")
      : forkKey(b.nativeSessionId, w.conversationId, "ask", await this.askerMark(w));
    const unlock = await this.lockFork(key);
    let copyId: string | undefined;
    let keptFork = false;
    const replies: string[] = [];
    let reg: { token: string; unregister(): void } | undefined;
    let watch: NodeJS.Timeout | undefined;
    const runDir = this.factsOf(b).rootDir?.();
    try {
      const prev = owner ? undefined : this.tasks.fork(key);
      const codex = b.host === "codex";
      const runRules = b.host === "codex" ? undefined : (await this.factsFor(b, true)).askRules;
      const source = await this.forkSourceOf(b, runRules);
      const measuredNow = forkPointMeasured(
        this.host(b),
        await this.factsOf(b).hostVersion(),
        this.o.forkPointVersions,
      );
      const readsForkPoint = typeof this.factsOf(b).forkSource === "function";
      if (
        measuredNow &&
        (!source || source.point.kind === "none") &&
        (readsForkPoint ||
          !this.factsOf(b).checkpoint(
            b.nativeSessionId,
            b.workdir,
            await this.factsOf(b).presence(b.nativeSessionId, b.workdir, runRules),
            runRules,
          ))
      ) {
        this.tasks.update(taskId, {
          state: "failed",
          ended_at: this.now(),
          error: "session_state_unknown",
        });
        io.wire.set({ phase: "unreachable", reason: "session_state_unknown" });
        life.finish(failed("session_state_unknown"));
        await io.finish({ outcome: "no_reply", delivery: "held" });
        return;
      }
      const point = source?.point.kind === "none" ? undefined : source?.point;
      slot.guard = point?.guard;
      const behind = point?.kind === "cut";
      const bytes = point?.offset ?? this.factsOf(b).transcriptBytes(b.nativeSessionId, b.workdir);
      if (codex && prev && prev.state === "active" && this.o.codexHome !== undefined)
        if (
          codexForkUsable(dirNow(this.o.codexHome), {
            sourceThreadId: b.nativeSessionId,
            forkThreadId: prev.native_child_id,
          }) !== "usable" ||
          lineageLines(dirNow(this.o.codexHome), prev.native_child_id) === null
        )
          this.tasks.voidFork(key);
      const reuse =
        !!prev &&
        (!codex || this.tasks.fork(key)?.state === "active") &&
        prev.state === "active" &&
        prev.source_session === b.nativeSessionId &&
        !(b.boundAt && prev.created_at < Date.parse(b.boundAt)) &&
        prev.grants_json === task.grants_json &&
        prev.checkpoint_bytes === bytes &&
        this.now() - prev.created_at < TASK_LIMITS.ask_fork_ttl_ms;
      let forkId = reuse ? prev!.native_child_id : crypto.randomUUID();
      this.tasks.update(taskId, {
        fork_key: key,
        native_child_id: codex && !reuse ? null : forkId,
        fork_reused: reuse ? 1 : 0,
      });

      if (this.ownReplyHost) await this.replyHost.start();
      const replyCheck = codex
        ? undefined
        : this.o.levels?.replyCheck?.({ host: "claude-code", workdir: b.workdir });
      const levels = this.o.levels;
      const gateT = { host: "claude-code" as const, workdir: b.workdir };
      const admitted = codex || !levels?.runVersion ? undefined : levels.admittedRun?.(gateT);
      const runVersion =
        codex || !levels?.runVersion
          ? undefined
          : (v: string | undefined) => levels.runVersion!(gateT, v, admitted);
      if (!codex) slot.versionPending = true;
      if (runVersion && !admitted) {
        this.log.warn("an Ask run was not started: its version is not admitted now", {
          wake_id: w.wakeId,
        });
        this.tasks.update(taskId, {
          state: "cancelled",
          ended_at: this.now(),
          error: "host_version_changed",
        });
        life.finish(failed("cancelled"));
        await io.finish({ outcome: "no_reply", delivery: "dropped" });
        return;
      }
      reg = this.replyHost.register({
        ...(codex
          ? {}
          : {
              listFolder: (p: unknown) =>
                listPinnedProjectFolder(this.bs.deliveryPins(w.wakeId)?.project, p),
            }),
        post: async (text) => {
          if (slot.cancelled || replies.length > 0)
            return {
              ok: false,
              why: "this request was stopped or already has an answer, so nothing more can be posted for it. Finish now.",
            };
          (slot.calls ??= []).push(text);
          return { ok: true, messageId: null, note: REPLY_KEPT_NOTE };
        },
        ...(replyCheck
          ? { verifyCaller: (rp: number, sp: number) => replyCheck(slot.handle?.pid, rp, sp) }
          : {}),
      });
      const dir = taskDirFor(this.o.agentDir, taskId);
      const marker = `BBO-${crypto.randomBytes(16).toString("hex")}`;
      const budget = task.budget as BudgetPreset;
      const store = this.o.grants();
      const ok = owner
        ? this.ownerCopyHolds(w, b)
        : store
          ? await untilChecked((lw) =>
              store.checkNow(() => store.withLock(() => this.stillAllowed(w, b, task)), lw),
            )
          : false;
      if (ok && !io.aborted() && slot.cancelled === "part_recalled" && io.restart?.() === true) {
        this.tasks.update(taskId, {
          state: "cancelled",
          ended_at: this.now(),
          error: slot.cancelled,
        });
        life.finish(failed("cancelled"), { quiet: true });
        return;
      }
      if (!ok || slot.cancelled || io.aborted()) {
        const stopped = !io.aborted() && this.shareEnded(b);
        this.tasks.update(taskId, {
          state: "cancelled",
          ended_at: this.now(),
          error: stopped ? "share_stopped" : "permission_changed",
        });
        if (!stopped)
          io.wire.set(
            deviceStatus({ phase: "stopped", reason: "permission_changed" }, this.grantsSupported),
          );
        life.finish(failed("cancelled"));
        await io.finish(
          stopped
            ? { outcome: "no_reply", delivery: "disconnected", deliveryReason: "share_stopped" }
            : slot.cancelled === "shutting_down" && !io.aborted()
              ?
                { outcome: "no_reply", delivery: "no_reply", deliveryReason: "interrupted" }
              : { outcome: "no_reply", delivery: "dropped" },
        );
        return;
      }
      const handOff = await reportHandOff(this.o.rt, w.wakeId, "headless", this.log);
      if (!mayHandOff(handOff)) {
        this.tasks.update(taskId, { state: "cancelled", ended_at: this.now(), error: "canceled" });
        life.finish(failed("cancelled"));
        io.silence?.();
        await io.finish({ outcome: "no_reply", delivery: "dropped" });
        if (handOff === "failed") {
          this.bs.forgetDelivery(w.wakeId);
          await reportRelease(this.o.rt, w.wakeId, "report_failed");
        }
        return;
      }
      this.tasks.update(taskId, { state: "running", started_at: this.now() });
      if (!w.fromPinnedOwner)
        this.o.rt.store.startFriendRun({
          wakeId: w.wakeId,
          conversationId: w.conversationId,
          cli: this.host(b) === "codex" ? "codex" : "claude",
          sender: { actorId: w.senderId, baobooId: w.senderHandle, name: w.senderName },
          execPolicy: "deny",
          couldWrite: false,
        });
      watch = setInterval(
        () => {
          if (slot.cancelled) return;
          if (io.aborted() || !this.taskAllowed(w, b, task)) {
            slot.cancelled = io.aborted()
              ? "cancelled"
              : this.shareEnded(b)
                ? "share_stopped"
                : "permission_changed";
            slot.post?.abort();
            slot.handle?.cancel();
          }
        },
        Math.max(50, this.o.pollMs ?? 1000),
      );
      watch.unref?.();
      const home = this.o.home ?? hostContext().home;
      const dataDir = this.o.dataDir ?? path.dirname(path.dirname(this.o.agentDir));
      const real = (p: string): string => {
        try {
          return fs.realpathSync(p);
        } catch {
          return p;
        }
      };
      const projectPin = this.bs.deliveryPins(w.wakeId)?.project;
      const projectMoved = async (): Promise<void> => {
        const at = projectPin?.path ?? b.workdir;
        const why =
          at !== undefined && !projectGoneAt(at) && areaUncheckable(aiAreaOfRuntime(this.o.rt), at)
            ? "folder_not_listable"
            : "project_gone";
        this.log.info("Ask not run: the project folder changed after the request arrived", { why });
        this.tasks.update(taskId, { state: "failed", ended_at: this.now(), error: why });
        io.wire.set({ phase: "unreachable", reason: why });
        life.finish(failed(why));
        await io.finish({ outcome: "no_reply", delivery: "unsupported" });
      };
      const project = pinnedProject(projectPin);
      if (project === undefined) return await projectMoved();
      const pb: BindingRecord = { ...b, workdir: project };
      const hold =
        b.host === "codex"
          ? undefined
          : askHoldFor({
              home,
              project,
              dataDir,
              agentDir: this.o.agentDir,
              hostDir: b.hostDir,
              ...(this.o.platform ? { platform: this.o.platform } : {}),
              ...(owner ? { ownersOwn: true } : {}),
            });
      if (hold) {
        this.log.info("Ask held for this project", { reason: hold.code, detail: hold.detail });
        this.tasks.update(taskId, { state: "failed", ended_at: this.now(), error: hold.code });
        io.wire.set({ phase: "unreachable", reason: hold.code });
        life.finish(failed(hold.code));
        await io.finish({ outcome: "no_reply", delivery: "unsupported" });
        return;
      }
      const unsafe = unsafeRunFolder({
        home,
        dataDir,
        runFolders: [project],
        real,
        areaCheck: (f) => areaProblem(aiAreaOfRuntime(this.o.rt), f),
      });
      if (unsafe) {
        const why = projectGoneAt(project)
          ? "project_gone"
          : areaUncheckable(aiAreaOfRuntime(this.o.rt), project)
            ? "folder_not_listable"
            : "unsafe_workdir";
        this.tasks.update(taskId, {
          state: "failed",
          ended_at: this.now(),
          error: why,
        });
        io.wire.set({ phase: "unreachable", reason: why });
        life.finish(failed(why));
        await io.finish({ outcome: "no_reply", delivery: "unsupported" });
        return;
      }
      const readDenies = askForkRules({
        home: real(home),
        project: real(project),
        dataDir: real(dataDir),
        agentDir: real(this.o.agentDir),
        ...(codex ? {} : { hostDir: b.hostDir }),
        ...(owner ? { ownersOwn: true } : {}),
      });
      const prompt = askPrompt({
        marker,
        taskId,
        chatId: w.conversationId,
        fromName: w.senderName,
        fromBaobooId: w.senderHandle,
        role: w.role,
        label: w.roleLabel,
        flagged: w.flagged,
        text: w.text,
        parts: w.parts,
        ...(w.hadFile ? { hadFile: true } : {}),
        context: w.context,
        ...(codex ? { host: "codex" as const } : {}),
        ...(behind ? { behind: true } : {}),
        ...(w.conversationType === "group" ? { inGroup: true } : {}),
      });
      if (codex && !reuse && point) {
        copyId = crypto.randomUUID();
        recordCodexCopy(codexCopyLedger(this.o.agentDir), copyId);
        writeCodexCopy(source!.snap, point.offset, b.nativeSessionId, copyId);
      }
      const prepare = !codex && !reuse ? this.factsOf(b).prepareFork : undefined;
      const prepared = prepare
        ? prepare.call(this.factsOf(b), b.nativeSessionId, forkId, b.workdir, point?.uuid)
        : undefined;
      if (prepared === false) {
        this.log.warn(
          "an Ask copy could not be made outside the project's session folder; not run",
          {
            fork_id: forkId,
          },
        );
        this.tasks.update(taskId, {
          state: "failed",
          ended_at: this.now(),
          error: "session_state_unknown",
        });
        io.wire.set({ phase: "unreachable", reason: "session_state_unknown" });
        life.finish(failed("session_state_unknown"));
        await io.finish({ outcome: "no_reply", delivery: "dropped" });
        return;
      }
      const onStart = (h: RunHandle): void => {
        slot.handle = h;
        if (h.pid) {
          this.factsOf(b).addOwnPid(h.pid);
          const id = processInfo(h.pid);
          this.tasks.update(taskId, {
            pid: h.pid,
            proc_start: id.startEpochMs ?? null,
            exe: id.exe ?? null,
          });
        }
      };
      const askRules = runRules ?? this.askRulesFor(b) ?? this.o.facts.rules();
      if (pinnedProject(projectPin) !== project) return await projectMoved();
      const res = codex
        ? await this.runCodexAsk({
            w,
            b: pb,
            task,
            slot,
            dir,
            continueThreadId: reuse ? forkId : undefined,
            sourceThreadId: copyId ?? b.nativeSessionId,
            behind,
            ...(owner?.copy ? { readOnlyCopy: true } : {}),
            prompt,
            timeoutMs: askAnswerBoundMs(budget, w.limits?.runMs),
            replies,
            life,
            onStart,
            stillThere: () => pinnedProject(projectPin) === project,
          })
        : await runAsk({
            readDenies,
            claudeBin: this.o.claudeBin,
            cwd: project,
            taskDir: dir,
            mcpConfigPath: path.join(dir, "mcp.json"),
            settingsPath: path.join(dir, "settings.json"),
            mcpConfig: this.replyHost.configFor(reg.token),
            sourceSessionId: b.nativeSessionId,
            forkId,
            continueFork: reuse,
            ...(prepared ? { preparedFork: true } : {}),
            cutAt: point?.uuid,
            model: this.o.model ?? forkModel(this.safeRecords(b.nativeSessionId, b.workdir)),
            prompt,
            timeoutMs: askAnswerBoundMs(budget, w.limits?.runMs),
            env: askEnv(sessionClaudeEnv(this.o.env, b.hostDir, home)),
            ...(this.o.askNoProgressMs !== undefined
              ? { noProgressMs: this.o.askNoProgressMs }
              : {}),
            rules: askRules,
            onStart,
            onEvent: (ev) => {
              if (ev.type === "system" && ev.subtype === "init") {
                const ok =
                  (!runVersion || runVersion(ev.claude_code_version)) &&
                  versionVerdict(askRules, "stream", ev.claude_code_version) !== "unchecked";
                if (ok) slot.versionPending = false;
                else {
                  slot.cancelled ??= "host_version_changed";
                  slot.post?.abort();
                  slot.handle?.cancel();
                  return;
                }
              }
              if (ev.type === "system" && ev.subtype === "init") {
                life.update({ kind: "working", reason: "accepted" });
                if (owner?.copy) life.update({ kind: "working", reason: "read_only_copy" });
                else if (behind)
                  life.update({ kind: "working", reason: "from_last_finished_turn" });
              }
            },
          });
      if (!codex && !this.factsOf(b).stashFork?.(forkId, b.workdir))
        this.log.warn("an Ask copy could not be moved out of the project's session folder", {
          fork_id: forkId,
        });
      if (codex && res.initSessionId && !reuse) {
        forkId = res.initSessionId;
        this.tasks.update(taskId, { native_child_id: forkId });
      }
      if (slot.handle?.pid) this.factsOf(b).removeOwnPid(slot.handle.pid);
      this.tasks.recordUsage(taskId, res.freshTokens, res.usageJson);
      this.tasks.update(taskId, { state: "collecting" });
      if (!slot.cancelled && slot.guard && !guardHolds(slot.guard))
        slot.cancelled = "source_changed";
      if (slot.cancelled === "source_changed") {
        this.log.warn("the shared conversation changed during a question; no answer sent", {
          wake_id: w.wakeId,
        });
        this.tasks.update(taskId, {
          state: "failed",
          ended_at: this.now(),
          error: "session_state_unknown",
        });
        if (reuse) this.tasks.voidFork(key);
        io.wire.set({ phase: "unreachable", reason: "session_state_unknown" });
        life.finish(failed("session_state_unknown"));
        await io.finish({ outcome: "no_reply", delivery: "dropped" });
        return;
      }
      if (!slot.cancelled && !codex) {
        const out = (res as { run?: { stdout?: unknown } }).run?.stdout;
        const pick = pickAnswer(slot.calls ?? [], typeof out === "string" ? parseStream(out) : []);
        if (pick.kind !== "answer")
          this.log.warn("an Ask run ended without a whole answer", {
            wake_id: w.wakeId,
            why: pick.kind,
          });
        if (pick.kind === "answer")
          await this.postReply(w, b, task, slot, pick.text, replies, life);
        else if (res.status.kind === "done")
          await this.postReply(w, b, task, slot, NO_ANSWER_LINE[pick.kind], replies, life);
      } else if (
        !slot.cancelled &&
        codex &&
        res.status.kind === "done" &&
        !replies.some((x) => x !== "")
      )
        await this.postReply(w, b, task, slot, NO_ANSWER_LINE.none, replies, life);
      let forkSettled = false;
      const settleFork = (): void => {
        if (forkSettled || slot.cancelled) return;
        forkSettled = true;
        if (!owner && res.initSessionId === forkId && res.status.kind === "done") {
          keptFork = true;
          if (reuse) this.tasks.touchFork(key, this.now());
          else
            this.tasks.putFork({
              fork_key: key,
              source_session: b.nativeSessionId,
              conversation_id: w.conversationId,
              level: "ask",
              native_child_id: forkId,
              checkpoint_bytes: bytes,
              grants_json: task.grants_json,
              policy_epoch: 0,
              created_at: this.now(),
              last_used_at: this.now(),
              state: "active",
            });
        } else if (reuse) this.tasks.voidFork(key);
      };
      if (slot.kept) {
        settleFork();
        unlock();
        reg?.unregister();
        free?.();
        const k = await slot.kept;
        if (k === "held") return;
        if (k === "given_up") slot.cancelled ??= "post_failed";
      }
      if (slot.cancelled === "post_failed") {
        this.tasks.update(taskId, { state: "failed", ended_at: this.now(), error: slot.cancelled });
        life.finish(failed("post_failed"));
        await io.finish({
          outcome: "no_reply",
          delivery: "no_reply",
          deliveryReason: "post_failed",
          error: "The answer could not be sent.",
        });
        return;
      }
      if (slot.cancelled === "part_recalled" && io.restart?.() === true) {
        this.tasks.update(taskId, {
          state: "cancelled",
          ended_at: this.now(),
          error: slot.cancelled,
        });
        life.finish(failed("cancelled"), { quiet: true });
        return;
      }
      if (slot.cancelled) {
        this.tasks.update(taskId, {
          state: "cancelled",
          ended_at: this.now(),
          error: slot.cancelled,
        });
        if (slot.cancelled === "permission_changed")
          io.wire.set(
            deviceStatus({ phase: "stopped", reason: "permission_changed" }, this.grantsSupported),
          );
        life.finish(failed("cancelled"));
        const quit = slot.cancelled === "shutting_down" && !io.aborted();
        await io.finish({
          outcome: "no_reply",
          delivery: io.aborted() || slot.cancelled === "share_stopped" ? "disconnected" : "dropped",
          ...(slot.cancelled === "share_stopped"
            ? { deliveryReason: "share_stopped" as const }
            : {}),
          ...(quit
            ? { delivery: "no_reply" as const, deliveryReason: "interrupted" as const }
            : {}),
        });
        return;
      }
      settleFork();
      await this.end(taskId, res.status, replies, life, io, res.status.kind === "done");
    } catch (err) {
      if (err instanceof AskBoundaryRefused) {
        this.log.info("Ask held for this project", { reason: err.code, detail: err.detail });
        this.tasks.update(taskId, { state: "failed", ended_at: this.now(), error: err.code });
        io.wire.set({ phase: "unreachable", reason: err.code });
        life.finish(failed(err.code));
        await io.finish({ outcome: "no_reply", delivery: "unsupported" }).catch(() => undefined);
        return;
      }
      this.log.error("ask task failed", { wake_id: w.wakeId, error: errorMessage(err) });
      const folder = isFileSystemError(err);
      this.tasks.update(taskId, {
        state: "failed",
        ended_at: this.now(),
        error: folder ? "no_work_folder" : "internal",
      });
      life.finish(failed(folder ? "no_work_folder" : "crashed"));
      await io
        .finish({
          outcome: "error",
          delivery: "no_reply",
          error: folder ? failed("no_work_folder").detail! : "internal error",
        })
        .catch(() => undefined);
    } finally {
      const ended = this.tasks.get(taskId);
      if (copyId && !keptFork) this.discardCodexCopy(copyId, ended?.native_child_id, runDir);
      const child = ended?.native_child_id;
      if (owner && child) this.purgeOwnerCopy(b, child, runDir);
      else if (child && ended) this.purgeIfShareEnded(b, ended, keptFork ? key : undefined, runDir);
      unlock();
      if (watch) clearInterval(watch);
      reg?.unregister();
      this.cleanup(taskId);
      this.running.delete(w.wakeId);
      life.close();
    }
  }

  private readonly forkLocks = new Map<string, Promise<void>>();

  private async lockFork(key: string): Promise<() => void> {
    const before = this.forkLocks.get(key) ?? Promise.resolve();
    let open!: () => void;
    const mine = new Promise<void>((r) => (open = r));
    const tail = before.then(() => mine);
    this.forkLocks.set(key, tail);
    await before;
    return () => {
      open();
      if (this.forkLocks.get(key) === tail) this.forkLocks.delete(key);
    };
  }

  private shareEnded(b: BindingRecord): boolean {
    const now = this.o.binding();
    return (
      !now?.confirmed ||
      (now.stopped !== undefined && !this.stopIsSwitch(now)) ||
      now.nativeSessionId !== b.nativeSessionId
    );
  }

  private purgeIfShareEnded(
    b: BindingRecord,
    t: TaskRow,
    keptKey: string | undefined,
    dir: string | undefined,
  ): void {
    if (!this.shareEnded(b) || !t.native_child_id) return;
    try {
      if (!this.factsOf(b).purgeFork(t.native_child_id, b.workdir, dir)) return;
      if (keptKey) this.tasks.markForkPurged(keptKey);
      else this.tasks.markStrayPurged(t, this.now());
    } catch (err) {
      this.log.warn("could not remove a friend's copy after the share ended", {
        error: errorMessage(err),
      });
    }
  }

  private discardCodexCopy(copyId: string, forkId: string | null | undefined, dir?: string): void {
    const facts = this.o.codexFacts;
    if (!facts) return;
    try {
      if (forkId && forkId !== copyId) facts.purgeFork(forkId, undefined, dir);
      if (facts.purgeCopy?.(copyId, dir)) forgetCodexCopy(codexCopyLedger(this.o.agentDir), copyId);
    } catch (err) {
      this.log.warn("private copy not removed", { error: errorMessage(err) });
    }
  }

  sweepCodexCopies(): void {
    const facts = this.o.codexFacts;
    const src = this.o.codexHome;
    if (!facts?.purgeCopy || !src) return;
    const home = dirNow(src);
    const parentOf = (forkId: string): string | undefined => {
      try {
        const f = findRollout(home, forkId);
        const head = f
          ? readRolloutLines(f).find((r) => r.type === "session_meta")?.payload
          : undefined;
        return typeof head?.forked_from_id === "string" ? head.forked_from_id : undefined;
      } catch {
        return undefined;
      }
    };
    const inUse = new Set<string>();
    for (const f of this.tasks.forks())
      if (f.state === "active") {
        const p = parentOf(f.native_child_id);
        if (p) inUse.add(p);
      }
    for (const t of this.tasks.unfinished())
      if (t.native_child_id) {
        inUse.add(t.native_child_id);
        const p = parentOf(t.native_child_id);
        if (p) inUse.add(p);
      }
    try {
      const r = sweepCodexCopies({
        ledgerFile: codexCopyLedger(this.o.agentDir),
        keep: (id) => inUse.has(id),
        purge: (id) => facts.purgeCopy!(id),
      });
      if (r.removed.length)
        this.log.info("private copies a crash left were removed", { count: r.removed.length });
    } catch (err) {
      this.log.warn("private copies not swept", { error: errorMessage(err) });
    }
  }

  private async runCodexAsk(a: {
    w: TaskWake;
    b: BindingRecord;
    task: TaskRow;
    slot: { handle?: RunHandle; cancelled?: string; post?: AbortController };
    dir: string;
    continueThreadId: string | undefined;
    sourceThreadId: string;
    behind: boolean;
    readOnlyCopy?: boolean;
    prompt: string;
    timeoutMs: number;
    replies: string[];
    life: RunLifecycle;
    onStart: (h: RunHandle) => void;
    stillThere?: () => boolean;
  }): Promise<{
    status: MaStatus;
    initSessionId: string | undefined;
    freshTokens: number | undefined;
    usageJson: string | undefined;
  }> {
    if (this.o.codexFeatureCheck && !(await this.o.codexFeatureCheck())) {
      this.log.warn("codex feature list differs from the recorded one");
      return {
        status: failed("host_config"),
        initSessionId: undefined,
        freshTokens: undefined,
        usageJson: undefined,
      };
    }
    const moved = {
      status: failed("project_gone"),
      initSessionId: undefined,
      freshTokens: undefined,
      usageJson: undefined,
    };
    if (a.stillThere && !a.stillThere()) return moved;
    const codexHome = this.o.codexHome === undefined ? undefined : dirNow(this.o.codexHome);
    if (!codexHome || !this.o.codexFacts)
      return {
        status: failed("host_config"),
        initSessionId: undefined,
        freshTokens: undefined,
        usageJson: undefined,
      };
    const taskHome = path.join(a.dir, "home");
    const tmpDir = path.join(a.dir, "tmp");
    fs.mkdirSync(taskHome, { recursive: true, mode: 0o700 });
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const denyFiles = codexSecretFiles(a.b.workdir);
    if (!denyFiles)
      return {
        status: failed("host_config"),
        initSessionId: undefined,
        freshTokens: undefined,
        usageJson: undefined,
      };
    let gitView: string | undefined;
    try {
      gitView = prepareAskGitView(a.b.workdir, path.join(a.dir, "gitview"), denyFiles);
    } catch (err) {
      this.log.warn("git view not made; the fork runs without git", { error: errorMessage(err) });
      gitView = undefined;
    }
    if (a.stillThere && !a.stillThere()) return moved;
    const devRoots = codexDevRootsNow(this.o.home ?? hostContext().home, "ask");
    const srcLines = lineageLines(codexHome, a.b.nativeSessionId);
    const model =
      this.o.model ?? threadModel((srcLines ?? []) as unknown as RolloutRecord[])?.model;
    const r = await runCodexTask({
      level: "ask",
      sourceThreadId: a.sourceThreadId,
      continueThreadId: a.continueThreadId,
      cwd: a.b.workdir,
      model,
      denyFiles,
      gitView,
      devRoots,
      codexBin: this.o.codexBin ?? "codex",
      env: codexTaskEnv({
        level: "ask",
        base: this.o.env,
        codexHome,
        taskHome,
        tmpDir,
        ...(gitView ? { gitView: { dir: gitView, workTree: a.b.workdir } } : {}),
      }),
      prompt: a.prompt,
      timeoutMs: a.timeoutMs,
      onStart: (h) => {
        a.onStart(h);
        a.life.update({ kind: "working", reason: "accepted" });
        if (a.readOnlyCopy)
          a.life.update({ kind: "working", reason: "read_only_copy" });
        else if (a.behind) a.life.update({ kind: "working", reason: "from_last_finished_turn" });
      },
      onThread: (id) => {
        if (!a.continueThreadId) this.tasks.update(a.task.task_id, { native_child_id: id });
      },
    });
    const usageJson = r.out.usage ? JSON.stringify(r.out.usage) : undefined;
    const base = {
      initSessionId: r.out.threadId,
      freshTokens: codexFreshTokens(r.out.usage),
      usageJson,
    };
    if (r.run.timedOut) return { ...base, status: { kind: "failed", reason: "timeout" } };
    if (r.run.cancelled) return { ...base, status: { kind: "failed", reason: null } };
    if (r.run.spawnError) return { ...base, status: failed("host_did_not_start") };
    if (r.run.exitCode !== 0 || r.out.failed || !r.out.turnCompleted || !r.out.threadId)
      return { ...base, status: failed("crashed") };
    const lines = lineageLines(codexHome, r.out.threadId);
    const subs = subagentThreads(codexHome, r.out.threadId);
    const verdict = subs.length
      ? ({ ok: false, why: "subagent_started" } as const)
      : lines
        ? checkInventory(rolloutInventory(lines), {
            level: "ask",
            cwd: a.b.workdir,
            codexHome,
            devRoots,
            denyFiles,
            gitView,
            taskTools: [],
          })
        : ({ ok: false, why: "no_rollout" } as const);
    if (!verdict.ok) {
      this.log.warn("codex fork inventory refused", { why: verdict.why });
      return { ...base, status: failed("host_config") };
    }
    if (r.out.reply) await this.postReply(a.w, a.b, a.task, a.slot, r.out.reply, a.replies, a.life);
    return { ...base, status: { kind: "done", reason: null } };
  }

  private async end(
    taskId: string,
    st: MaStatus,
    replies: string[],
    life: RunLifecycle,
    io: TaskIo,
    fromHost: boolean,
  ): Promise<void> {
    const replied = replies.some((x) => x !== "");
    if (st.kind === "done") {
      this.tasks.update(taskId, {
        state: replied ? "replied" : "closed",
        ended_at: this.now(),
        reply_message_ids: JSON.stringify(replies),
      });
      life.finish(st, { fromHost, treeAlive: false });
      await io.finish({ outcome: replied ? "replied" : "no_reply", delivery: "fork" });
      return;
    }
    const timeout = st.reason === "timeout";
    this.tasks.update(taskId, {
      state: "failed",
      ended_at: this.now(),
      error: st.reason ?? "failed",
      reply_message_ids: JSON.stringify(replies),
    });
    const t = life.finish(st);
    const w = toWire(t);
    await io.finish({
      outcome: replied ? "replied" : "error",
      delivery: "fork",
      ...(replied
        ? {}
        : {
            error: timeout ? "The request ran out of time." : (w?.detail ?? "The request failed."),
          }),
    });
  }

  private relays(w: TaskWake, task: TaskRow, text: string): boolean {
    return task.lane === OWNER_COPY_LANE && w.conversationType === "group" && text.includes("@");
  }

  private async ownerCopyMentions(
    w: TaskWake,
    task: TaskRow,
    slot: { post?: AbortController },
    text: string,
  ): Promise<{ ok: boolean; mentions: string[] }> {
    if (!this.relays(w, task, text)) return { ok: true, mentions: [] };
    const r = await relayMentions(
      this.o.rt.api,
      w.conversationId,
      this.o.rt.actorId,
      this.o.ownerId?.(),
      text,
      REPLY_POST_TIMEOUT_MS,
      slot.post?.signal,
    );
    if (!r.ok)
      this.log.warn("owner copy: the member list could not be read; the answer names nobody", {
        wake_id: w.wakeId,
      });
    return r;
  }

  private async postReply(
    w: TaskWake,
    b: BindingRecord,
    task: TaskRow,
    slot: {
      cancelled?: string;
      handle?: RunHandle;
      post?: AbortController;
      guard?: SourceGuard;
      kept?: Promise<KeptResult>;
      versionPending?: boolean;
    },
    text: string,
    replies: string[],
    life: RunLifecycle,
  ): Promise<ReplyOutcome> {
    const no: ReplyOutcome = { ok: false, why: "it cannot be sent" };
    if (slot.cancelled || slot.versionPending || replies.length > 0) return no;
    if (slot.guard && !guardHolds(slot.guard)) {
      slot.cancelled = "source_changed";
      slot.handle?.cancel();
      return no;
    }
    replies.push("");
    let entry: KeptReply | undefined;
    try {
      const m = maskSecrets(text, MASKED_ANSWER);
      if (m.count > 0) {
        this.bs.addHeld({
          id: newId(),
          wake_id: w.wakeId,
          chat_id: w.conversationId,
          conversation_id: w.conversationId,
          kind: "notice",
          text: null,
          file_path: null,
          reply_to: null,
          detail: maskedNotice(m, { askerName: quoteName(w.senderName) }),
        });
      }
      life.update({ kind: "working", reason: "replying" });
      const content = askAnswerContent(m);
      entry = {
        wake_id: w.wakeId,
        task_id: task.task_id,
        client_msg_id: newId(),
        body: {
          type: "text",
          content:
            w.conversationType === "group" && task.lane !== OWNER_COPY_LANE
              ? withoutMentions(content)
              : content,
          mentions: [],
          mention_all: false,
          reply_to: w.messageId,
        },
        wake: w,
        since: this.now(),
        binding: b,
        ...(this.relays(w, task, content) ? { mentions_due: true } : {}),
      };
      this.putKept(entry);
      try {
        const id = await this.offerKept(entry, b, task, slot);
        replies[0] = id ?? "sent";
        return { ok: true, messageId: id };
      } catch (err) {
        const cutByStop =
          slot.cancelled === "shutting_down" && !(err instanceof ApiError && err.fromServer);
        if (!cutByStop && (slot.cancelled || !serverUnreachable(err))) throw err;
        if (this.unsaved.has(entry)) this.putKept(entry);
        const saved = !this.unsaved.has(entry);
        this.log.warn("the server could not take the task reply; it is offered again", {
          wake_id: w.wakeId,
          saved_on_disk: saved,
          error: errorMessage(err),
        });
        replies[0] = "kept";
        slot.kept = this.keepPosting(entry, b, task, slot, replies);
        return { ok: false, why: saved ? KEPT_WHY : KEPT_UNSAVED_WHY };
      }
    } catch (err) {
      this.log.warn("task reply not sent", { wake_id: w.wakeId, error: errorMessage(err) });
      if (entry) this.dropKept(entry);
      replies.length = 0;
      slot.cancelled ??= "post_failed";
      slot.handle?.cancel();
      return no;
    }
  }

  private async offerKept(
    e: KeptReply,
    b: BindingRecord,
    task: TaskRow,
    slot: Slot,
    keep?: { until: number; hit?: boolean },
  ): Promise<string | null> {
    if (e.mentions_due) {
      const r = await this.ownerCopyMentions(e.wake, task, slot, String(e.body.content));
      this.amendKept(e, { body: { ...e.body, mentions: r.mentions }, mentions_due: !r.ok });
    }
    let id: string | null;
    try {
      id = await this.postOnce(e.wake, b, task, slot, e.body, e.client_msg_id, keep);
    } catch (first) {
      if (!(first instanceof ApiError && first.fromServer && refusesReplyTo(first))) throw first;
      const body = { ...e.body };
      delete body.reply_to;
      this.amendKept(e, { body, client_msg_id: newId() });
      id = await this.postOnce(e.wake, b, task, slot, e.body, e.client_msg_id, keep);
    }
    this.amendKept(e, { posted: true, body: {} });
    return id;
  }

  private saveKept(write?: (box: ReplyOutbox) => void): boolean {
    try {
      const box = this.outbox();
      for (const gone of this.undropped) {
        box.remove(gone);
        this.undropped.delete(gone);
      }
      write?.(box);
      return true;
    } catch (err) {
      this.log.warn("could not write the kept answers on this computer", {
        error: errorMessage(err),
      });
      return false;
    }
  }

  private putKept(e: KeptReply): void {
    if (this.saveKept((box) => box.put(e))) this.unsaved.delete(e);
    else this.unsaved.add(e);
  }
  private readonly unsaved = new Set<KeptReply>();

  private amendKept(e: KeptReply, f: Partial<KeptReply>): void {
    const key = e.client_msg_id;
    Object.assign(e, f);
    if (e.posted) this.unsaved.delete(e);
    this.saveKept((box) => box.replace(key, e));
  }

  private dropWhere(gone: (e: KeptReply) => boolean): void {
    for (const e of this.unsaved) if (gone(e)) this.unsaved.delete(e);
    this.undropped.add(gone);
    this.saveKept();
  }
  private dropKept(e: KeptReply): void {
    this.dropWhere((x) => x.client_msg_id === e.client_msg_id);
  }
  private readonly undropped = new Set<(e: KeptReply) => boolean>();

  deliveryClosed(wakeId: string): void {
    this.dropWhere((e) => !!e.posted && e.wake_id === wakeId);
  }

  async postOnce(
    w: TaskWake,
    b: BindingRecord,
    task: TaskRow,
    slot: Slot,
    body: Record<string, unknown>,
    clientMsgId?: string,
    keep?: { until: number; hit?: boolean },
  ): Promise<string | null> {
    const store = this.o.grants();
    const ac = new AbortController();
    slot.post = ac;
    const allowedNow = (lw: LockWaiter): boolean | "busy" => {
      if (keep && this.now() >= keep.until) return !(keep.hit = true);
      const sameShare = this.sameShare(b) && (!keep || !this.o.binding()?.stopped);
      const ok =
        sameShare &&
        (task.lane === OWNER_COPY_LANE
          ? !slot.cancelled && this.ownerCopyHolds(w, b)
          : !!store &&
            store.checkNow(
              () => store.withLock(() => !slot.cancelled && this.stillAllowed(w, b, task)),
              lw,
            ));
      if (ok === "busy") return ok;
      if (!ok) slot.cancelled ??= this.shareEnded(b) ? "share_stopped" : "permission_changed";
      return ok;
    };
    const res = await postWithRetry(
      (clientMsgId) =>
        this.o.rt.api.request("POST", `/v1/conversations/${w.conversationId}/messages`, {
          maxRetries: 0,
          beforeSend: allowedNow,
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(REPLY_POST_TIMEOUT_MS)]),
          body: { v: 1, client_msg_id: clientMsgId, ...body, wake_id: w.wakeId },
        }),
      { signal: ac.signal, stop: () => !!slot.cancelled, ...(clientMsgId ? { clientMsgId } : {}) },
    );
    return (res.data as { message?: { id?: string } })?.message?.id ?? null;
  }

  private async askerMark(w: TaskWake): Promise<string> {
    const asker = `${w.senderId.toLowerCase()}|${(w.originHumanId ?? "").toLowerCase()}`;
    if (w.conversationType !== "group") return asker;
    try {
      const res = await this.o.rt.api.request("GET", `/v1/conversations/${w.conversationId}`, {
        maxRetries: 0,
        signal: AbortSignal.timeout(REPLY_POST_TIMEOUT_MS),
      });
      const data = res.data as {
        conversation?: { min_available_seq?: unknown };
        members?: Array<{ actor?: { id?: unknown }; joined_at?: unknown }>;
      };
      const members = data?.members;
      if (!Array.isArray(members) || members.length === 0) throw new Error("no members");
      const floor = data.conversation?.min_available_seq;
      if (typeof floor !== "number") throw new Error("no history floor");
      const list = members
        .map((m) => `${String(m.actor?.id ?? "").toLowerCase()}@${String(m.joined_at ?? "")}`)
        .sort()
        .join(",")
        .concat(`\nfloor=${floor}`);
      return `${asker}\n${crypto.createHash("sha256").update(list).digest("hex")}`;
    } catch {
      return `${asker}\nunknown-${crypto.randomUUID()}`;
    }
  }

  private outbox(): ReplyOutbox {
    return new ReplyOutbox(this.o.rt.store, this.now, (key) =>
      this.log.warn("the kept answers on this computer were damaged: set aside for a day", { key }),
    );
  }

  private replyKeepMs(): number {
    return this.o.replyKeepMs ?? REPLY_KEEP_MS;
  }

  private sweepDamagedKept(): void {
    try {
      this.outbox().sweepDamaged(this.replyKeepMs());
    } catch (err) {
      this.log.debug("could not sweep the damaged kept answers yet", { error: errorMessage(err) });
    }
  }

  private async keepPosting(
    e: KeptReply,
    b: BindingRecord,
    task: TaskRow,
    slot: Slot,
    replies?: string[],
  ): Promise<KeptResult> {
    const keep = { until: e.since + this.replyKeepMs(), hit: false };
    const givenUp = (): KeptResult => {
      this.dropKept(e);
      this.log.warn("task reply given up: the server could not take it in time", {
        wake_id: e.wake_id,
      });
      return "given_up";
    };
    const held = (): boolean =>
      !slot.takenBack && (this.stopping || slot.cancelled === "shutting_down");
    for (let wait = 1000; ; wait = Math.min(wait * 2, 30_000)) {
      if (held()) return "held";
      if (slot.cancelled) {
        this.dropKept(e);
        return "stopped";
      }
      if (this.now() >= keep.until) return givenUp();
      if (this.unsaved.has(e)) this.putKept(e);
      const lastWait = keep.until - this.now() < wait;
      await new Promise<void>((r) => {
        const sig = this.keepWake.signal;
        const done = (): void => {
          clearTimeout(t);
          sig.removeEventListener("abort", done);
          r();
        };
        const t = setTimeout(done, Math.max(0, Math.min(wait, keep.until - this.now())));
        sig.addEventListener("abort", done, { once: true });
      });
      if (this.stopping || slot.cancelled) continue;
      if (lastWait) return givenUp();
      try {
        const id = await this.offerKept(e, b, task, slot, keep);
        if (replies) replies[0] = id ?? "sent";
        this.log.info("task reply posted after the server came back", { wake_id: e.wake_id });
        return "posted";
      } catch (err) {
        if (keep.hit) return givenUp();
        if (held()) return "held";
        if (slot.cancelled || !serverUnreachable(err)) {
          this.dropKept(e);
          this.log.warn("task reply not sent", { wake_id: e.wake_id, error: errorMessage(err) });
          return slot.cancelled ? "stopped" : "given_up";
        }
      }
    }
  }

  private resumeKept(): void {
    this.sweepDamagedKept();
    for (const e of this.outbox().list()) {
      const task = this.tasks.get(e.task_id);
      if (!e.binding || !task || this.resumed.has(e.wake_id)) {
        if (!this.resumed.has(e.wake_id)) this.dropKept(e);
        continue;
      }
      if (e.posted) {
        this.resumed.set(e.wake_id, Promise.resolve("posted"));
        if (this.now() - e.since >= this.replyKeepMs()) this.dropKept(e);
        continue;
      }
      const slot: Slot = {};
      this.running.set(e.wake_id, slot);
      const p = this.keepPosting(e, e.binding, task, slot)
        .catch((): KeptResult => "given_up")
        .finally(() => {
          if (this.running.get(e.wake_id) === slot) this.running.delete(e.wake_id);
        });
      this.resumed.set(e.wake_id, p);
    }
  }

  keptAfterRestart(wakeId: string, io: TaskIo): Promise<void> | undefined {
    const p = this.resumed.get(wakeId);
    if (!p) return undefined;
    const t = this.tasks.forWake(wakeId);
    if (t) this.tasks.update(t.task_id, { notified: 1 });
    return p.then(async (k) => {
      if (k === "held") return;
      this.resumed.delete(wakeId);
      if (t)
        this.tasks.update(t.task_id, {
          state: k === "posted" ? "replied" : k === "given_up" ? "failed" : "cancelled",
          ended_at: this.now(),
          ...(k === "posted" ? {} : { error: k === "given_up" ? "post_failed" : "cancelled" }),
        });
      if (k === "posted") return void (await io.finish({ outcome: "replied", delivery: "fork" }));
      if (k === "given_up")
        return void (await io.finish({
          outcome: "no_reply",
          delivery: "no_reply",
          deliveryReason: "post_failed",
          error: "The answer could not be sent.",
        }));
      await io.finish({ outcome: "no_reply", delivery: "dropped" });
    });
  }

  recover(): TaskRow[] {
    const out: TaskRow[] = [];
    for (const t of this.tasks.unfinished()) {
      if (t.lane !== "fork" && t.lane !== OWNER_COPY_LANE) continue;
      if (
        t.pid &&
        (t.state === "running" || t.state === "collecting") &&
        (this.provenOurs(t) ||
          (!processInfo(t.pid).alive &&
            orphanGroupIsOurs({
              pid: t.pid,
              procStart: t.proc_start,
              maxRunMs: RUN_GUARD_MS + 60_000,
            })))
      ) {
        try {
          killGroup(t.pid, "SIGKILL");
        } catch {
        }
      }
      const never = t.state === "admitted" || (t.state === "preparing" && !t.pid);
      this.tasks.update(t.task_id, {
        state: never ? "failed" : "unknown",
        ended_at: this.now(),
        error: never ? "did_not_start" : "restart",
      });
      if (t.fork_key) this.tasks.voidFork(t.fork_key);
      if (t.level === "sandbox" && t.fork_key) this.sandbox.records.markStale(t.fork_key);
      out.push(this.tasks.get(t.task_id)!);
    }
    this.sweepCodexCopies();
    this.resumeKept();
    return out;
  }

  private provenGone(t: TaskRow): boolean {
    if (!t.pid) return true;
    const p = processInfo(t.pid);
    if (!p.alive) return true;
    return (
      t.proc_start !== null &&
      p.startEpochMs !== undefined &&
      Math.abs(p.startEpochMs - t.proc_start) > IDENTITY_TOLERANCE_MS
    );
  }

  private provenOurs(t: TaskRow): boolean {
    if (!t.pid || t.proc_start === null || !t.exe) return false;
    const p = processInfo(t.pid);
    return (
      p.alive &&
      p.startEpochMs !== undefined &&
      Math.abs(p.startEpochMs - t.proc_start) <= IDENTITY_TOLERANCE_MS &&
      p.exe === t.exe
    );
  }

  answerUnknownOnce(messageId: string, wakeId: string): "answer" | "answered" | "none" {
    const t = this.tasks.forMessage(messageId) ?? this.tasks.forWake(wakeId);
    if (!t || t.state !== "unknown") return "none";
    if (t.notified) return "answered";
    this.tasks.update(t.task_id, { notified: 1 });
    return "answer";
  }

  supersedeUnknown(messageId: string): void {
    const t = this.tasks.forMessage(messageId);
    if (t && t.state === "unknown" && !t.notified) this.tasks.update(t.task_id, { notified: 1 });
  }

  hasTaskFor(messageId: string, wakeId: string): boolean {
    return !!(this.tasks.forMessage(messageId) ?? this.tasks.forWake(wakeId));
  }

  static readonly INTERRUPTED =
    "Interrupted: Baoboo restarted while working on this. It may have done part of it, and it was not run again. Ask again if you still need it.";

  sweepForks(): number {
    this.sweepDamagedKept();
    const b = this.o.binding();
    const store = this.o.grants();
    const view = store?.read();
    const live = new Set(
      view?.state === "ok" && !view.effective?.stopped ? [...liveGrantRows(view)] : [],
    );
    let n = 0;
    this.sandbox.sweep(
      new Set(this.tasks.unfinished().flatMap((t) => (t.fork_key ? [t.fork_key] : []))),
    );
    for (const f of this.tasks.forks()) {
      if (this.tasks.unfinished().some((t) => t.fork_key === f.fork_key)) continue;
      if (this.tasks.unknownOnFork(f.fork_key).some((t) => !this.provenGone(t))) continue;
      let grants: Array<{ grant_id: string; rev: number }> = [];
      try {
        grants = JSON.parse(f.grants_json) as typeof grants;
      } catch {
        grants = [];
      }
      const granted = grants.length > 0 && grants.every((g) => live.has(`${g.grant_id}:${g.rev}`));
      const old = this.now() - f.last_used_at >= TASK_LIMITS.sandbox_retention_ms;
      if (f.state === "active" && granted && !old) {
        this.factsOf(b).stashFork?.(f.native_child_id, b?.workdir);
        continue;
      }
      if (this.factsOf(b).purgeFork(f.native_child_id, b?.workdir)) {
        this.tasks.markForkPurged(f.fork_key);
        n++;
      }
    }
    for (const t of this.tasks.unnamedCodexForks()) {
      if (!this.provenGone(t) || !t.source_session || !this.o.codexFacts?.forksOf) continue;
      if (
        this.tasks
          .unfinished()
          .some((u) => u.host === "codex" && u.source_session === t.source_session)
      )
        continue;
      const known = this.tasks.knownChildIds();
      const found = this.o.codexFacts.forksOf(
        t.source_session,
        (t.started_at ?? t.admitted_at) - 2000,
        `task=${t.task_id}`,
      );
      const ids = found.ours.filter((id) => !known.has(id));
      if (!ids.every((id) => this.o.codexFacts!.purgeFork(id, undefined))) continue;
      if (found.others > 0)
        this.log.warn(
          "an interrupted Codex fork could not be told from other forks of its thread; those were left alone",
          {
            task_id: t.task_id,
            others: found.others,
          },
        );
      this.tasks.markStrayPurged({ ...t, native_child_id: `unnamed:${t.task_id}` }, this.now());
      n++;
    }
    for (const t of this.tasks.strayForks()) {
      if (!this.provenGone(t)) continue;
      const facts = this.factsOfHost(t.host);
      if (facts.purgeFork(t.native_child_id!, b?.workdir)) {
        this.tasks.markStrayPurged(t, this.now());
        n++;
      }
    }
    return n;
  }

  holdersOutside(friends: ReadonlySet<string>): string[] | undefined {
    const g = this.o.grants();
    if (!g) return [];
    try {
      const v = g.read();
      if (v.state === "missing") return [];
      if (v.state !== "ok") return undefined;
      if (v.effective?.stopped) return [];
      const owner = v.document?.owner_id.toLowerCase();
      return [
        ...new Set(
          v
            .effective!.grants.map((x) => x.grantee.toLowerCase())
            .filter((id) => id !== owner && !friends.has(id)),
        ),
      ];
    } catch {
      return undefined;
    }
  }

  async revokeGrantee(
    actorId: string,
    ownerRemoved?: { baoboo_id: string },
  ): Promise<{
    revoked: Array<{ name: string; baoboo_id: string }>;
    complete: boolean;
    removalSeqs: number[];
  }> {
    const g = this.o.grants();
    const key = this.o.deviceKey;
    if (!g || !key) return { revoked: [], complete: true, removalSeqs: [] };
    const id = actorId.toLowerCase();
    const out: Array<{ name: string; baoboo_id: string }> = [];
    let complete = true;
    const removalSeqs: number[] = [];
    const revokedIds = new Set<string>();
    try {
      await g.whenLocked(() => {
        const before = g.read();
        const seqBefore = before.state === "ok" ? before.log_seq : Infinity;
        const v = before;
        if (v.state === "damaged" || v.state === "rolled_back") complete = false;
        if (v.state === "ok" && !v.effective?.stopped)
          for (const x of v.effective!.grants.filter((y) => y.grantee === id))
            if (
              g.narrow(key, { kind: "revoke", grant_id: x.grant_id }, { via: "friend_removed" }).ok
            ) {
              out.push({ name: x.grantee_name, baoboo_id: x.grantee_baoboo_id });
              revokedIds.add(x.grant_id);
            } else complete = false;
        if (ownerRemoved && complete) {
          const now = g.read();
          if (
            now.state === "ok" &&
            !now.effective?.stopped &&
            now.effective!.audiences.some((r) => !r.excluded.some((p) => p.actor_id === id)) &&
            !g.narrow(
              key,
              { kind: "audience_exclude", actor_id: id, baoboo_id: ownerRemoved.baoboo_id },
              { via: "friend_removed" },
            ).ok
          )
            complete = false;
        }
        if (ownerRemoved) {
          const after = g.read();
          for (const e of after.log?.body.entries ?? [])
            if (
              e.seq > seqBefore &&
              ((e.kind === "audience_exclude" && e.actor_id === id) ||
                (e.kind === "revoke" && revokedIds.has(e.grant_id)))
            )
              removalSeqs.push(e.seq);
        }
      });
    } catch (err) {
      complete = false;
      this.log.warn("could not revoke a removed friend's access", { error: errorMessage(err) });
    }
    try {
      this.sweepForks();
    } catch (err) {
      complete = false;
      this.log.warn("could not purge a removed friend's copies", { error: errorMessage(err) });
    }
    return { revoked: out, complete, removalSeqs };
  }

  async readmitRemoved(actorId: string, seqs: readonly number[]): Promise<number | undefined> {
    const g = this.o.grants();
    const key = this.o.deviceKey;
    if (!g || !key) return 0;
    const id = actorId.toLowerCase();
    let n = 0;
    let ok = true;
    try {
      await g.whenLocked(() => {
        for (const pass of ["revoke", "audience_exclude"] as const)
          for (const seq of seqs) {
            const v = g.read();
            if (v.state !== "ok" || !v.document) {
              ok = v.state === "missing";
              return;
            }
            const entries = (v.log?.body.entries ?? []).filter(
              (e) => e.seq > v.document!.folded_rev_seq,
            );
            const x = entries.find((e) => e.seq === seq);
            if (!x || x.kind !== pass) continue;
            const cancelled = entries.some(
              (e) =>
                (e.kind === "audience_readmit" && e.exclude_seq === seq) ||
                (e.kind === "grant_readmit" && e.revoke_seq === seq),
            );
            if (cancelled) continue;
            let entry: Parameters<typeof g.narrow>[1];
            if (x.kind === "revoke") {
              if (!v.document.grants.some((y) => y.grant_id === x.grant_id && y.grantee === id))
                continue;
              entry = { kind: "grant_readmit", grant_id: x.grant_id, revoke_seq: seq };
            } else {
              if (x.actor_id !== id) continue;
              entry = { kind: "audience_readmit", actor_id: id, exclude_seq: seq };
            }
            const r = g.narrow(key, entry, { via: "owner_add_back" });
            if (r.ok) n++;
            else ok = false;
          }
      });
    } catch (err) {
      ok = false;
      this.log.warn("could not let an added-back friend ask again", { error: errorMessage(err) });
    }
    return ok ? n : undefined;
  }

  cleanup(taskId: string): void {
    try {
      fs.rmSync(taskDirFor(this.o.agentDir, taskId), { recursive: true, force: true });
    } catch {
    }
  }

  stopChecks(): void {
    this.o.levels?.stop?.();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const e of [...this.unsaved]) this.putKept(e);
    if (this.undropped.size > 0) this.saveKept();
    this.keepWake.abort();
    this.stopChecks();
    for (const [id] of this.running) this.cancel(id, "shutting_down");
    if (this.ownReplyHost) await this.replyHost.stop();
  }

  static stage = taskStatus;
}
