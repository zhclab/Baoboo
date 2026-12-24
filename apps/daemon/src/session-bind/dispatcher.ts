// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ownDropReason } from "./own-drop.js";
import { collaborateNeedsMode, hostNamesPermissionMode } from "@baoboo/protocol";
import fs from "node:fs";
import { FormatHeldError, type FormatHold } from "./format-gate.js";
import { fitAnswer } from "../api/outgoing.js";
import { chainStopHere } from "../core/chain-guard.js";
import { scopedPeek } from "./guard.js";
import { judgedAs } from "../core/peer-admission.js";
import { CODEX_ASK_FOR_FRIENDS } from "../tasks/admission.js";
import { ownerStateNotice } from "../core/owner-pin.js";
import { releaseMismatch, sameWake } from "../core/wakes.js";
import {
  deliveryStateFromLegacy,
  GRANTS_CAPABILITY,
  type OnComputerReason,
} from "@baoboo/protocol";
import {
  mayHandOff,
  reportHandOff,
  reportRelease,
  reportSubReason,
  wasHandedOff,
} from "../core/wake-report.js";
import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  OWNER_ALLOW_WAIT_MS,
  HOST_SESSION_OPEN_TEXT,
  waitingPlaceLine,
  type Message,
  MessageSchema,
  type Wake,
} from "@baoboo/protocol";
import { OWNER_DEVICE_ANSWER_SCHEMA, type OwnerDeviceAnswer } from "@baoboo/protocol";
import { CODRIVE_IN_RELEASE } from "@baoboo/protocol";
import type { ContextMessage } from "@baoboo/protocol";
import type { BoundContextMessage } from "./envelope.js";
import { DELIVERY_DONE_REASON_CAPABILITY, type DoneDeliveryReason } from "@baoboo/protocol";
import { DELIVERY_DONE_REASON_V2_CAPABILITY, DONE_DELIVERY_REASONS_V2 } from "@baoboo/protocol";
import {
  heldCard,
  heldReleaseAllowed,
  lateOrUnsigned,
  LATE_HELD_ALLOW_NOTICE,
  UNCHECKED_HELD_ALLOW_NOTICE,
  UNSIGNED_HELD_ALLOW_NOTICE,
  USED_HELD_ALLOW_NOTICE,
} from "./held-release.js";
import { HeldContentChanged, heldContentSha, heldContentShaFd } from "./held-content.js";
import { IdPins, pinsUnreadableNotice } from "./id-pins.js";
import { ApiError, localError, serverSays } from "../api/errors.js";
import type { KillSwitch } from "../core/kill.js";
import type { Logger } from "../core/logger.js";
import { nullLogger } from "../core/logger.js";
import { attachmentLine } from "../core/origin-block.js";
import type { ClaimP1 } from "../core/p1-wake.js";
import { errorMessage, newId, sleepUnless } from "../core/util.js";
import { queueClearedAt } from "./queue-clear.js";
import { handBack, loadMessage, loadMessageChecked } from "../headless/context.js";
import type { BoundRunExt } from "../headless/executor.js";
import type { WakeRunResult } from "../headless/cli-types.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import {
  PermissionRequestSchema,
  BindingResponseSchema,
  LIMITS,
  formatBaobooId,
  quoteName,
} from "@baoboo/protocol";
import {
  AgentBindingUpdatedPayloadSchema,
  ORIGIN_HUMAN_RELATIONS,
  SessionClaimWakeResponseSchema,
  SignedRosterSchema,
  type Binding,
  type BindingState,
  type PutBindingRequest,
} from "@baoboo/protocol";
import { roleLabel, toWireDelivery, type DeliveryOutcome, type EnvelopeRole } from "./types.js";
import type { SessionProbe } from "./types.js";
import { RETRACTED_MARK, type Store } from "../core/store.js";
import { BindStore, type BindingRecord, type DeliveryRow } from "./bind-store.js";
import {
  FileExists,
  PathRefused,
  type PinnedRoot,
  type SaveRecord,
} from "../core/path-identity.js";
import { buildEnvelope, resumePreamble } from "./envelope.js";
import {
  OwnerPermissionOnce,
  OwnerTurnReplay,
  bytesSha256,
  ownerTurnResumeMode,
  parseDeviceRequest,
  parseDeviceOffRequest,
  takeOwnerDeviceOff,
  ownerDeviceOffLine,
  recordOwnerTurnWake,
  signedPermissionAllows,
  verifyOwnerTurn,
  type OwnerTurnFacts,
  ownerDeviceAllowedLine,
  ownerDeviceNotDoneLine,
} from "./owner-turn.js";
import {
  KIND_LABEL,
  MEMBER_CAP,
  fetchMembers,
  memberCards,
  memberLines,
  relayMentions,
  stillMembers,
} from "../mcp/members.js";
import { StatusReporter } from "../status/reporter.js";
import { apiStatusSink } from "../status/sink.js";
import { rememberLiveStatus } from "../status/local.js";
import {
  classifyClaudeError,
  classifyCodexError,
  failureSentence,
  reasonOfReport,
} from "../status/markers.js";
import { recordHostFailure } from "../status/host-health.js";
import { ownerLine } from "../status/host-failure.js";
import type { StatusReport, StatusSink } from "../status/types.js";
import {
  instructionFileFor,
  OddSettings,
  writeInstructionBlock,
  writeReplyRules,
} from "./effects.js";
import { movedNote } from "../core/drive.js";
import { owedFiles, owedFixes, remembered, settleOwed, type OwedRestore } from "./owed-restore.js";
import {
  MODE_UNREAD_STEP,
  MODE_UNREAD_WAITING,
  effectiveSnapshot,
  isLooser,
  isNamedUnknownMode,
  modeName,
} from "./modes.js";
import type { OwnerHoldReason } from "../tasks/preflight/checks.js";
import { rosterDamagedNotice, rosterRolledBackNotice, RosterStore } from "./roster.js";
import { actionAllowed, admitUnderLock, type GateInput } from "./grants-gate.js";
import { RestrictionIntake } from "./grants-gate.js";
import type { GrantStore, GrantStoreView } from "./grants-store.js";
import { grantHistorySeq } from "./grants-eval.js";
import { readWaiting, writeWaiting } from "./waiting.js";
import { ADDITIONS_HINT, additionsSinceLastStart } from "./roster-audit.js";
import { RosterCoordinator, type NotifyFn, type RosterChannel } from "./roster-sync.js";
import type { DeviceKey } from "../core/keys.js";
import { isUnsafeWorkdir } from "./workdir.js";
import {
  assertAiPathAllowed,
  clipName,
  FILE_NAME_MAX_BYTES,
  numberedName,
  realpathOrNearest,
  plainFilename,
  sha256File,
  writeAiFile,
  READ_ONLY_SENTENCE,
} from "../mcp/files.js";
import {
  MAX_NUMBERED_COPIES,
  ROOM_SENTENCES,
  onlyRecordedAliasLinks,
  saveReceivedFile,
} from "../mcp/received-files.js";
import { transfer } from "../mcp/transfer.js";
import { namedRun } from "../api/run-read.js";
import { aiAreaOfRuntime, ensureConversationDir, type AgentConfig } from "../core/config.js";
import { switchSentence } from "../core/identity.js";
import { scanForOthers as scanSecrets } from "../tasks/secret-unlabelled.js";
import { CodexHost } from "./codex-host.js";
import { OWNER_ASK_FILE_LINE, OWNER_ASK_LINE, ownerAskStep } from "./owner-ask.js";
import {
  OWNER_WAIT_STATUS,
  OwnerLines,
  failLine,
  ownerRoute,
  ownerWaitReason,
  type OwnerRoute,
  type OwnerSessionState,
} from "./owner-route.js";
import type { CodexDeliveryResult, CodexReports } from "./codex-codrive.js";
import type { ResumeRequest, ResumeResult, SessionHost, TurnSnapshot } from "./types.js";
import { WAIT_BOUND_MS } from "./lanes.js";
import { AckTracker } from "./lanes.js";
import { isOwnUseOnly, ownUseOnlySentence, ownUseText } from "../core/linux-limit.js";
import { TaskEngine as TaskEngineClass } from "../tasks/engine.js";
import { scanTurn } from "./turns.js";
import { toWire } from "../status/lifecycle.js";
import type { TaskEngine, TaskIo, TaskWake } from "../tasks/engine.js";
import { applyClaimLimits } from "../tasks/owner-limits.js";
import type { Approvals } from "../tasks/approvals.js";
import { readSeqs, removalRequestKey } from "../tasks/approvals.js";
import { AudienceMemory, attestationFor, groupOpen } from "./grants-audience.js";
import { stopwatchForPoll } from "../core/awake.js";
import {
  dropPending,
  flushPending,
  keepPending,
  readPending,
  registerRunner,
} from "./pending-posts.js";
import { certainlyNotArrived, postThroughWake } from "../tasks/post-retry.js";
import {
  ruleOnStart,
  type ServerHas,
  type Waiting,
  ASK_REPORT_EVERY_MS,
  ASK_STOPS_CAPABILITY,
} from "../ask-rule/index.js";
import { senderOf } from "../headless/touched-files.js";
import { isPinnedOwnersOwn } from "../core/peer-admission.js";

export function friendsFirst<
  E extends { wake: { id: string }; askQueue?: "first" | "after_friends" },
>(order: readonly E[], env: NodeJS.ProcessEnv = process.env, serverHas?: ServerHas): E[] {
  const byId = new Map(order.map((e) => [e.wake.id, e] as const));
  let held: Waiting[] = order.map((e, n) => ({ id: e.wake.id, cls: e.askQueue ?? "first", n }));
  const out: E[] = [];
  while (held.length > 0) {
    const next = ruleOnStart(env, { waiting: [], held, running: [] }, held.length, serverHas);
    if (next.rule === "off") return [...order];
    const w = next.decision;
    if (!w) break;
    out.push(byId.get(w.id)!);
    held = held.filter((x) => x.id !== w.id);
  }
  return out;
}

export const BoundClaimSchema = SessionClaimWakeResponseSchema.extend({
  attempt: z.number().int().optional(),
  roster: SignedRosterSchema.nullable().optional(),
  origin_human_id: z.string().nullish(),
});
export type BoundClaim = z.infer<typeof BoundClaimSchema>;

export function modeOf(
  claim: BoundClaim,
  local: BindingRecord,
  role?: EnvelopeRole,
): "collaborate" | "discuss_only" {
  if (role === "owner_account") return "discuss_only";
  if (serverNarrowsMode(claim.binding?.mode)) return "discuss_only";
  return local.mode === "collaborate" ? "collaborate" : "discuss_only";
}

export function deliveryMode(
  claim: BoundClaim,
  local: BindingRecord,
  role: EnvelopeRole | undefined,
  codrive: boolean = CODRIVE_IN_RELEASE,
): "collaborate" | "discuss_only" {
  if (!codrive && role !== "owner_instruction") return "discuss_only";
  return modeOf(claim, local, role);
}

export function deliveryReadOnly(
  claim: BoundClaim,
  local: BindingRecord,
  role: EnvelopeRole | undefined,
  codrive: boolean = CODRIVE_IN_RELEASE,
): boolean {
  return deliveryMode(claim, local, role, codrive) !== "collaborate";
}

export function attachmentLinesFor(
  attachments: Parameters<typeof attachmentLine>[0][] | undefined,
  mode: "collaborate" | "discuss_only",
): string[] {
  return (attachments ?? []).map((a) =>
    attachmentLine(a, { reason: mode === "discuss_only" ? "chat_only" : undefined }),
  );
}

export function serverNarrowsMode(mode: unknown): boolean {
  return mode !== undefined && mode !== null && mode !== "collaborate";
}

export interface Timings {
  pollMs: number;
  nonceMs: number;
  heldMs: number;
  busyMs: number;
  ownerBusyWaitMs?: number;
  ownerWaitBoundMs?: number;
  turnMs: number;
  unknownMs: number;
  formatWaitMs?: number;
  staleWaitMs: number;
  tickMs: number;
  renewMs: number;
  queuedMs?: number;
  reportEveryMs?: number;
  liveAckMs: number;
  lateWatchMs: number;
  liveReplyAwakeMs?: number;
}
const QUEUED_MS = 23 * 60 * 60_000;

export const DEFAULT_TIMINGS: Timings = {
  pollMs: 500,
  nonceMs: 20_000,
  heldMs: 5 * 60_000,
  busyMs: 10 * 60_000,
  turnMs: 30 * 60_000,
  unknownMs: 45_000,
  staleWaitMs: 60_000,
  tickMs: 1000,
  renewMs: 4 * 60_000,
  liveAckMs: WAIT_BOUND_MS,
  lateWatchMs: LIMITS.lease_total_max_ms,
};

export const LATE_NOTE = "(Delivered late: the conversation was waiting for its owner.)";

export interface SessionClaimsGate {
  confirm(
    b: BindingRecord,
  ): Awaitable<
    { ok: true } | { ok: false; message: string } | { ok: "unavailable"; message: string }
  >;
  admit(b: BindingRecord): Awaitable<"yes" | "no" | "unavailable">;
  release(b: BindingRecord): Awaitable<void>;
}
type Awaitable<T> = T | Promise<T>;

export interface DispatcherOptions {
  rt: AgentRuntime;
  home?: string;
  askCeiling?: () => number | undefined;
  testOnlyFriendLive?: boolean;
  testOnlyOldListWindow?: boolean;
  statusSink?: StatusSink;
  statusHeartbeatMs?: number;
  statusMinIntervalMs?: number;
  approvalInferMs?: number;
  makeHost: (
    b: BindingRecord,
    resumeRunner: (req: ResumeRequest) => Promise<ResumeResult>,
    o?: { owner?: boolean },
  ) => SessionHost;
  resume?: (wake: Wake, ext: BoundRunExt) => Promise<WakeRunResult | undefined>;
  resumeCli?: "claude" | "codex";
  kill?: KillSwitch;
  ownPublicKey?: string;
  deviceKey?: DeviceKey;
  rosterChannel?: RosterChannel;
  pairedAiName?: () => string | undefined;
  notify?: NotifyFn;
  agent?: Pick<AgentConfig, "handle">;
  sessionClaims?: SessionClaimsGate;
  claimsHoldMs?: number;
  rosterWaitMs?: number;
  stopRetryMs?: number;
  rosterSettleMs?: number;
  cancelResume?: (wakeId: string) => void;
  requireRoster?: boolean;
  timings?: Partial<Timings>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: Logger;
  tick?: boolean;
  grantStore?: GrantStore;
  tasks?: TaskEngine;
  ownerAsk?: boolean;
  approvals?: Approvals;
  pairedAiIds?: () => readonly string[];
  sourcePaused?: () => boolean;
  turnEnded?: (sessionId: string, workdir: string, owner?: boolean) => boolean;
  locallyAdmitted?: (version: string | undefined) => boolean;
  uncheckedWhy?: () => OwnerHoldReason;
  uncheckedVersion?: (version: string | undefined) => void;
  onStop?: () => void;
  ownerTurnFile?: (fileId: string, maxBytes: number) => Promise<Uint8Array | null>;
}

const NOTICE_REPEAT_MS = 10 * 60_000;
const claimedLine = (name: string | undefined): string =>
  `${name ? `${quoteName(name)}'s` : "A friend's"} message was not delivered: the shared conversation is also claimed by another of your AIs on this computer. Stop sharing it for one of them in the Baoboo app.`;
const sharedTurnLine = (name: string | undefined): string =>
  `${name ? `${quoteName(name)}'s` : "A friend's"} message arrived together with other input in your conversation, so no answer was sent to them. Check the original message in Baoboo.`;
const busyGaveUpLine = (name: string | undefined): string =>
  `${name ? `${quoteName(name)}'s` : "A friend's"} question went unanswered because your conversation stayed busy for 10 minutes. They can ask again when it is free.`;

interface Entry {
  wake: Wake;
  claim: Promise<BoundClaim | undefined>;
  cancelled: boolean;
  disconnected?: "unbind" | "kill";
  silent?: boolean;
  finished?: boolean;
  redeliver?: boolean;
  heldForVersion?: boolean;
  localVersion?: "dm" | "group";
  gate?: GateInput;
  parkedAt?: number;
  unaddressed?: boolean;
  senderName?: string;
  senderHandle?: string;
  senderId?: string;
  arrivedAt?: number;
  waitShown?: boolean;
  fromOwner?: boolean;
  holdsLine?: boolean;
  beside?: { at: number };
  besideAfter?: string;
  copyRunning?: boolean;
  task?: { kind: "live" | "resume"; taskId: string };
  taskParkedAt?: number;
  grantWait?: boolean;
  seq?: number;
  parkedOnce?: boolean;
  merge?: { text: string; flagged: boolean; messageId: string };
  rerun?: boolean;
  mergedInto?: Entry;
  ended?: Finish;
  recovered?: boolean;
  recoveredFold?: Entry[];
  ownerTurn?: {
    keyId: string;
    signedAt: string;
    facts: OwnerTurnFacts;
    files: string[];
    unsaved: string[];
  };
  ownerTurnChecked?: boolean;
  askQueue?: "first" | "after_friends";
}

type Finish = {
  outcome: "replied" | "no_reply" | "error";
  delivery: DeliveryOutcome;
  flags?: string[];
  error?: string;
  deliveryReason?: DoneDeliveryReason;
};

export const SHARE_WAITS_FOR_STOP =
  "The conversation you shared is not on yet. Baoboo could not close the earlier share's list of who can use this AI on this computer, and it will not start the new share with the old list still open. It keeps trying. If this stays, run this in a terminal on this computer and follow what it says:\n  baoboo access";

const BAOBOO_REPLY_TOOL = /(^|__|\.)im_(send_message|mark_handled)$/;

export function addressedToMe(
  wake: Pick<Wake, "reason" | "addressed">,
  trigger: Pick<Message, "mentions" | "mention_all" | "reply_to">,
  me: string,
  convType: string | undefined,
): boolean {
  if (convType !== "group") return true;
  if (wake.addressed === true) return true;
  if (wake.reason === "dm" || wake.reason === "mention" || wake.reason === "default_responder")
    return true;
  if (trigger.mention_all) return true;
  return (trigger.mentions ?? []).some((m) => m.toLowerCase() === me.toLowerCase());
}

export const NO_OWNER_DETAIL =
  "Not delivered: this AI's owner is not recorded on its computer yet. The owner needs to connect it again.";
export const NOT_OWNER_DETAIL =
  "Not delivered: the owner needs to choose a sharing level for this person on their computer.";

interface HeldFile {
  size: number;
  sha256: string;
  save(
    dest: string,
    opts?: { exclusive?: boolean; record?: SaveRecord },
  ): { path: string; stagingLeftover?: string };
  discard(): void;
}

export function ownerFileLostLine(name: string, why: string): string {
  return why === "the disk is full"
    ? `Your file ${name} could not be saved on this computer (the disk is full), so your AI did not get it. Free some space, then send it again.`
    : `Your file ${name} could not be saved on this computer, so your AI did not get it. Send it again.`;
}

class ReplyNoLongerDue extends Error {
  constructor() {
    super("reply no longer due");
  }
}

function looserModeReason(cur: string | undefined, snapshot: string | null | undefined): string {
  const shared = modeName(effectiveSnapshot(snapshot));
  return `this conversation now lets the AI do more on its own (${modeName(cur)}) than when you shared it (${shared}). Set the conversation back to ${shared}, or share it again, to clear this pause. People still need access to ask`;
}

export const MAP_CAP = 5000;
export function capMap<K, V>(m: Map<K, V>): void {
  while (m.size > MAP_CAP) m.delete(m.keys().next().value as K);
}
export function capSet<K>(m: Set<K>): void {
  while (m.size > MAP_CAP) m.delete(m.values().next().value as K);
}
const normLabel = (l: string | null | undefined): string => (l ?? "").replace(/\s+/g, " ").trim();

export class BindingDispatcher {
  private readonly bs: BindStore;
  private readonly roster: RosterStore;
  private readonly rosters: RosterCoordinator | undefined;
  private readonly parked = new Set<Entry>();
  private readonly taskParked = new Set<Entry>();
  private readonly ownerLines = new OwnerLines();
  private readonly ownerCopyNoted = new Map<string, string>();
  private readonly runningAsks = new Set<Entry>();
  private turns = 0;
  private readonly lastTurn = new Map<string, number>();
  static readonly MERGE_MAX = 20;
  private readonly restrictionIntake = new RestrictionIntake();
  private lastForkSweep = 0;
  private arrivals = 0;
  private lastRosterCounter = 0;
  private heldRetry = new Map<string, { n: number; next: number }>();
  private heldMeta(id: string): HeldMeta {
    try {
      const v = JSON.parse(this.o.rt.store.getKv(`held.meta.${id}`) ?? "{}") as Partial<HeldMeta>;
      return {
        tries: Number(v.tries) || 0,
        noticed: Array.isArray(v.noticed) ? v.noticed : [],
        ...(v.withdrawn ? { withdrawn: true } : {}),
        ...(v.uncheckedSince ? { uncheckedSince: v.uncheckedSince } : {}),
      };
    } catch {
      return { tries: 0, noticed: [] };
    }
  }
  private setHeldMeta(id: string, patch: Partial<HeldMeta>): void {
    const m = { ...this.heldMeta(id), ...patch };
    if (m.uncheckedSince === undefined) delete m.uncheckedSince;
    this.o.rt.store.setKv(`held.meta.${id}`, JSON.stringify(m));
  }
  private notifyHeld(heldId: string, kind: string, msg: string): void {
    const m = this.heldMeta(heldId);
    if (m.noticed.includes(kind)) return;
    this.setHeldMeta(heldId, { noticed: [...m.noticed, kind] });
    this.log.warn("session binding notice", { notice: msg, held_id: heldId });
    void this.notify(msg);
  }
  private syncTicks = 0;
  private readonly log: Logger;
  private readonly t: Timings;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly seen = new Set<string>();
  private readonly queue: Entry[] = [];
  private readonly entries = new Map<string, Entry>();
  private current: Entry | undefined;
  private running = false;
  private checkingSharing = false;
  private runEndedAt = 0;
  private stopped = false;
  private draining = false;
  private confirmRetries: number | undefined;
  private stopRetries: number | undefined;
  private stopRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private owedStopTried = 0;
  private tickTimer: NodeJS.Timeout | undefined;
  private renewTimer: NodeJS.Timeout | undefined;
  private reportTimer: NodeJS.Timeout | undefined;
  private lastState: string | undefined;
  private ticking = false;

  private get grants(): GrantStore | undefined {
    return this.o.grantStore ?? this.o.rt.grantStore;
  }

  constructor(private readonly o: DispatcherOptions) {
    registerRunner(this);
    this.log = o.log ?? o.rt.log ?? nullLogger;
    this.bs = new BindStore(o.rt.store, {
      area: () => aiAreaOfRuntime(o.rt),
      fileRoots: () => o.rt.fileRoots,
    });
    this.roster = new RosterStore(
      o.rt.store,
      o.rt.actorId,
      o.ownPublicKey ?? o.deviceKey?.publicKeyB64,
      o.deviceKey ? { key: o.deviceKey } : {},
    );
    this.rosters = o.deviceKey
      ? new RosterCoordinator({
          rt: o.rt,
          ...(o.pairedAiName ? { pairedAiName: o.pairedAiName } : {}),
          roster: this.roster,
          key: o.deviceKey,
          channel: o.rosterChannel,
          notify: o.notify,
          log: this.log,
          onChanged: () => this.releaseParked(),
          onWaiting: (w) => void this.rosterWaiting(w),
          ...(o.testOnlyOldListWindow ? { testOnlyOldListWindow: true } : {}),
          settleMs: o.rosterSettleMs,
          boundAt: () => {
            const t = this.bs.getBinding()?.boundAt;
            const ms = t ? Date.parse(t) : NaN;
            return Number.isNaN(ms) ? undefined : ms;
          },
        })
      : undefined;
    this.t = { ...DEFAULT_TIMINGS, ...o.timings };
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    o.kill?.on("killed", () => this.disconnectAll("kill"));
  }

  get store(): BindStore {
    return this.bs;
  }

  handles(wake: Wake): boolean {
    return wake.actor_id === this.o.rt.actorId && this.bs.getBinding()?.confirmed === true;
  }

  get queued(): number {
    return this.queue.length + (this.current ? 1 : 0) + this.runningAsks.size;
  }

  start(): void {
    if (this.stopping.signal.aborted) this.stopping = new AbortController();
    this.grants?.open();
    this.lastRosterCounter = this.roster.current()?.counter ?? 0;
    this.recoverUnfinished();
    void this.closeOrphanCards().catch(() => undefined);
    void this.flushKept();
    this.retryOwedRestore();
    const owed = this.bs.getOwed();
    if (owed.length > 0) this.sayOwed(owed);
    this.refreshReplyRules();
    void this.o.approvals?.retryCuts().catch(() => undefined);
    void this.syncWaiting();
    this.noticeAdditions();
    if (this.o.tick !== false) {
      this.tickTimer = setInterval(() => void this.tick(), this.t.tickMs);
      this.tickTimer.unref?.();
    }
    this.renewTimer = setInterval(() => void this.renewAll(), this.t.renewMs);
    this.renewTimer.unref?.();
    clearInterval(this.reportTimer);
    this.reportTimer = setInterval(() => {
      if (this.o.rt.serverHas?.(ASK_STOPS_CAPABILITY)) void this.o.approvals?.reportIndex();
    }, this.t.reportEveryMs ?? ASK_REPORT_EVERY_MS);
    this.reportTimer.unref?.();
  }

  private noticeAdditions(): void {
    try {
      const lines = additionsSinceLastStart(this.o.rt.store, this.roster.history(), this.now());
      if (lines.length === 0) return;
      this.log.info("allowed list: additions since the last start", { lines });
      this.o.notify?.("Baoboo: friends were allowed", `${lines.join("; ")}. ${ADDITIONS_HINT}`);
    } catch (err) {
      this.log.warn("could not report additions to the allowed list", { error: errorMessage(err) });
    }
  }

  private rulesCtx(): { home: string; ai: string } | undefined {
    return this.o.home ? { home: this.o.home, ai: this.o.rt.actorId.toLowerCase() } : undefined;
  }

  private refreshReplyRules(): void {
    try {
      const b = this.bs.getBinding();
      const old = b?.restore.permissions;
      if (!b || !b.confirmed || !old) return;
      const added = writeReplyRules(b.workdir, b.host, this.rulesCtx());
      if (!added || added.rules.length === 0) return;
      this.bs.setBinding({
        ...b,
        restore: { ...b.restore, permissions: { ...old, rules: [...old.rules, ...added.rules] } },
      });
      this.log.info("reply tool rules brought up to date", { added: added.rules.length });
    } catch (err) {
      this.log.warn("could not update the reply tool rules", { error: errorMessage(err) });
    }
  }

  private stopping = new AbortController();
  stop(): void {
    this.stopped = true;
    this.stopping.abort();
    this.rosters?.stop();
    void this.o.tasks?.stop();
    clearInterval(this.tickTimer);
    clearInterval(this.renewTimer);
    clearInterval(this.reportTimer);
    clearTimeout(this.stopRetryTimer);
    this.o.onStop?.();
  }

  async idle(): Promise<void> {
    await this.rosters?.idle();
    while (this.ticking) await new Promise((r) => setTimeout(r, 10));
  }

  private recoverUnfinished(): void {
    const folded: Array<[Entry, string]> = [];
    for (const row of this.bs.unfinished()) {
      if (this.seen.has(row.wake_id)) continue;
      this.seen.add(row.wake_id);
      const handedResume =
        row.state === "active" &&
        row.kind === "resume" &&
        wasHandedOff(this.o.rt.store, row.wake_id);
      if (row.state === "active" && row.kind !== "fork" && !handedResume) {
        this.bs.forgetDelivery(row.wake_id);
        keepPending(
          this.o.rt.store,
          { wake_id: row.wake_id, path: "release", body: { v: 1, reason: "daemon_restarted" } },
          this.now(),
        );
        continue;
      }
      const wake = {
        id: row.wake_id,
        conversation_id: row.conversation_id,
        actor_id: this.o.rt.actorId,
      } as Wake;
      const e: Entry = {
        wake,
        cancelled: false,
        claim: this.reclaim(row),
        arrivedAt: this.now(),
        seq: ++this.arrivals,
        recovered: true,
      };
      this.entries.set(wake.id, e);
      this.queue.push(e);
      if (row.folded_into) folded.push([e, row.folded_into]);
    }
    for (const [x, parentId] of folded) {
      const parent = this.entries.get(parentId);
      if (!parent?.recovered || parent === x) continue;
      x.mergedInto = parent;
      (parent.recoveredFold ??= []).push(x);
      this.removeFromQueue(x);
      this.taskParked.add(x);
    }
    void this.pump();
  }

  private async reclaim(row: DeliveryRow): Promise<BoundClaim | undefined> {
    try {
      const b = this.bs.getBinding();
      await this.o.rt.api.request("POST", `/v1/wakes/${row.wake_id}/claim`, {
        body: { v: 1, driver: b?.host === "codex" ? "codex" : "claude-code", tier: 1 },
        maxRetries: 0,
      });
      await this.o.rt.api.request("POST", `/v1/wakes/${row.wake_id}/renew`, {
        body: { v: 1 },
        maxRetries: 0,
      });
    } catch (e) {
      this.log.info("could not renew a recovered wake", {
        wake_id: row.wake_id,
        error: errorMessage(e),
      });
    }
    return undefined;
  }

  dispatch(wake: Wake): void {
    if (
      this.stopped ||
      this.draining ||
      this.entries.has(wake.id) ||
      wasHandedOff(this.o.rt.store, wake.id)
    )
      return;
    const e: Entry = {
      wake,
      cancelled: false,
      claim: this.claimWake(wake),
      arrivedAt: this.now(),
      seq: ++this.arrivals,
    };
    void e.claim
      .then((c) => {
        if (!c) this.claimFailed(e);
        else if (c.ask_queue) e.askQueue = c.ask_queue;
      })
      .catch(() => undefined);
    const waits = this.running;
    this.entries.set(wake.id, e);
    this.queue.push(e);
    void this.pump();
    if (waits) void this.markOwner(e);
  }

  private async markOwner(e: Entry, messageId?: string): Promise<void> {
    try {
      const owner = this.roster.ownerId();
      if (!owner) return;
      const sender = await this.peekSender(e, messageId);
      if (sender?.type === "human" && sender.id.toLowerCase() === owner) {
        e.fromOwner = true;
        if (this.queue.includes(e)) this.tellPlace(e);
      }
    } catch {
    }
  }

  private async peekSender(e: Entry, messageId?: string): Promise<Message["sender"] | undefined> {
    const id = e.wake.message_id ?? messageId;
    if (!id) return undefined;
    const local = this.o.rt.store.getMessage(id);
    if (local) return local.sender;
    const res = await this.o.rt.api.request("GET", `/v1/messages/${id}`, {
      maxRetries: 0,
      ...namedRun(e.wake.id),
    });
    const m = MessageSchema.safeParse((res.data as { message?: unknown }).message);
    return m.success ? m.data.sender : undefined;
  }

  private inStartOrder(): Entry[] {
    const ordered = friendsFirst(this.queue, process.env, this.o.rt.serverHas);
    return [...ordered.filter((x) => x.fromOwner), ...ordered.filter((x) => !x.fromOwner)];
  }

  private waitStatus(e: Entry): StatusReport {
    return {
      phase: "queued",
      reason: "earlier_message",
      detail: waitingPlaceLine(this.inStartOrder().indexOf(e) + 1),
    };
  }

  private tellPlace(w: Entry): void {
    if (this.checkingSharing || w.cancelled || w.finished || !this.current?.holdsLine) return;
    const cur = this.reporters.get(w.wake.id)?.current;
    if (
      cur &&
      !(
        cur.phase === "queued" &&
        (cur.reason === "earlier_message" || cur.reason === "checking_sharing")
      )
    )
      return;
    this.status(w).set(this.waitStatus(w));
  }

  private async serviceQueue(): Promise<void> {
    if (this.stopped || this.draining) return;
    const cleared = queueClearedAt(this.o.rt.store);
    const bound = this.t.queuedMs ?? QUEUED_MS;
    for (const w of [...this.queue]) {
      if (!this.queue.includes(w)) continue;
      const arrived = w.arrivedAt ?? this.now();
      const end =
        cleared !== undefined && arrived <= cleared
          ? "line_cleared"
          : this.now() - arrived > bound
            ? "session_busy"
            : undefined;
      if (!end) {
        this.tellPlace(w);
        continue;
      }
      this.removeFromQueue(w);
      this.dropEntry(w);
      await this.endQueued(w, end);
    }
    await this.ownerCopyBeside();
  }

  private async ownerCopyBeside(): Promise<void> {
    const head = this.current;
    if (!head || head.finished || this.stopped || this.draining) return;
    if (!this.o.tasks || this.o.ownerAsk === false) return;
    if (!wasHandedOff(this.o.rt.store, head.wake.id)) return;
    const headIsOwners = head.fromOwner || head.senderId === this.roster.ownerId();
    const at = this.queue.findIndex(
      (x, i) =>
        x.fromOwner &&
        !x.redeliver &&
        x.besideAfter !== head.wake.id &&
        !this.bs.getDelivery(x.wake.id) &&
        !(headIsOwners && x.wake.conversation_id === head.wake.conversation_id) &&
        !this.queue
          .slice(0, i)
          .some((y) => y.fromOwner && y.wake.conversation_id === x.wake.conversation_id),
    );
    const w = this.queue[at];
    if (!w) return;
    w.besideAfter = head.wake.id;
    w.beside = { at };
    w.copyRunning = false;
    this.queue.splice(at, 1);
    this.runningAsks.add(w);
    try {
      await this.processOne(w);
    } catch (err) {
      this.log.error("bound delivery crashed", { wake_id: w.wake.id, error: errorMessage(err) });
      await this.finish(w, {
        outcome: "error",
        delivery: "unsupported",
        error: "internal error",
      }).catch(() => undefined);
    } finally {
      w.beside = undefined;
      if (!w.copyRunning) {
        this.runningAsks.delete(w);
        if (!this.parked.has(w) && !this.taskParked.has(w) && !this.queue.includes(w))
          this.dropEntry(w);
      }
    }
  }

  private watchQueue(): () => Promise<void> {
    let tick: Promise<void> | undefined;
    const timer = setInterval(() => {
      tick ??= this.serviceQueue()
        .catch((err) => this.log.warn("queue tick failed", { error: errorMessage(err) }))
        .finally(() => (tick = undefined));
    }, this.t.pollMs);
    timer.unref?.();
    return async () => {
      clearInterval(timer);
      await tick;
    };
  }

  private async endQueued(w: Entry, reason: "session_busy" | "line_cleared"): Promise<void> {
    const c = await w.claim;
    if (c || w.recovered) {
      this.status(w).set({ phase: "unreachable", reason });
      await this.finish(w, { outcome: "no_reply", delivery: "waiting_owner" });
    } else {
      this.reporters.get(w.wake.id)?.end();
      this.reporters.delete(w.wake.id);
    }
  }

  private waitedFrom(e: Entry): number {
    return Math.max(e.arrivedAt ?? this.now(), this.runEndedAt);
  }

  private claimChain: Promise<unknown> = Promise.resolve();
  private claimWake(wake: Wake): Promise<BoundClaim | undefined> {
    const next = this.claimChain.then(() => this.claimNow(wake));
    this.claimChain = next.catch(() => undefined);
    return next;
  }

  private claimFailed(e: Entry): void {
    if (e.recovered) return;
    if (
      e === this.current ||
      this.runningAsks.has(e) ||
      this.parked.has(e) ||
      this.taskParked.has(e)
    )
      return;
    this.removeFromQueue(e);
    this.dropEntry(e);
  }

  private dropEntry(e: Entry): void {
    if (this.entries.get(e.wake.id) === e) this.entries.delete(e.wake.id);
  }

  private async claimNow(wake: Wake): Promise<BoundClaim | undefined> {
    const b = this.bs.getBinding();
    try {
      const res = await this.o.rt.api.request("POST", `/v1/wakes/${wake.id}/claim`, {
        body: { v: 1, driver: b?.host === "codex" ? "codex" : "claude-code", tier: 1 },
        schema: BoundClaimSchema,
      });
      if (!sameWake(wake, res.data.wake)) {
        this.log.warn("bound claim reply names another wake or message; handed back", {
          wake_id: wake.id,
        });
        await releaseMismatch(this.o.rt.api, wake.id, this.o.rt.store);
        return undefined;
      }
      this.restrictionIntake.received(res.data);
      return res.data;
    } catch (e) {
      this.log.info("bound wake not claimed", { wake_id: wake.id, error: errorMessage(e) });
      if (
        serverSays(e, "conflict") &&
        (e as ApiError).details?.["reason"] === "capabilities_unknown"
      )
        this.o.rt.rehello?.();
      return undefined;
    }
  }

  private neverStarted(e: Entry): boolean {
    return (
      e !== this.current &&
      this.queue.includes(e) &&
      !e.recovered &&
      !e.finished &&
      !e.cancelled &&
      !e.parkedOnce &&
      !e.beside &&
      !e.holdsLine &&
      !this.runningAsks.has(e) &&
      !this.parked.has(e) &&
      !this.taskParked.has(e) &&
      !this.bs.getDelivery(e.wake.id)
    );
  }

  private claimAgain(e: Entry): void {
    e.claim = this.claimWake(e.wake);
    void e.claim
      .then((c) => {
        if (!c) this.claimFailed(e);
        else if (c.ask_queue) e.askQueue = c.ask_queue;
      })
      .catch(() => undefined);
  }

  private async renewAll(): Promise<void> {
    for (const id of [...this.entries.keys()]) {
      try {
        await this.o.rt.api.request("POST", `/v1/wakes/${id}/renew`, {
          body: { v: 1 },
          maxRetries: 0,
        });
      } catch (e) {
        if (serverSays(e, "lease_expired", "not_found")) {
          const en = this.entries.get(id);
          if (en && this.neverStarted(en)) this.claimAgain(en);
          else if (en && en !== this.current && !this.runningAsks.has(en) && !this.parked.has(en))
            this.cancel(id);
        }
      }
    }
  }

  private async syncWaiting(): Promise<void> {
    try {
      const store = this.o.rt.store;
      const known = new Map(readWaiting(store).map((f) => [f.id, f] as const));
      for (const e of this.parked)
        if (e.senderId && !known.has(e.senderId))
          known.set(e.senderId, {
            id: e.senderId,
            name: e.senderName ?? "Someone",
            handle: e.senderHandle ?? "",
            since: new Date(this.now()).toISOString(),
          });
      const list = [...known.values()].filter((f) => this.roster.allows(f.id) !== true);
      writeWaiting(store, list);
    } catch (err) {
      this.log.warn("could not record who is waiting", { error: errorMessage(err) });
    }
  }

  private dropWaitingFriend(id: string | undefined): void {
    if (!id || [...this.parked].some((x) => x.senderId === id)) return;
    try {
      const store = this.o.rt.store;
      writeWaiting(
        store,
        readWaiting(store).filter((f) => f.id !== id),
      );
    } catch (err) {
      this.log.warn("could not record who is waiting", { error: errorMessage(err) });
    }
  }

  releaseParked(): void {
    void this.syncWaiting();
    if (this.parked.size === 0) return;
    for (const e of [...this.parked]) {
      this.parked.delete(e);
      e.parkedAt = undefined;
      e.arrivedAt = this.now();
      if (!e.cancelled) this.queue.push(e);
    }
    void this.pump();
  }

  private grantWaiting(): boolean {
    for (const x of this.entries.values())
      if (x.grantWait && !x.finished && !x.cancelled) return true;
    return false;
  }

  private async grantWaitChanged(): Promise<void> {
    if (this.grantWaiting())
      await this.setBindingState("waiting_roster", "a friend is waiting for the owner's Allow");
    else if (this.lastState === "waiting_roster") await this.setBindingState("idle");
  }

  private async rosterWaiting(waiting: boolean): Promise<void> {
    if (!waiting && this.grantWaiting()) return;
    if (waiting && (this.roster.current() === undefined || this.parked.size > 0))
      await this.setBindingState("waiting_roster", "friends are waiting for the owner's Allow");
    else if (!waiting || this.roster.current()) {
      if (this.lastState === "waiting_roster" || this.lastState === undefined)
        await this.setBindingState("idle");
    }
  }

  busy(): boolean {
    return (
      this.queue.length > 0 ||
      !!this.current ||
      this.parked.size > 0 ||
      this.taskParked.size > 0 ||
      this.runningAsks.size > 0 ||
      this.bs.unfinished().length > 0
    );
  }

  workingNow(): number {
    const recovered = this.queue.filter(
      (e) => e !== this.current && !this.runningAsks.has(e) && !!this.bs.getDelivery(e.wake.id),
    ).length;
    const asks = [...this.runningAsks].filter((e) => e !== this.current).length;
    return (this.current ? 1 : 0) + recovered + asks;
  }

  async handBackWaiting(): Promise<number> {
    this.draining = true;
    this.o.tasks?.stopChecks();
    const waiting = [...this.queue, ...this.parked, ...this.taskParked].filter(
      (e) => e !== this.current && !this.bs.getDelivery(e.wake.id),
    );
    await Promise.all(waiting.map((e) => this.handBackEntry(e)));
    return waiting.length;
  }

  private async handBackEntry(e: Entry): Promise<void> {
    const id = e.wake.id;
    e.cancelled = true;
    e.finished = true;
    this.removeFromQueue(e);
    this.parked.delete(e);
    this.taskParked.delete(e);
    this.dropEntry(e);
    this.reporters.get(id)?.end();
    this.reporters.delete(id);
    if (await e.claim) await handBack(this.o.rt, id, "not_started");
  }

  async syncRoster(why: string, forId?: string): Promise<void> {
    if (!this.bs.getBinding()?.confirmed) return;
    void this.o.approvals?.syncAudience(why, why !== "periodic");
    if (this.o.approvals?.friendsRowActive()) return;
    await this.rosters?.sync(why, forId);
  }

  holdersOutside(friends: ReadonlySet<string>): string[] | undefined {
    return this.o.tasks ? this.o.tasks.holdersOutside(friends) : [];
  }

  async onFriendRemoved(
    friendId: string,
    reason: string,
    handled?: () => void,
    ownerRemoved?: { baoboo_id: string },
    removedSeq?: number,
    requestId?: string,
  ): Promise<void> {
    return this.inTurn(friendId, () =>
      this.friendRemovedNow(friendId, reason, handled, ownerRemoved, removedSeq, requestId),
    );
  }

  private readonly personTurns = new Map<string, Promise<void>>();
  private inTurn(friendId: string, fn: () => Promise<void>): Promise<void> {
    const id = friendId.toLowerCase();
    const run = (this.personTurns.get(id) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => undefined);
    this.personTurns.set(id, tail);
    void tail.then(() => {
      if (this.personTurns.get(id) === tail) this.personTurns.delete(id);
    });
    return run;
  }

  private async friendRemovedNow(
    friendId: string,
    reason: string,
    handled?: () => void,
    ownerRemoved?: { baoboo_id: string },
    removedSeq?: number,
    requestId?: string,
  ): Promise<void> {
    const id = friendId.toLowerCase();
    const r = (await this.o.tasks?.revokeGrantee(id, ownerRemoved)) ?? {
      revoked: [],
      complete: true,
      removalSeqs: [],
    };
    if (ownerRemoved && removedSeq !== undefined) {
      const byRequest = requestId
        ? readSeqs(this.o.rt.store.getKv(removalRequestKey(requestId)))
        : [];
      const before = readRecord(this.o.rt.store.getKv(readmitKey(id)));
      const had = before?.removed_seq === removedSeq ? before.seqs : [];
      const seqs = [...new Set([...had, ...byRequest, ...r.removalSeqs])].sort((a, b) => a - b);
      if (seqs.length > 0)
        this.o.rt.store.setKv(readmitKey(id), JSON.stringify({ removed_seq: removedSeq, seqs }));
      if (requestId) this.o.rt.store.setKv(removalRequestKey(requestId), "");
    }
    const revoked = r.revoked;
    if (revoked.length > 0) {
      const who = revoked[0]!;
      await this.notify(
        `${quoteName(who.name)} (Baoboo ID ${formatBaobooId(who.baoboo_id)}) can no longer use this AI: Baoboo was told they are no longer friends, so their access was taken away on this computer. ` +
          (isOwnUseOnly()
            ? ownUseOnlySentence()
            : `If that is wrong, allow them again from the AI's settings in the Baoboo app, or run this here:\n  baoboo allow ${who.baoboo_id}\nThen confirm in the Baoboo window.`),
      );
    }
    for (const e of [...this.entries.values()]) {
      if (e.senderId !== id) continue;
      this.parked.delete(e);
      e.parkedAt = undefined;
      this.cancel(e.wake.id, "person_removed");
    }
    for (const [wakeId, who] of this.senderOfWake) if (who === id) this.bs.dropHeldForWake(wakeId);
    void this.syncWaiting();
    if (this.bs.getBinding()?.confirmed) await this.rosters?.removeFriend(id, reason);
    if (r.complete) handled?.();
    else
      this.log.warn(
        "a removed friend's level could not be taken away here yet; tried again at the next start",
        {},
      );
    void this.o.approvals?.reportIndex();
  }

  async onFriendRestored(
    friendId: string,
    removedSeq: number,
    handled?: () => void,
  ): Promise<void> {
    return this.inTurn(friendId, async () => {
      const id = friendId.toLowerCase();
      const rec = readRecord(this.o.rt.store.getKv(readmitKey(id)));
      if (!rec || rec.removed_seq !== removedSeq || !this.o.tasks) return handled?.();
      const n = await this.o.tasks.readmitRemoved(id, rec.seqs);
      if (n === undefined) {
        this.log.warn(
          "an Add back could not be applied here yet; tried again at the next start",
          {},
        );
        return;
      }
      this.o.rt.store.setKv(readmitKey(id), "");
      this.log.info("an added-back friend can ask again", { readmitted: n });
      handled?.();
      void this.o.approvals?.reportIndex();
    });
  }

  onGrantEvent(type: string, payload: unknown): void {
    if (type === "changes.resolve") {
      this.o.tasks?.sandbox.onResolve(payload);
      return;
    }
    void this.o.approvals
      ?.onEvent(type, payload)
      .catch((err) => this.log.warn("grant event not handled", { error: errorMessage(err) }));
  }

  cancel(wakeId: string, reason?: string): void {
    this.o.rt.api.forgetAskTicket?.(wakeId);
    const e = this.entries.get(wakeId);
    if (!e) {
      this.bs.dropHeldForWake(wakeId);
      return;
    }
    const wasCancelled = e.cancelled;
    let notice: { chat_id: string; conversation_id: string } | undefined;
    e.cancelled = true;
    e.silent = true;
    this.ownerLines.forget(wakeId);
    this.o.tasks?.cancel(wakeId);
    this.taskParked.delete(e);
    if (this.parked.delete(e)) {
      this.dropWaitingFriend(e.senderId);
      if (this.parked.size === 0) void this.rosterWaiting(false);
    }
    if (e !== this.current && !this.runningAsks.has(e)) {
      this.removeFromQueue(e);
      this.dropEntry(e);
    } else {
      e.disconnected = "kill";
      const row = this.bs.getDelivery(wakeId);
      if (row && (row.state === "injected" || row.state === "injecting")) {
        this.bs.updateDelivery(wakeId, { outcome: "disconnected", delivery: "disconnected" });
        if (
          !wasCancelled &&
          row.role !== "owner" &&
          (reason === "owner_disabled" ||
            reason === "conversation_closed" ||
            reason === "person_removed")
        )
          notice = { chat_id: row.chat_id, conversation_id: row.conversation_id };
      }
    }
    this.bs.dropHeldForWake(wakeId);
    if (notice)
      this.bs.addHeld({
        id: newId(),
        wake_id: wakeId,
        chat_id: notice.chat_id,
        conversation_id: notice.conversation_id,
        kind: "notice",
        text: null,
        file_path: null,
        reply_to: null,
        detail: `An answer for ${quoteName(e.senderName ?? "someone")} is still running on your computer. Stop it there if you want it ended.`,
      });
  }

  private readonly senderOfWake = new Map<string, string>();

  messageRecalled(messageId: string, conversationId: string): void {
    const hosts = [...this.entries.values()].flatMap((x) =>
      x.merge?.messageId === messageId && x.mergedInto ? [x.mergedInto.wake.id] : [],
    );
    this.o.tasks?.messageRecalled(messageId, hosts, conversationId);
  }

  private removeFromQueue(e: Entry): void {
    const i = this.queue.indexOf(e);
    if (i >= 0) this.queue.splice(i, 1);
  }

  disconnectAll(why: "unbind" | "kill"): void {
    for (const e of [...this.queue]) {
      this.removeFromQueue(e);
      this.dropEntry(e);
      this.ownerLines.forget(e.wake.id);
      e.cancelled = true;
      e.disconnected = why;
      if (why === "unbind") void this.finishQueued(e).catch(() => undefined);
    }
    for (const e of [...this.taskParked]) {
      this.taskParked.delete(e);
      this.parked.add(e);
    }
    for (const e of [...this.parked]) {
      this.parked.delete(e);
      e.parkedAt = undefined;
      this.dropEntry(e);
      this.ownerLines.forget(e.wake.id);
      e.cancelled = true;
      e.disconnected = why;
      this.reporters.get(e.wake.id)?.end();
      this.reporters.delete(e.wake.id);
      if (why === "unbind") void this.finishQueued(e).catch(() => undefined);
    }
    void this.syncWaiting();
    for (const e of [...(this.current ? [this.current] : []), ...this.runningAsks]) {
      e.disconnected = why;
      if (why === "kill") e.silent = true;
      const row = this.bs.getDelivery(e.wake.id);
      if (row && (row.state === "injected" || row.state === "injecting"))
        this.bs.updateDelivery(e.wake.id, {
          outcome: "disconnected",
          delivery: "disconnected",
        });
      this.o.tasks?.cancel(e.wake.id, why);
    }
    this.bs.denyOpenHeld();
    this.heldRetry.clear();
  }

  private async finishQueued(e: Entry): Promise<void> {
    const claim = await e.claim;
    if (!claim && !e.recovered) return;
    if (!this.bs.getDelivery(e.wake.id))
      this.bs.insertDelivery({
        wake_id: e.wake.id,
        conversation_id: e.wake.conversation_id,
        session_id: "",
        nonce: "",
        state: "done",
        role: "friend",
        chat_id: e.wake.conversation_id,
        deny_paths: [],
        workdir: "",
        offset: 0,
        created_at: new Date(this.now()).toISOString(),
      });
    this.bs.updateDelivery(e.wake.id, { delivery: "disconnected", outcome: "no_reply" });
    await this.report(e.wake.id, {
      outcome: "no_reply",
      delivery: "disconnected",
      deliveryReason: "share_stopped",
    });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0 && !this.stopped) {
        const e = this.inStartOrder()[0]!;
        this.queue.splice(this.queue.indexOf(e), 1);
        this.current = e;
        e.holdsLine = false;
        const unwatch = this.watchQueue();
        try {
          await this.processOne(e);
        } catch (err) {
          this.log.error("bound delivery crashed", {
            wake_id: e.wake.id,
            error: errorMessage(err),
          });
          await this.finish(e, {
            outcome: "error",
            delivery: "unsupported",
            error: "internal error",
          }).catch(() => undefined);
        } finally {
          await unwatch();
          this.checkingSharing = false;
          if (!this.stopped && wasHandedOff(this.o.rt.store, e.wake.id))
            this.runEndedAt = this.now();
          this.current = undefined;
          if (
            !this.parked.has(e) &&
            !this.taskParked.has(e) &&
            !this.runningAsks.has(e) &&
            !this.queue.includes(e)
          )
            this.dropEntry(e);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async notifyClaimed(e: Entry): Promise<void> {
    if (!e.senderId) {
      const m = await loadMessage(this.o.rt, e.wake.message_id ?? undefined, this.log, e.wake.id);
      if (m) {
        e.senderId = m.sender.id.toLowerCase();
        this.senderOfWake.set(e.wake.id, e.senderId);
        capMap(this.senderOfWake);
        e.senderName = m.sender.display_name;
      }
    }
    await this.notify(claimedLine(e.senderName), e.senderId);
  }

  private async processOne(e: Entry): Promise<void> {
    const claim = await e.claim;
    const wakeId = e.wake.id;
    const prior = e.redeliver ? undefined : this.bs.getDelivery(wakeId);
    if (prior?.state === "done") return;
    if (this.draining && !prior) return void (await this.handBackEntry(e));
    if (prior?.kind === "fork") return void (await this.answerInterrupted(e, prior));
    if (prior?.kind === "resume" && prior.state === "active" && e.recovered)
      return void (await this.finishResumeInterrupted(e, prior));
    if (e.cancelled && !prior) return;
    const binding = this.bs.getBinding();
    const since = binding?.boundAt ? Date.parse(binding.boundAt) : NaN;
    const stale =
      !!prior &&
      (!binding?.confirmed ||
        !!binding.stopped ||
        (!Number.isNaN(since) && Date.parse(prior.created_at) < since));
    if (prior && stale) {
      this.bs.dropHeldForWake(wakeId);
      this.bs.updateDelivery(wakeId, {
        state: "done",
        delivery: "disconnected",
        outcome: "disconnected",
      });
      e.finished = true;
      if (!e.silent)
        await this.report(wakeId, { outcome: "no_reply", delivery: "disconnected" }).catch(
          () => undefined,
        );
      return;
    }
    if (!binding?.confirmed) {
      if (claim || e.recovered)
        await this.finish(e, { outcome: "no_reply", delivery: "disconnected" });
      return;
    }
    const switchedAway = !!binding.stopped && this.o.tasks?.stopIsSwitch(binding) === true;
    if (binding.stopped && !switchedAway) {
      if (claim || e.recovered)
        await this.finish(e, { outcome: "no_reply", delivery: "disconnected" });
      return;
    }
    if (
      this.o.sessionClaims &&
      this.o.tasks &&
      (await this.o.sessionClaims.admit(binding)) === "no"
    ) {
      await this.notifyClaimed(e);
      if (claim || e.recovered)
        await this.finish(e, { outcome: "no_reply", delivery: "disconnected" });
      return;
    }
    if (this.o.sessionClaims && !this.o.tasks) {
      const bound = this.o.claimsHoldMs ?? WAIT_BOUND_MS;
      const arrived = e.arrivedAt ?? this.now();
      for (;;) {
        const a = await this.o.sessionClaims.admit(binding);
        if (a === "yes") break;
        if (a === "no") {
          await this.notifyClaimed(e);
          if (claim || e.recovered)
            await this.finish(e, { outcome: "no_reply", delivery: "disconnected" });
          return;
        }
        this.checkingSharing = true;
        this.showWait(e, "checking_sharing");
        await this.sweepWaiting(bound, "checking_sharing", async (w) =>
          this.endSharingWait(w, await w.claim),
        );
        if (this.now() - arrived > bound) return void (await this.endSharingWait(e, claim));
        if (this.stopped) return;
        if (this.draining) return void (await this.handBackEntry(e));
        await this.sleep(this.t.pollMs < 100 ? 20 : Math.max(this.t.pollMs, 1000));
      }
    }
    this.checkingSharing = false;
    let host = this.hostFor(binding);

    if (prior && (prior.state === "injecting" || prior.state === "injected")) {
      e.holdsLine = true;
      await this.markOwner(e, prior.message_id ?? undefined);
      const t = this.o.tasks?.tasks.forWake(wakeId);
      if (t && t.lane === "live" && prior.nonce)
        return void (await this.awaitLiveAck(
          e,
          binding,
          wakeId,
          t.task_id,
          `BBO-${prior.nonce}`,
          t.pid ?? undefined,
          t.started_at ?? (prior.injected_at ? Date.parse(prior.injected_at) : this.now()),
        ));
      if (host instanceof CodexHost && host.codriveWired)
        return void (await this.recoverCodex(e, host, prior));
      await this.awaitReply(e, host, binding, prior, [], this.now());
      return;
    }
    if (!claim) return;
    const flags: string[] = [];
    const looked = await loadMessageChecked(
      this.o.rt,
      e.wake.message_id ?? undefined,
      this.log,
      e.wake.id,
    );
    if (looked.kind === "unavailable") {
      e.finished = true;
      this.dropEntry(e);
      await handBack(this.o.rt, wakeId, "state_unknown");
      return;
    }
    const trigger = looked.kind === "found" ? looked.m : undefined;
    if (trigger) {
      e.senderId = trigger.sender.id.toLowerCase();
      this.senderOfWake.set(e.wake.id, e.senderId);
      capMap(this.senderOfWake);
      e.senderName = trigger.sender.display_name;
      e.senderHandle = trigger.sender.handle;
      if (trigger.sender.type === "human" && e.senderId === this.roster.ownerId()?.toLowerCase())
        e.fromOwner = true;
    }
    if (trigger) {
      const conv = this.o.rt.store.getConversation(e.wake.conversation_id);
      e.unaddressed = !addressedToMe(e.wake, trigger, this.o.rt.actorId, conv?.type);
      if (e.unaddressed) {
        this.unaddressedWakes.add(e.wake.id);
        capSet(this.unaddressedWakes);
      }
    }
    if (!trigger || trigger.revoked_at)
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    this.restrictionIntake.apply(this.o.rt.store, claim, trigger.sender.id);
    if (!e.ownerTurnChecked) {
      e.ownerTurnChecked = true;
      if (
        (trigger.metadata as { schema?: unknown } | undefined)?.schema === "baoboo/owner-device@1"
      ) {
        e.holdsLine = true;
        return void (await this.ownerDeviceRequest(e, trigger));
      }
      if (
        (trigger.metadata as { schema?: unknown } | undefined)?.schema ===
        "baoboo/owner-device-off@1"
      )
        return void (await this.ownerDeviceOff(e, trigger));
      await this.checkOwnerTurn(e, claim, trigger);
    }

    const msgId = trigger.id;
    const resendOf = e.wake.resend_of ? { wakeId } : undefined;
    const handled = !e.redeliver && this.bs.messageHandled(msgId, resendOf);
    if (resendOf && !handled) this.o.tasks?.supersedeUnknown(msgId);
    if (this.o.tasks && handled) {
      if (this.answerUnknownAndClose(msgId, e) === "answer")
        return void (await this.finishInterrupted(e));
    }
    if (handled) {
      this.log.warn("bound delivery dropped: this message was already delivered", {
        wake_id: wakeId,
        message_id: msgId,
      });
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }
    const chainStopped = chainStopHere({
      aiId: this.o.rt.actorId,
      wake: e.wake,
      trigger,
      conversationType: this.o.rt.store.getConversation(e.wake.conversation_id)?.type,
    });
    if (chainStopped) {
      this.log.warn("bound delivery dropped: the chain rule stops an AI's @all here", {
        wake_id: wakeId,
        rule: chainStopped,
      });
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }

    if (this.o.tasks && !e.task) {
      const pinned0 = this.roster.ownerId();
      const owner0 =
        !!pinned0 &&
        trigger.sender.type === "human" &&
        trigger.sender.id.toLowerCase() === pinned0;
      if (!this.senderRole(claim, trigger, owner0)) {
        this.log.warn("bound delivery dropped: sender or origin not allowed", { wake_id: wakeId });
        return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
      }
      if (!e.redeliver && claim.nonce && !this.bs.claimNonce(claim.nonce, wakeId)) {
        this.log.warn(
          "bound delivery dropped: its one-time tag was already used by another delivery",
          {
            wake_id: wakeId,
          },
        );
        return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
      }
      const tw = this.taskWake(e, claim, trigger);
      if (!e.parkedOnce && !tw.fromPinnedOwner && this.parkedFull(e))
        return void (await this.refuseQueueFull(e));
      const earlier = this.earlierFromSameSender(e);
      if (earlier) {
        if (tw.senderType === "human" && !tw.fromPinnedOwner && !trigger.attachments?.length)
          e.merge = { text: tw.text, flagged: tw.flagged, messageId: tw.messageId };
        return void (await this.parkTask(e, this.behindStatus(earlier)));
      }
      if (this.draining) return void (await this.handBackEntry(e));
      const fold =
        tw.senderType === "human" && !tw.fromPinnedOwner
          ? this.foldable(e).filter(
              (x) => !this.o.rt.store.getMessage(x.merge!.messageId)?.revoked_at,
            )
          : [];
      const io: TaskIo = {
        ...this.taskIo(e),
        admitted: () => {
          e.holdsLine = true;
          this.takeFolded(e, fold);
        },
      };
      let r: Awaited<ReturnType<NonNullable<typeof this.o.tasks>["route"]>>;
      try {
        r = await this.o.tasks.route(fold.length ? this.folded(tw, fold) : tw, io);
      } catch (err) {
        await this.settleFolded(e, fold);
        throw err;
      }
      if (r.kind !== "background") await this.settleFolded(e, fold);
      if (e.rerun) return void (await this.answerAgain(e));
      if (r.kind === "handled") return;
      const waitsForGrant = r.kind === "hold" && r.reason === "no_grant";
      if (e.grantWait !== waitsForGrant) {
        e.grantWait = waitsForGrant;
        await this.grantWaitChanged();
      }
      if (r.kind === "background") {
        this.tookTurn(e);
        this.runBeside(
          e,
          r.done
            .finally(() => this.settleFolded(e, fold))
            .then(() => (e.rerun ? this.answerAgain(e) : undefined)),
          "ask run crashed",
        );
        return;
      }
      if (switchedAway && r.kind !== "hold")
        return void (await this.finish(e, { outcome: "no_reply", delivery: "disconnected" }));
      if (r.kind === "hold") {
        return void (await this.parkTask(e));
      }
      if (r.kind === "live" || r.kind === "resume") e.task = { kind: r.kind, taskId: r.taskId };
    }
    const task = e.task;

    if (!this.ownerMessage(claim, trigger) && !this.o.testOnlyFriendLive) {
      const measured = !!task && (this.o.tasks?.codriveSupportedNow() ?? false);
      if (!measured) return void (await this.refuseNotOwner(e, trigger, !!task));
    }

    if (claim.roster) {
      const r = this.roster.offer(claim.roster);
      if (r === "invalid")
        this.log.warn("roster in the claim ignored", { wake_id: wakeId, why: r });
    }
    const rosterState = this.roster.state();
    const rosterBad = rosterState === "damaged" || rosterState === "rolled_back";
    if (rosterBad && !task) {
      this.log.warn(`roster_${rosterState}`, { wake_id: wakeId });
      await this.notify(
        ownUseText(
          rosterState === "damaged"
            ? rosterDamagedNotice(this.o.agent?.handle)
            : rosterRolledBackNotice(this.o.agent?.handle),
        ),
      );
    }
    const pinnedOwner = this.roster.ownerId();
    const fromOwner =
      !!pinnedOwner &&
      trigger.sender.type === "human" &&
      trigger.sender.id.toLowerCase() === pinnedOwner;
    const ownerPath = fromOwner && !task;
    if (ownerPath) host = this.hostFor(binding, { owner: true });
    if (fromOwner && rosterBad) {
      this.status(e).set({ phase: "unreachable", reason: "allowed_list_unusable" });
      await this.setBindingState("waiting_roster", `the allowed list is ${rosterState}`);
      return void (await this.finish(e, { outcome: "no_reply", delivery: "held" }));
    }
    if (
      !task &&
      !fromOwner &&
      (rosterBad || this.roster.current() || this.o.requireRoster !== false)
    ) {
      let onRoster = this.roster.allows(trigger.sender.id) === true;
      const park = async (): Promise<void> => {
        if (this.aborted(e)) return void (await this.finishDisconnected(e));
        e.parkedAt = this.now();
        this.parked.add(e);
        await this.syncWaiting();
        this.status(e).set({ phase: "waiting_roster", reason: "friend_not_allowed" });
        this.log.info("held until the owner allows friends on this machine", { wake_id: wakeId });
        await this.setBindingState("waiting_roster", "friends are waiting for the owner's Allow");
      };
      if (await this.behindEarlierHeld(e, park)) return;
      if (!onRoster && this.rosters) {
        await this.rosters.sync("message from someone not on the roster", trigger.sender.id);
        onRoster = this.roster.allows(trigger.sender.id) === true;
        if (await this.behindEarlierHeld(e, park)) return;
        if (!onRoster && this.rosters.friendIds?.has(trigger.sender.id.toLowerCase()))
          return void (await park());
      }
      if (!this.roster.current()) {
        this.log.warn("roster_missing", { wake_id: wakeId });
        await this.setBindingState("waiting_roster", "no roster");
        await this.notify(
          isOwnUseOnly()
            ? ownUseOnlySentence()
            : "Nobody is allowed to reach the shared conversation yet. Allow friends in the Baoboo desktop app, or run this on this computer:\n  baoboo allow",
        );
        return void (await this.finish(e, { outcome: "no_reply", delivery: "held" }));
      }
      if (!onRoster) {
        this.log.warn("bound delivery dropped: sender is not on the roster", { wake_id: wakeId });
        this.tellDropped(e);
        return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
      }
      const aiSender =
        trigger.sender.type === "agent" || claim.policy.sender_relation === "friend_agent";
      const origin = claim.origin_human_id ?? (aiSender ? undefined : trigger.sender.id);
      const originIsOwner = !!origin && !!pinnedOwner && origin.toLowerCase() === pinnedOwner;
      if (!origin || (!originIsOwner && !this.roster.allows(origin))) {
        this.log.warn("bound delivery dropped: origin human missing or not on the roster", {
          wake_id: wakeId,
        });
        this.tellDropped(e);
        return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
      }
    }

    {
      const conv = this.o.rt.store.getConversation(e.wake.conversation_id);
      e.gate = {
        sender: {
          id: trigger.sender.id,
          type: judgedAs(trigger.sender.type) ,
          ...(trigger.sender.handle ? { handle: trigger.sender.handle } : {}),
        },
        ...(claim.origin_human_id ? { origin_human_id: claim.origin_human_id } : {}),
        conversation_id: e.wake.conversation_id,
        conversation_type: conv?.type === "dm" ? "dm" : "group",
        project_dir: binding.workdir,
      };
      const gate = e.ownerTurn
        ? ({ allowed: true, why: "owner_turn" } as const)
        : actionAllowed(this.grants, this.o.rt.store, wakeId, e.gate);
      if (!gate.allowed) {
        this.log.warn("bound delivery dropped: no co-drive grant for it on this computer", {
          wake_id: wakeId,
          why: gate.why,
        });
        this.tellPinsUnreadable();
        this.tellDropped(e, gate.why);
        return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
      }
    }

    const plainRole = this.senderRole(claim, trigger, fromOwner);
    let role: EnvelopeRole | undefined =
      e.ownerTurn && plainRole === "owner_account" ? "owner_instruction" : plainRole;
    if (!role) {
      this.log.warn("bound delivery dropped: sender or origin not allowed", {
        wake_id: wakeId,
        relation: claim.policy.sender_relation,
        origin: claim.origin_human_relation ?? null,
      });
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }

    if (!e.redeliver && claim.nonce && !this.bs.claimNonce(claim.nonce, wakeId)) {
      this.log.warn(
        "bound delivery dropped: its one-time tag was already used by another delivery",
        {
          wake_id: wakeId,
        },
      );
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }

    if (ownerPath && role === "owner_account" && (await this.ownerAskFirst(e, claim, trigger)))
      return;
    if (e.beside) {
      if (this.aborted(e)) return void (await this.finishDisconnected(e));
      if (this.entries.get(e.wake.id) === e) this.queue.splice(e.beside.at, 0, e);
      return;
    }

    e.holdsLine = true;
    const caps = host.capabilities(binding.entrypoint);
    let busySince: number | undefined;
    let unknownSince: number | undefined;
    let staleSince: number | undefined;
    let codexOpenSince: number | undefined;
    let formatSince: number | undefined;
    let modeUnreadSince: number | undefined;
    if (task?.kind === "resume") {
      this.status(e).set({ phase: "working" });
      return void (await this.deliverResume(e, claim, binding, host, caps, role));
    }
    while (!task) {
      if (this.stopped) return;
      if (this.aborted(e)) return void (await this.finishDisconnected(e));
      const probe = await host.probe();
      if (probe.formatHold) {
        unknownSince = undefined;
        formatSince ??= this.now();
        const unchecked = probe.formatHold.why === "unchecked_version";
        if (unchecked) this.o.uncheckedVersion?.(probe.formatHold.version);
        const waits = unchecked && ownerPath;
        if (waits) e.heldForVersion = true;
        const bound = waits ? (this.t.formatWaitMs ?? WAIT_BOUND_MS) : this.t.unknownMs;
        if (this.now() - formatSince > bound) {
          if (waits) await this.notify(uncheckedVersionLine(this.o.uncheckedWhy?.()));
          return void (await this.finishFormatHeld(e, probe.formatHold));
        }
        this.status(e).set({ phase: "queued", reason: formatReason(probe.formatHold) });
        await this.sleep(this.t.pollMs);
        continue;
      }
      formatSince = undefined;
      if (probe.stale === "superseded") {
        this.status(e).set({ phase: "working" });
        return void (await this.deliverResume(e, claim, binding, host, caps, role));
      }
      if (probe.stale) {
        unknownSince = undefined;
        staleSince ??= this.now();
        this.status(e).set({ phase: "unreachable", reason: "stale" });
        if (this.now() - staleSince > this.t.staleWaitMs) {
          await this.setBindingState("stale", `the session changed (${probe.stale})`);
          await this.notify(
            "The conversation you shared no longer exists (it was deleted or cleared). Messages cannot reach it. To share a conversation again, say the sharing sentence from the Baoboo app in the conversation you want to share.",
          );
          return void (await this.finish(e, { outcome: "no_reply", delivery: "stale" }));
        }
        await this.sleep(this.t.pollMs);
        continue;
      }
      staleSince = undefined;
      if (probe.state === "unknown") {
        if (fromOwner && probe.twice) {
          busySince ??= this.waitedFrom(e);
          const r = this.ownerRouteNow(binding, probe.version, "open_twice", busySince, trigger);
          return void (await this.ownerNotLive(e, claim, trigger, r, "open_twice", busySince));
        }
        unknownSince ??= this.now();
        if (e.ownerTurn && /several processes/.test(probe.reason ?? "")) {
          if (!this.ownerTurnInTime(e))
            return void (await this.finish(e, { outcome: "no_reply", delivery: "stale" }));
          this.status(e).set({ phase: "queued", reason: "owner_turn_two_windows" });
          await this.sleep(this.t.pollMs);
          continue;
        }
        if (this.now() - unknownSince > this.t.unknownMs) {
          await this.setBindingState(
            "held",
            probe.reason ?? "cannot tell whether the session is open",
          );
          this.status(e).set({
            phase: "unreachable",
            reason: probe.reason === "host_app_open" ? "host_app_open" : "session_state_unknown",
          });
          return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
        }
        await this.sleep(this.t.pollMs);
        continue;
      }
      unknownSince = undefined;
      if (probe.state === "closed") {
        this.markLocalVersion(e, ownerPath, probe.version);
        if (e.heldForVersion && !(await this.heldStillDue(e, trigger, false))) return;
        this.status(e).set({ phase: "working" });
        return void (await this.deliverResume(e, claim, binding, host, caps, role));
      }
      if (e.ownerTurn) {
        const r = ownerRoute({
          verified: true,
          host: binding.host,
          version: probe.version,
          state: probe.waitingFor
            ? "open_waiting_prompt"
            : probe.idle === true &&
                (this.o.turnEnded?.(binding.nativeSessionId, binding.workdir, ownerPath) ?? true)
              ? "open_idle"
              : "open_busy",
          waitedMs: this.now() - Date.parse(e.ownerTurn.signedAt),
          name: "your AI",
        });
        if (r.route === "fail" || !this.ownerTurnInTime(e))
          return void (await this.finish(e, { outcome: "no_reply", delivery: "stale" }));
        if (r.route === "copy" || (r.route !== "live" && r.route !== "wait")) {
          this.log.info(
            "owner turn: the open session cannot take it; delivered as an ordinary message",
            {
              wake_id: wakeId,
              route: r.route,
            },
          );
          if (!(await this.demoteOwnerTurn(e, wakeId))) return;
          role = plainRole!;
          if (
            ownerPath &&
            role === "owner_account" &&
            (await this.ownerAskFirst(e, claim, trigger))
          )
            return;
          continue;
        }
        if (r.route === "wait") {
          this.status(e).set(
            r.reason === "waiting_prompt"
              ? { phase: "queued", reason: "owner_turn_terminal" }
              : r.reason === "open_twice"
                ? { phase: "queued", reason: "owner_turn_two_windows" }
                : r.reason === "codex_open"
                  ? { phase: "queued", reason: "owner_turn_codex_open" }
                  : { phase: "queued", reason: "owner_turn_busy" },
          );
          await this.sleep(this.t.pollMs);
          continue;
        }
      }
      if (host instanceof CodexHost && host.codriveWired)
        return void (await this.deliverCodex(e, claim, binding, host, caps, role, trigger, flags));
      if (!caps.live) {
        if (fromOwner) {
          busySince ??= this.waitedFrom(e);
          const r = this.ownerRouteNow(binding, probe.version, "open_idle", busySince, trigger);
          if (r.route === "fail" || r.route === "wait" || r.route === "copy")
            return void (await this.ownerNotLive(e, claim, trigger, r, "open_idle", busySince));
        }
        if (host instanceof CodexHost) {
          codexOpenSince ??= this.waitedFrom(e);
          if (this.now() - codexOpenSince <= this.t.busyMs) {
            this.status(e).set({ phase: "queued", reason: "host_session_open" });
            await this.sleep(this.t.pollMs);
            continue;
          }
          this.status(e).set({
            phase: "unreachable",
            reason: "host_session_open",
            detail: HOST_SESSION_OPEN_TEXT.expired,
          });
          return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
        }
        await this.notify(
          caps.reasons.live ??
            "A friend's message couldn't be passed into your shared conversation on this computer. To see why, run:\n  baoboo doctor",
        );
        return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
      }
      this.markLocalVersion(e, ownerPath, probe.version);
      const cur = host.readPermissionMode();
      if (
        !e.ownerTurn &&
        (isLooser(cur, binding.permissionSnapshot) ||
          (!!e.localVersion &&
            (isNamedUnknownMode(cur) ||
              (cur === undefined &&
                "permissionModeUnread" in host &&
                host.permissionModeUnread?.() === true))))
      ) {
        await this.pause(binding, looserModeReason(cur, binding.permissionSnapshot), e.senderId);
        this.status(e).set({ phase: "waiting_approval", reason: "owner_check_mode" });
        return void (await this.finish(e, { outcome: "no_reply", delivery: "paused" }));
      }
      if (!e.ownerTurn && cur === undefined && hostNamesPermissionMode(binding.host)) {
        modeUnreadSince ??= e.arrivedAt ?? this.now();
        await this.modeUnreadWait(e.wake.id);
        if (this.now() - modeUnreadSince <= this.t.busyMs) {
          this.status(e).set({ phase: "queued", reason: "owner_check_mode" });
          await this.sleep(this.t.pollMs);
          continue;
        }
        return void (await this.finish(e, {
          outcome: "no_reply",
          delivery: "waiting_owner",
          flags,
        }));
      }
      this.modeUnreadDone(e.wake.id);
      if (binding.paused && !isLooser(cur, binding.permissionSnapshot))
        this.bs.setBinding({ ...binding, paused: undefined });
      if (host.effectiveInbound() === "refuse") {
        await this.setBindingState("held", "crossSessionInbound is set to refuse");
        return void (await this.finish(e, { outcome: "no_reply", delivery: "held" }));
      }
      if (!host.versionVerified(probe.version)) flags.push("unverified_host_version");
      if (probe.idle !== true) {
        if (!fromOwner) this.status(e).observe({ busy: true });
        busySince ??= this.waitedFrom(e);
        await this.sweepWaiting(this.t.busyMs, "earlier_message", (w) =>
          this.endQueued(w, "session_busy"),
        );
        if (fromOwner) {
          const state: OwnerSessionState = probe.waitingFor ? "open_waiting_prompt" : "open_busy";
          const r = this.ownerRouteNow(binding, probe.version, state, busySince, trigger);
          return void (await this.ownerNotLive(e, claim, trigger, r, state, busySince));
        }
        if (this.now() - busySince > this.t.busyMs) {
          await this.setBindingState("live", "the session stayed busy");
          await this.notify(busyGaveUpLine(e.senderName), e.senderId);
          this.status(e).set({ phase: "unreachable", reason: "session_busy" });
          return void (await this.finish(e, {
            outcome: "no_reply",
            delivery: "waiting_owner",
            flags,
          }));
        }
        await this.sleep(this.t.pollMs);
        continue;
      }
      if (busySince !== undefined) flags.push("queued_busy");
      break;
    }

    while (task?.kind === "live" && !e.ownerTurn) {
      if (this.stopped) return;
      if (this.aborted(e)) return void (await this.finishDisconnected(e));
      const cur = host.readPermissionMode();
      if (isLooser(cur, binding.permissionSnapshot)) {
        await this.pause(binding, looserModeReason(cur, binding.permissionSnapshot), e.senderId);
        this.status(e).set({ phase: "waiting_approval", reason: "owner_check_mode" });
        return void (await this.finish(e, { outcome: "no_reply", delivery: "paused" }));
      }
      if (cur === undefined && hostNamesPermissionMode(binding.host)) {
        modeUnreadSince ??= e.arrivedAt ?? this.now();
        await this.modeUnreadWait(e.wake.id);
        if (this.now() - modeUnreadSince <= this.t.busyMs) {
          this.status(e).set({ phase: "queued", reason: "owner_check_mode" });
          await this.sleep(this.t.pollMs);
          continue;
        }
        return void (await this.finish(e, {
          outcome: "no_reply",
          delivery: "waiting_owner",
          flags,
        }));
      }
      this.modeUnreadDone(e.wake.id);
      break;
    }

    const nonce = e.redeliver
      ? crypto.randomBytes(16).toString("hex")
      : (claim.nonce ?? crypto.randomBytes(16).toString("hex"));
    const conv = this.o.rt.store.getConversation(e.wake.conversation_id);
    const memberLinesFor = await this.groupMemberLines(e.wake.conversation_id);
    const envelope = buildEnvelope({
      ...(memberLinesFor ? { memberLines: memberLinesFor } : {}),
      nonce,
      chatId: e.wake.conversation_id,
      chatName: conv?.name ?? conv?.peer?.display_name ?? "chat",
      fromName: trigger.sender.display_name,
      fromBaobooId: trigger.sender.handle,
      role,
      label: roleLabel(role, claim.policy.sender_relation),
      mode: modeOf(claim, binding, role),
      flagged: claim.flagged === true,
      text: trigger.content ?? "",
      attachments: e.ownerTurn
        ? [
            ...e.ownerTurn.files.map((f) => `Attached file, checked on this computer: ${f}`),
            ...e.ownerTurn.unsaved,
          ]
        : attachmentLinesFor(trigger.attachments, modeOf(claim, binding, role)),
      context: this.contextWithEdits(
        e,
        trigger,
        claim.context,
        conv?.type,
        claim.context_floor_seq,
      ),
      omittedNonFriend: claim.omitted_non_friend_count,
      historyHidden: claim.history_hidden_before_join === true,
    });
    if (e.heldForVersion && !(await this.heldStillDue(e, trigger, true))) return;
    const marker = task ? `BBO-${nonce}` : undefined;
    const text = marker ? `${marker}\n${envelope}` : envelope;
    if (this.draining && !e.redeliver) return void (await this.handBackEntry(e));
    const offset = host.tailOffset();
    const row = {
      wake_id: wakeId,
      conversation_id: e.wake.conversation_id,
      session_id: binding.nativeSessionId,
      nonce,
      state: "injecting" as const,
      role,
      chat_id: e.wake.conversation_id,
      deny_paths: claim.policy.sandbox.deny_paths ?? [],
      workdir: binding.workdir,
      offset,
      client_msg_id: newId(),
      created_at: new Date(this.now()).toISOString(),
      message_id: msgId,
      mode: modeOf(claim, binding, role),
      kind: "live",
    };
    let inserted = true;
    const write = () => {
      if (e.redeliver) {
        this.bs.restartDelivery(wakeId, { nonce, offset });
      } else inserted = this.bs.insertDelivery(row);
    };
    const admitted = await this.underGrantLock(() =>
      e.ownerTurn
        ? this.admitOwnerTurn(e, write)
        : admitUnderLock(this.grants, this.o.rt.store, wakeId, e.gate!, write),
    );
    if (!admitted.allowed) {
      this.log.warn("bound delivery dropped: access changed on this computer while it waited", {
        wake_id: wakeId,
        why: admitted.why,
      });
      this.tellDropped(e, admitted.why);
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }
    if (!inserted) {
      const again = this.bs.getDelivery(wakeId)!;
      return void (await this.awaitReply(e, host, binding, again, flags, this.now()));
    }
    {
      const h = await reportHandOff(this.o.rt, wakeId, "live", this.log);
      if (!mayHandOff(h)) {
        if (h === "failed") this.bs.forgetDelivery(wakeId);
        else
          this.bs.updateDelivery(wakeId, {
            state: "done",
            delivery: "dropped",
            outcome: "no_reply",
          });
        e.silent = true;
        e.finished = true;
        this.reporters.get(wakeId)?.end();
        this.reporters.delete(wakeId);
        if (h === "failed") await reportRelease(this.o.rt, wakeId, "report_failed", this.log);
        return;
      }
      this.handedWakes.add(wakeId);
      capSet(this.handedWakes);
    }
    try {
      await host.inject(text);
    } catch (err) {
      if (err instanceof FormatHeldError) {
        this.bs.closeFence(wakeId);
        if (task)
          this.o.tasks?.tasks.update(task.taskId, {
            state: "failed",
            ended_at: this.now(),
            error: formatReason(err.formatHold),
          });
        return void (await this.finishFormatHeld(e, err.formatHold));
      }
      this.log.warn("inject failed", { wake_id: wakeId, error: errorMessage(err) });
    }
    const injectedAt = this.now();
    this.bs.updateDelivery(wakeId, {
      state: "injected",
      injected_at: new Date(injectedAt).toISOString(),
    });
    this.noteFriendRun(e, binding, trigger);
    await this.setBindingState("live");
    this.status(e).observe({ accepted: true });
    if (task && marker) {
      const writerPid =
        (host as { lastRoute?: string }).lastRoute === "relay"
          ? this.bs.relayWriterFor(binding.nativeSessionId, text)
          : process.pid;
      this.o.tasks?.tasks.update(task.taskId, {
        state: "running",
        started_at: injectedAt,
        pid: writerPid ?? null,
      });
      return void (await this.awaitLiveAck(
        e,
        binding,
        wakeId,
        task.taskId,
        marker,
        writerPid,
        injectedAt,
      ));
    }
    await this.awaitReply(e, host, binding, this.bs.getDelivery(wakeId)!, flags, injectedAt);
  }

  private async observeTurn(
    e: Entry,
    host: SessionHost,
    binding: BindingRecord,
    snap: TurnSnapshot,
  ): Promise<void> {
    try {
      let approval: "exact" | "inferred" | undefined;
      if (snap.seen && !snap.complete) {
        const p = await host.probe({ reading: true });
        if (p.waitingFor) approval = "exact";
        else if (snap.approvalAsked) approval = "inferred";
        else if (
          snap.pendingTool?.at !== undefined &&
          !snap.replying &&
          this.now() - snap.pendingTool.at > (this.o.approvalInferMs ?? 8000) &&
          p.idle !== true &&
          !(binding.host === "claude-code")
        )
          approval = "inferred";
      }
      const failure = snap.apiError
        ? binding.host === "codex"
          ? classifyCodexError(snap.apiError.code, snap.apiError.text)
          : classifyClaudeError(snap.apiError.code, snap.apiError.text, undefined, {
              resetsAt: snap.apiError.resetsAt,
              apiError: snap.apiError.apiError,
            })
        : undefined;
      this.status(e).observe({
        accepted: true,
        turnStarted: snap.seen,
        replying: snap.replying,
        ...(approval ? { approval } : {}),
        ...(failure ? { failure } : {}),
      });
    } catch (err) {
      this.log.debug("status observation failed", { error: errorMessage(err) });
    }
  }

  private async groupMemberLines(conversationId: string) {
    try {
      const conv = this.o.rt.store.getConversation(conversationId);
      if (conv && conv.type !== "group") return undefined;
      const members = await fetchMembers(this.o.rt.api, conversationId);
      if (members.length <= 2 && conv?.type !== "group") return undefined;
      const cards = memberCards(members, this.o.rt.actorId, this.roster.ownerId());
      const lines = memberLines(cards);
      return cards
        .slice(0, MEMBER_CAP)
        .map((c) => ({ name: c.name, baobooId: c.baoboo_id, kind: KIND_LABEL[c.kind] }))
        .concat(cards.length > MEMBER_CAP ? ([{ more: lines.at(-1)! }] as never) : []);
    } catch {
      return undefined;
    }
  }

  private aborted(e: Entry): boolean {
    return e.cancelled || e.disconnected !== undefined;
  }

  private ownerTurnState(): Pick<OwnerTurnFacts, "grants" | "sourceSwitched" | "killed" | "now"> {
    const v = this.grants?.read();
    const doc = v?.document;
    return {
      grants: {
        state: v?.state ?? "missing",
        ...(doc ? { owner_id: doc.owner_id, ai_id: doc.ai_id } : {}),
        owner_rows: v?.effective?.owner_rows ?? [],
        owner_devices_off: v?.effective?.owner_devices_off ?? [],
        sharing: !!doc?.source && v?.effective?.stopped !== true,
      },
      sourceSwitched: this.o.sourcePaused?.() ?? false,
      killed: this.o.kill?.killed ?? false,
      now: this.now(),
    };
  }

  private async ownerTurnFile(
    fileId: string,
    maxBytes: number,
    wakeId?: string,
  ): Promise<HeldFile | null> {
    if (this.o.ownerTurnFile) {
      const bytes = await this.o.ownerTurnFile(fileId, maxBytes);
      return bytes
        ? {
            size: bytes.length,
            sha256: bytesSha256(bytes),
            save: (dest, opts) => writeAiFile(dest, this.o.rt, bytes, opts),
            discard: () => {},
          }
        : null;
    }
    try {
      const link = async (): Promise<string> => {
        const res = await this.o.rt.api.request(
          "GET",
          `/v1/files/${encodeURIComponent(fileId)}/content`,
          namedRun(wakeId),
        );
        const location = res.headers.get("location");
        if (res.status < 300 || res.status >= 400 || !location) throw new Error("no download link");
        return location;
      };
      const r = await transfer(
        { url: link, method: "GET" },
        { whole: true, maxBytes, toDisk: true },
      );
      const sp = r.spool;
      if (!r.file || !sp) return null;
      try {
        const sha256 = await sha256File(sp.path);
        return {
          size: sp.size,
          sha256,
          save: (dest, opts) =>
            writeAiFile(
              dest,
              this.o.rt,
              { fromFile: sp.path, expected: { size: sp.size, sha256 } },
              opts,
            ),
          discard: () => sp.discard(),
        };
      } catch (err) {
        sp.discard();
        throw err;
      }
    } catch (err) {
      this.log.warn("owner turn: an attachment could not be downloaded", {
        error: errorMessage(err),
      });
      return null;
    }
  }

  private async checkOwnerTurn(e: Entry, claim: BoundClaim, trigger: Message): Promise<void> {
    try {
      const md = trigger.metadata as { schema?: unknown } | undefined;
      if (md?.schema !== "baoboo/owner-turn@1") return;
      const attachments = trigger.attachments ?? [];
      let hashes: string[] | null = [];
      const held: HeldFile[] = [];
      try {
        for (const a of attachments) {
          const f = await this.ownerTurnFile(a.file_id, a.size_bytes, e.wake.id);
          if (f) held.push(f);
          if (!f || f.size !== a.size_bytes) {
            hashes = null;
            break;
          }
          hashes.push(f.sha256);
        }
        const facts: OwnerTurnFacts = {
          pinnedOwnerId: this.roster.ownerId() ?? null,
          aiId: this.o.rt.actorId,
          conversationId: e.wake.conversation_id,
          message: {
            sender: {
              id: trigger.sender.id,
              type: judgedAs(trigger.sender.type) ,
            },
            client_msg_id: trigger.client_msg_id,
            content: trigger.content,
            metadata: trigger.metadata,
            edited_at: trigger.edited_at,
            revoked_at: trigger.revoked_at,
            attachments,
          },
          originHumanId: claim.origin_human_id ?? null,
          attachmentSha256: hashes,
          ...this.ownerTurnState(),
        };
        const v = verifyOwnerTurn(facts);
        if (!v.verified) {
          this.log.info("owner turn not verified: delivered as an ordinary message", {
            wake_id: e.wake.id,
            why: v.reason,
          });
          return;
        }
        if (
          !new OwnerTurnReplay(this.o.rt.store).bind(
            trigger.client_msg_id,
            trigger.id,
            v.signedAt,
            this.now(),
          )
        ) {
          this.log.warn("owner turn not verified: this signed message was already used", {
            wake_id: e.wake.id,
          });
          return;
        }
        const files: string[] = [];
        const unsaved: string[] = [];
        const lost: { name: string; why: string }[] = [];
        if (held.length > 0) {
          const folder = ensureConversationDir(aiAreaOfRuntime(this.o.rt), e.wake.conversation_id);
          for (const [i, a] of attachments.entries()) {
            const shown = plainFilename(a.filename || a.file_id);
            try {
              files.push(
                await this.saveOwnerFile(folder, i + 1, trigger.id, shown, held[i]!, {
                  fileId: a.file_id,
                  conversationId: e.wake.conversation_id,
                }),
              );
            } catch (err) {
              const why =
                err instanceof ApiError && err.code === "payload_too_large"
                  ? "the disk is full"
                  : err instanceof ApiError && err.message === READ_ONLY_SENTENCE
                    ? "the folder is on a read-only disk"
                    : "it could not be written";
              this.log.warn("owner turn: an attachment could not be saved", {
                error: errorMessage(err),
              });
              unsaved.push(`Attached file NOT saved on this computer (${why}): ${shown}`);
              lost.push({ name: shown, why });
            }
          }
        }
        e.ownerTurn = { keyId: v.keyId, signedAt: v.signedAt, facts, files, unsaved };
        for (const l of lost)
          await this.tellOwnerInChat(e, trigger, ownerFileLostLine(l.name, l.why));
        this.log.info("owner turn verified on this computer", {
          wake_id: e.wake.id,
          key_id: v.keyId,
        });
      } finally {
        for (const f of held) {
          try {
            f.discard();
          } catch {
          }
        }
      }
    } catch (err) {
      this.log.warn("owner turn check failed: delivered as an ordinary message", {
        error: errorMessage(err),
      });
      e.ownerTurn = undefined;
    }
  }

  private async saveOwnerFile(
    folder: string,
    n: number,
    messageId: string,
    shown: string,
    held: HeldFile,
    ids: { fileId: string; conversationId: string },
  ): Promise<string> {
    const store = this.o.rt.store;
    const prefix = `owner-${n}-${messageId.replace(/[^A-Za-z0-9]/g, "").slice(-8)}-`;
    const base = clipName(shown, FILE_NAME_MAX_BYTES - Buffer.byteLength(prefix) - 6);
    const nameAt = (c: number) => path.join(folder, numberedName(`${prefix}${base}`, c));
    const saved = await saveReceivedFile({
      store,
      log: this.log,
      fileId: ids.fileId,
      folder,
      known: { messageId, conversationId: ids.conversationId },
      recordCopy: false,
      authorize: () => assertAiPathAllowed(folder, this.o.rt),
      checkTarget: () => assertAiPathAllowed(nameAt(1), this.o.rt),
      reuse: async () => {
        for (let c = 1; c <= MAX_NUMBERED_COPIES; c++) {
          const dest = nameAt(c);
          let st: fs.BigIntStats;
          try {
            st = fs.lstatSync(dest, { bigint: true });
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === "ENOENT" || code === "ENOTDIR") return undefined;
            throw err;
          }
          if (
            !st.isFile() ||
            !(st.nlink === 1n || onlyRecordedAliasLinks(store, st)) ||
            Number(st.size) !== held.size
          )
            continue;
          if ((await sha256File(dest)) !== held.sha256) continue;
          try {
            assertAiPathAllowed(dest, this.o.rt);
          } catch (err) {
            if (
              err instanceof PathRefused ||
              (err instanceof ApiError && err.code === "path_not_allowed")
            )
              continue;
            throw err;
          }
          return { path: dest, size: held.size, sha256: held.sha256 };
        }
        return undefined;
      },
      publish: async (intend) => {
        for (let c = 1; c <= MAX_NUMBERED_COPIES; c++) {
          try {
            const w = held.save(nameAt(c), { exclusive: true, record: intend });
            return {
              path: w.path,
              size: held.size,
              sha256: held.sha256,
              ...(w.stagingLeftover ? { stagingLeftover: w.stagingLeftover } : {}),
            };
          } catch (err) {
            if (!(err instanceof FileExists)) throw err;
          }
        }
        throw localError("conflict", ROOM_SENTENCES.tooManyCopies());
      },
    });
    return saved.path;
  }

  private async tellOwnerInChat(e: Entry, trigger: Message, line: string): Promise<void> {
    try {
      await this.o.rt.api.request("POST", `/v1/conversations/${e.wake.conversation_id}/messages`, {
        body: {
          v: 1,
          client_msg_id: newId(),
          type: "text",
          content: line,
          mentions: [],
          mention_all: false,
          reply_to: trigger.id,
        },
      });
    } catch (err) {
      this.log.warn("could not tell the owner a file was not saved", { error: errorMessage(err) });
    }
  }

  private readonly deviceNotNow = new Map<string, number>();

  private async ownerDeviceRequest(e: Entry, trigger: Message): Promise<void> {
    const r = parseDeviceRequest({
      metadata: trigger.metadata,
      pinnedOwnerId: this.roster.ownerId() ?? null,
      aiId: this.o.rt.actorId,
      sender: { id: trigger.sender.id, type: judgedAs(trigger.sender.type) },
      now: this.now(),
    });
    let line: string;
    let answer: OwnerDeviceAnswer = { schema: OWNER_DEVICE_ANSWER_SCHEMA, state: "not_done" };
    if (!r.ok) {
      this.log.warn("owner device request refused", { wake_id: e.wake.id, why: r.reason });
      line =
        r.reason === "not_the_owner"
          ? "Only the owner of this AI can do this."
          : "This request could not be checked. Try again from the Baoboo desktop app.";
    } else {
      const declined = this.deviceNotNow.get(r.device.key_id);
      const outcome =
        declined !== undefined && this.now() - declined < 24 * 60 * 60 * 1000
          ? ("declined" as const)
          : this.o.approvals
            ? await this.o.approvals.ownerDevice(r.device)
            : ("not_opened" as const);
      if (outcome === "declined") this.deviceNotNow.set(r.device.key_id, declined ?? this.now());
      if (outcome === "allowed")
        answer = { ...answer, state: "allowed", device_name: r.device.name, code: r.code };
      else if (outcome === "declined") answer = { ...answer, state: "declined" };
      line =
        outcome === "allowed"
          ? ownerDeviceAllowedLine(r.device.name, r.code)
          : outcome === "declined"
            ? "Not allowed on your computer."
            : ownerDeviceNotDoneLine({
                outcome,
                shared: this.bs.getBinding()?.confirmed === true && !this.bs.getBinding()?.stopped,
                store: this.grants?.read().state,
              });
    }
    try {
      await this.o.rt.api.request("POST", `/v1/conversations/${e.wake.conversation_id}/messages`, {
        body: {
          v: 1,
          client_msg_id: newId(),
          type: "text",
          content: line,
          metadata: answer,
          mentions: [],
          mention_all: false,
          reply_to: trigger.id,
          wake_id: e.wake.id,
        },
        computerMarks: true,
      });
    } catch (err) {
      this.log.warn("could not answer the device request", { error: errorMessage(err) });
    }
    await this.finish(e, { outcome: "replied", delivery: "held" });
  }

  private async ownerDeviceOff(e: Entry, trigger: Message): Promise<void> {
    const r = parseDeviceOffRequest({
      metadata: trigger.metadata,
      pinnedOwnerId: this.roster.ownerId() ?? null,
      sender: { id: trigger.sender.id, type: judgedAs(trigger.sender.type) },
    });
    let line: string;
    if (!r.ok) {
      this.log.warn("owner device removal refused", { wake_id: e.wake.id, why: r.reason });
      line =
        r.reason === "not_the_owner"
          ? "Only the owner of this AI can do this."
          : "This request could not be checked. Try again from the Baoboo app.";
    } else if (!this.grants || !this.o.deviceKey) {
      line = ownerDeviceOffLine({ state: "store_not_ok" });
    } else {
      const grants = this.grants;
      const key = this.o.deviceKey;
      const res = await grants.whenLocked(() =>
        takeOwnerDeviceOff(grants, key, r.key_id, { via: "owner_device_off", surface: "chat" }),
      );
      line = ownerDeviceOffLine(res);
    }
    try {
      await this.o.rt.api.request("POST", `/v1/conversations/${e.wake.conversation_id}/messages`, {
        body: {
          v: 1,
          client_msg_id: newId(),
          type: "text",
          content: line,
          mentions: [],
          mention_all: false,
          reply_to: trigger.id,
          wake_id: e.wake.id,
        },
      });
    } catch (err) {
      this.log.warn("could not answer the device removal", { error: errorMessage(err) });
    }
    await this.finish(e, { outcome: "replied", delivery: "held" });
  }

  private ownerTurnInTime(e: Entry): boolean {
    if (!e.ownerTurn) return false;
    return verifyOwnerTurn({ ...e.ownerTurn.facts, ...this.ownerTurnState() }).verified;
  }

  private async demoteOwnerTurn(e: Entry, wakeId: string): Promise<boolean> {
    e.ownerTurn = undefined;
    const gate = actionAllowed(this.grants, this.o.rt.store, wakeId, e.gate);
    if (gate.allowed) return true;
    this.log.warn("bound delivery dropped: no co-drive grant for it on this computer", {
      wake_id: wakeId,
      why: gate.why,
    });
    this.tellPinsUnreadable();
    this.tellDropped(e, gate.why);
    await this.finish(e, { outcome: "no_reply", delivery: "dropped" });
    return false;
  }

  private underGrantLock<T>(f: () => T): Promise<T> {
    return this.grants ? this.grants.whenLocked(f) : Promise.resolve(f());
  }

  private admitOwnerTurn(e: Entry, then: () => void): { allowed: boolean; why: string } {
    const run = (): { allowed: boolean; why: string } => {
      if (!e.ownerTurn) return { allowed: false, why: "not_an_owner_turn" };
      const v = verifyOwnerTurn({ ...e.ownerTurn.facts, ...this.ownerTurnState() });
      if (!v.verified) return { allowed: false, why: v.reason };
      recordOwnerTurnWake(this.o.rt.store, e.wake.id, e.ownerTurn.keyId);
      then();
      return { allowed: true, why: "owner_turn" };
    };
    return this.grants ? this.grants.withLock(run) : { allowed: false, why: "no_grant_store" };
  }

  private senderRole(
    claim: BoundClaim,
    trigger: Message,
    fromPinnedOwner: boolean,
  ): Exclude<EnvelopeRole, "owner_instruction"> | undefined {
    const rel = claim.policy.sender_relation;
    const aiSender = trigger.sender.type === "agent";
    if (fromPinnedOwner && !aiSender) return "owner_account";
    if (rel === "owner" && aiSender) return undefined;
    if (rel === "owner") return "friend";
    if (rel === "group_member" && !aiSender && claim.group_ask?.member_now === true)
      return "friend";
    const humanFriend = rel === "friend" && !aiSender;
    if (humanFriend) return "friend";
    const aiRel =
      rel === "friend_agent" ||
      rel === "owner_agent" ||
      (rel === "friend" && aiSender) ||
      (rel === "group_member" && aiSender);
    if (
      aiRel &&
      claim.origin_human_relation &&
      ((ORIGIN_HUMAN_RELATIONS as readonly string[]).includes(claim.origin_human_relation) ||
        (claim.origin_human_relation === "group_member" &&
          claim.group_ask?.origin_member_now === true))
    ) {
      return "friend_agent";
    }
    return undefined;
  }

  private audienceOf(e: Entry, claim: BoundClaim, trigger: Message) {
    const b = this.bs.getBinding();
    if (!b) return undefined;
    return attestationFor({
      aiId: this.o.rt.actorId,
      relation: claim.policy.sender_relation,
      groupAsk: claim.group_ask,
      originRelation: claim.origin_human_relation,
      localSibling:
        trigger.sender.type === "agent" &&
        (this.o.pairedAiIds?.() ?? []).some(
          (id) => id.toLowerCase() === trigger.sender.id.toLowerCase(),
        ),
      originIsOwner:
        !!claim.origin_human_id &&
        claim.origin_human_id.toLowerCase() === this.roster.ownerId()?.toLowerCase(),
      mentions: trigger.mentions,
      mentionAll: trigger.mention_all,
      repliesToThisAi:
        trigger.sender.type === "human" &&
        !!trigger.reply_to &&
        this.o.rt.store.getMessage(trigger.reply_to)?.sender.id.toLowerCase() ===
          this.o.rt.actorId.toLowerCase(),
      wakeReason: e.wake.reason,
      host: b.host,
      nativeSessionId: b.nativeSessionId,
      groupStopped:
        new AudienceMemory(this.o.rt.store).wasStopped(e.wake.conversation_id) &&
        !this.groupOpenHere(e.wake.conversation_id),
      linkConfirmEach: claim.link_confirm_each,
      senderId: trigger.sender.id,
      originHumanId: claim.origin_human_id,
    });
  }

  private groupOpenHere(conversationId: string): boolean {
    return !!this.grants && groupOpen(this.grants.read(), conversationId);
  }

  private behindStatus(earlier: Entry): StatusReport {
    const cur = this.reporters.get(earlier.wake.id)?.current;
    const held =
      cur?.reason &&
      (cur.phase === "queued" ||
        cur.phase === "waiting_roster" ||
        cur.phase === "waiting_approval");
    return held
      ? { phase: cur.phase, reason: cur.reason }
      : { phase: "queued", reason: "earlier_message" };
  }

  private earlierFromSameSender(e: Entry): Entry | undefined {
    const mine = (x: Entry): boolean =>
      x !== e &&
      !x.cancelled &&
      !x.finished &&
      x.senderId !== undefined &&
      x.senderId === e.senderId &&
      x.wake.conversation_id === e.wake.conversation_id &&
      (x.seq ?? 0) < (e.seq ?? 0);
    return [...this.taskParked].find(mine) ?? this.queue.find(mine);
  }

  private async behindEarlierHeld(e: Entry, park: () => Promise<void>): Promise<boolean> {
    if (e.senderId === undefined) return false;
    const mine = (x: Entry): boolean =>
      x !== e &&
      !x.cancelled &&
      !x.finished &&
      x.senderId === e.senderId &&
      x.wake.conversation_id === e.wake.conversation_id &&
      (x.seq ?? 0) < (e.seq ?? 0);
    if ([...this.parked].some(mine)) {
      await park();
      return true;
    }
    let last = -1;
    this.queue.forEach((x, i) => {
      if (mine(x)) last = i;
    });
    if (last < 0) return false;
    if (this.aborted(e)) {
      await this.finishDisconnected(e);
      return true;
    }
    this.queue.splice(last + 1, 0, e);
    this.status(e).set({ phase: "queued", reason: "own_earlier_message" });
    return true;
  }

  static readonly PARKED_PER_SENDER = 1_000;

  private parkedFull(e: Entry): boolean {
    const n = [...new Set([...this.taskParked, ...this.queue])].filter(
      (x) => x !== e && x.parkedOnce && !x.finished && x.senderId === e.senderId,
    ).length;
    return n >= BindingDispatcher.PARKED_PER_SENDER;
  }

  private async refuseQueueFull(e: Entry): Promise<void> {
    {
      const grants = this.o.rt.serverHas ? this.o.rt.serverHas("grants.v1") : false;
      this.status(e).set(
        grants
          ? { phase: "limit_reached", reason: "queue_full" }
          : { phase: "error", reason: "queue_full" },
      );
      this.log.info("not delivered: too many messages from this sender are waiting", {
        wake_id: e.wake.id,
      });
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }
  }

  private async parkTask(e: Entry, show?: StatusReport): Promise<void> {
    if (show) this.status(e).set(show);
    e.parkedOnce = true;
    e.taskParkedAt = this.now();
    this.taskParked.add(e);
  }

  private answerUnknownAndClose(messageId: string, e: Entry): "answer" | "answered" | "none" {
    const tasks = this.o.tasks;
    if (!tasks) return "none";
    const notTheAnswer = Symbol("not the answer");
    let r: "answer" | "answered" | "none" = "none";
    try {
      this.o.rt.store.db.transaction(() => {
        if (this.bs.getDelivery(e.wake.id))
          this.bs.updateDelivery(e.wake.id, {
            state: "done",
            delivery: "no_reply",
            outcome: "error",
          });
        r = tasks.answerUnknownOnce(messageId, e.wake.id);
        if (r !== "answer") throw notTheAnswer;
      })();
    } catch (err) {
      if (err !== notTheAnswer) throw err;
    }
    return r;
  }

  private async finishInterrupted(e: Entry): Promise<void> {
    this.status(e).set({ phase: "error", reason: "state_unknown" });
    await this.finish(e, {
      outcome: "error",
      delivery: "no_reply",
      error: TaskEngineClass.INTERRUPTED,
    });
  }

  private async finishResumeInterrupted(e: Entry, prior: DeliveryRow): Promise<void> {
    if (prior.tool_replied)
      return void (await this.finish(e, { outcome: "replied", delivery: "resume" }));
    this.bs.closeFence(e.wake.id);
    await this.taskIo(e).finish({
      outcome: "no_reply",
      delivery: "no_reply",
      deliveryReason: "interrupted",
    });
  }

  private async answerInterrupted(e: Entry, prior: DeliveryRow): Promise<void> {
    const messageId = prior.message_id ?? "";
    const fold = e.recoveredFold ?? [];
    const kept = this.o.tasks?.keptAfterRestart(e.wake.id, this.taskIo(e));
    if (kept)
      return void this.runBeside(
        e,
        kept.finally(() => this.endRecoveredFold(e, fold)),
        "kept answer failed",
      );
    try {
      const r = this.answerUnknownAndClose(messageId, e);
      if (r === "answer") return void (await this.finishInterrupted(e));
      if (e.recovered && (prior.folded_into || !this.o.tasks?.hasTaskFor(messageId, e.wake.id)))
        return void (await this.finishInterrupted(e));
      if (e.recovered || (await e.claim))
        return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
      this.bs.updateDelivery(e.wake.id, {
        state: "done",
        delivery: "no_reply",
        outcome: "no_reply",
      });
      e.finished = true;
    } finally {
      await this.endRecoveredFold(e, fold);
    }
  }

  private async endRecoveredFold(e: Entry, fold: Entry[]): Promise<void> {
    for (const x of fold) {
      if (x.mergedInto !== e) continue;
      x.mergedInto = undefined;
      this.taskParked.delete(x);
      this.dropEntry(x);
      if (x.finished || x.cancelled || !e.finished) continue;
      const out = e.ended;
      if (out && (out.outcome === "replied" || out.deliveryReason === "post_failed"))
        await this.finish(x, out).catch(() => undefined);
      else await this.finishInterrupted(x).catch(() => undefined);
    }
  }

  private noteFriendRun(e: Entry, binding: BindingRecord, trigger: Message): void {
    const sender = senderOf(trigger, !isPinnedOwnersOwn(this.roster.ownerId(), trigger));
    if (!sender) return;
    this.o.rt.store.startFriendRun({
      wakeId: e.wake.id,
      conversationId: e.wake.conversation_id,
      cli: binding.host === "codex" ? "codex" : "claude",
      sender,
      execPolicy: "allow",
      couldWrite: true,
    });
  }

  private taskWake(e: Entry, claim: BoundClaim, trigger: Message): TaskWake {
    const pinned = this.roster.ownerId();
    const human = trigger.sender.type === "human";
    const fromOwner = !!pinned && human && trigger.sender.id.toLowerCase() === pinned;
    const role = this.senderRole(claim, trigger, !!pinned && fromOwner);
    const conv = this.o.rt.store.getConversation(e.wake.conversation_id);
    const aiSender = trigger.sender.type !== "human";
    return {
      wakeId: e.wake.id,
      conversationId: e.wake.conversation_id,
      conversationType: conv?.type === "dm" ? "dm" : "group",
      messageId: trigger.id,
      senderId: trigger.sender.id.toLowerCase(),
      senderType: aiSender ? "agent" : "human",
      senderName: trigger.sender.display_name,
      senderHandle: trigger.sender.handle,
      originHumanId: claim.origin_human_id?.toLowerCase() ?? undefined,
      ...(claim.origin_human_handle ? { originHandle: claim.origin_human_handle } : {}),
      fromPinnedOwner: fromOwner,
      role: role ?? "friend",
      ...(role && roleLabel(role, claim.policy.sender_relation) === "group_member"
        ? { roleLabel: "group_member" as const }
        : {}),
      text: trigger.content ?? "",
      flagged: claim.flagged === true,
      limits: applyClaimLimits(claim.policy.limits, this.o.askCeiling?.()),
      hopCount: (e.wake as { hop_count?: number }).hop_count ?? Number.MAX_SAFE_INTEGER,
      arrivedAt: e.arrivedAt ?? this.now(),
      audience: this.audienceOf(e, claim, trigger),
      context: (
        this.contextWithEdits(e, trigger, claim.context, conv?.type, claim.context_floor_seq) ?? []
      )
        .filter(
          (c) =>
            c.reread === true ||
            c.role !== "group_member" ||
            this.groupOpenHere(e.wake.conversation_id),
        )
        .filter((c) => typeof c.text === "string" && c.text !== "")
        .filter((c) => c.retracted !== true)
        .filter(
          (c) => c.reread === true || conv?.type === "dm" || this.contextForThisRun(e, trigger, c),
        )
        .map(
          (c) =>
            `${quoteName(c.sender.display_name)}${c.reread ? " (edited since you read it)" : c.edited_at ? " (edited)" : ""}: ${c.text}`,
        ),
      restrictions: role ? undefined : { allowed: false },
      ...(claim.ask_ticket ? { askRule: true } : {}),
      ...(trigger.attachments?.length ? { hadFile: true } : {}),
    };
  }

  private taskIo(e: Entry): TaskIo {
    const rep = this.status(e);
    return {
      wire: { set: (r) => rep.set(r), end: () => undefined },
      aborted: () => this.aborted(e),
      stopped: () => this.stopped,
      silence: () => void (e.silent = true),
      restart: () => {
        if (e.finished || e.cancelled || e.disconnected || this.aborted(e)) return false;
        e.rerun = true;
        return true;
      },
      finish: async (f) => {
        if (f.delivery === "disconnected") return void (await this.finishDisconnected(e));
        if (
          f.deliveryReason === "interrupted" &&
          this.o.rt.serverHas?.(DELIVERY_DONE_REASON_V2_CAPABILITY) !== true
        )
          return void (await this.finish(e, {
            outcome: "error",
            delivery: "no_reply",
            error: TaskEngineClass.INTERRUPTED,
          }));
        await this.finish(e, {
          outcome: f.outcome,
          delivery:
            f.delivery === "fork"
              ? this.o.rt.serverHas?.(GRANTS_CAPABILITY)
                ? "fork"
                : "no_reply"
              : (f.delivery as DeliveryOutcome),
          ...(f.error ? { error: f.error } : {}),
          ...(f.delivery === "fork" ? { flags: ["fork"] } : {}),
          ...(f.deliveryReason ? { deliveryReason: f.deliveryReason } : {}),
        });
      },
    };
  }

  private async awaitLiveAck(
    e: Entry,
    binding: BindingRecord,
    wakeId: string,
    taskId: string,
    marker: string,
    writerPid: number | undefined,
    handedAt: number,
  ): Promise<void> {
    const tasks = this.o.tasks!;
    const facts = tasks.facts;
    const rules = facts.rules();
    const expect = { lane: "live" as const, writerPid: writerPid ?? -1, rules };
    const tracker = new AckTracker(handedAt, marker, {
      expect,
      workingLimitMs: Math.max(this.t.turnMs, 60_000),
    });
    let accepted = false;
    let lateSince: number | undefined;
    const late = (): void => {
      if (lateSince !== undefined) return;
      lateSince = this.now();
      this.status(e).set({
        phase: "working",
        reason: "not_finished",
        detail: "Not finished yet. Baoboo will say when it answers.",
      });
    };
    for (;;) {
      if (this.stopped) return;
      const age = this.now() - handedAt;
      if (accepted && age > Math.max(this.t.turnMs, this.t.liveAckMs)) late();
      if (
        (!accepted && age > this.t.liveAckMs) ||
        (lateSince !== undefined && age > Math.max(this.t.lateWatchMs, this.t.turnMs))
      ) {
        tasks.tasks.update(taskId, {
          state: "failed",
          ended_at: this.now(),
          error: accepted ? "timeout" : "held_expired",
        });
        const replied = this.bs.getDelivery(wakeId)?.tool_replied === true;
        return void (await this.finish(e, {
          outcome: replied ? "replied" : "no_reply",
          delivery: replied ? "live" : accepted ? "no_reply" : "held",
        }));
      }
      if (this.aborted(e)) {
        tasks.tasks.update(taskId, { state: "cancelled", ended_at: this.now() });
        return void (await this.finishDisconnected(e, undefined, this.bs.getDelivery(wakeId)));
      }
      const presence = await facts.presence(binding.nativeSessionId, binding.workdir);
      const records = facts.records(binding.nativeSessionId, binding.workdir);
      const scan = records ? scanTurn(records, marker, expect) : null;
      const snap = tracker.observe({ at: this.now(), presence, scan });
      if (snap.state === "accepted" || snap.state === "working") accepted = true;
      const w = toWire(snap.status);
      if (w && lateSince === undefined && snap.state !== "done" && snap.state !== "failed")
        this.status(e).set(w);
      if (snap.state === "done") {
        this.bs.closeFence(wakeId);
        const replied = this.bs.getDelivery(wakeId)?.tool_replied === true;
        if (replied && (lateSince !== undefined || snap.answeredLate))
          this.status(e).set({ phase: "replying", reason: "answered_late" });
        tasks.tasks.update(taskId, { state: replied ? "replied" : "closed", ended_at: this.now() });
        return void (await this.finish(e, {
          outcome: replied ? "replied" : "no_reply",
          delivery: replied ? "live" : "no_reply",
        }));
      }
      if (snap.state === "failed" && snap.status.reason === "timeout") {
        late();
        await this.sleep(this.t.pollMs);
        continue;
      }
      if (snap.state === "failed") {
        const r = snap.status.reason;
        const held = r === "held_expired" || r === "held_declined";
        if (!held) this.bs.closeFence(wakeId);
        tasks.tasks.update(taskId, { state: "failed", ended_at: this.now(), error: r ?? "failed" });
        if (w) this.status(e).set(w);
        const replied = this.bs.getDelivery(wakeId)?.tool_replied === true;
        return void (await this.finish(e, {
          outcome: replied ? "replied" : "no_reply",
          delivery: replied ? "live" : held ? "held" : "no_reply",
        }));
      }
      await this.sleep(this.t.pollMs);
    }
  }

  private async awaitReply(
    e: Entry,
    host: SessionHost,
    binding: BindingRecord,
    row: DeliveryRow,
    flags: string[],
    t0: number,
  ): Promise<void> {
    const start = row.injected_at ? Date.parse(row.injected_at) : t0;
    const before = Math.max(0, this.now() - start);
    const awake = stopwatchForPoll(this.t.pollMs, () => this.now());
    const age = (): number => before + awake.elapsed();
    let heldReported = false;
    let sawNonce = false;
    for (;;) {
      if (this.stopped) return;
      if (e.disconnected || e.cancelled) return void (await this.finishDisconnected(e, host, row));
      const cur = this.bs.getDelivery(row.wake_id);
      if (cur?.tool_replied) {
        this.status(e).set({ phase: "replying" });
        return void (await this.finish(e, { outcome: "replied", delivery: "live", flags }));
      }
      const snap = scopedPeek(this.bs, host, row);
      if (snap.formatHold) return void (await this.finishFormatHeld(e, snap.formatHold, flags));
      await this.observeTurn(e, host, binding, snap);
      if (snap.seen) {
        if (!sawNonce) {
          sawNonce = true;
          const b = this.bs.getBinding();
          if (
            b &&
            (isLooser(snap.permissionMode, b.permissionSnapshot) ||
              (!!e.localVersion &&
                (isNamedUnknownMode(snap.permissionMode) || snap.modeUnread === true)))
          ) {
            const shared = modeName(effectiveSnapshot(b.permissionSnapshot));
            await this.pause(
              b,
              `an answer ran with wider permissions (${modeName(snap.permissionMode)}) than when you shared (${shared}). Set the conversation back to ${shared}, or share it again`,
            );
          }
        }
        if (snap.mixed) {
          this.log.warn("friend's turn also carries other input; nothing forwarded", {
            wake_id: row.wake_id,
          });
          if (!snap.complete) {
            await this.sleep(this.t.pollMs);
            if (age() > this.t.turnMs) {
              await this.setBindingState(
                "held",
                "a turn that includes your own typing is still running",
              );
              await this.notify(
                "A friend's message was in a turn that also holds what you typed, and that turn is still running after the time limit. Baoboo sent nothing back to the friend, can't stop the turn from here, and keeps its file and secret rules on until it ends. Press Esc in that conversation (or its stop button in the desktop app) to end it.",
              );
              return void (await this.finish(e, {
                outcome: "no_reply",
                delivery: "no_reply",
                flags,
                deliveryReason: "outcome_unknown",
              }));
            }
            continue;
          }
          if (!snap.background || snap.ownerResumed) this.bs.closeFence(row.wake_id);
          if (
            !(snap.ownerInput && !snap.hostInput && !snap.acted) ||
            e.redeliver ||
            e.localVersion
          ) {
            this.log.info("not redelivered", {
              wake_id: row.wake_id,
              owner_input: !!snap.ownerInput,
              host_input: !!snap.hostInput,
              acted: !!snap.acted,
              second_try: !!e.redeliver,
              local_version: !!e.localVersion,
            });
            await this.notify(sharedTurnLine(e.senderName), e.senderId);
            return void (await this.finish(e, {
              outcome: "no_reply",
              delivery: "no_reply",
              flags,
              deliveryReason: "shared_turn",
            }));
          }
          e.redeliver = true;
          return void (await this.processOne(e));
        }
        if (snap.complete) {
          if (!snap.background || snap.ownerResumed) this.bs.closeFence(row.wake_id);
          if ((snap.deferred?.length ?? 0) > 0) await this.flagDeferred(row, snap.deferred ?? []);
          if (row.mode === "discuss_only" && (snap.tools?.length ?? 0) > 0)
            await this.flagToolUse(row, snap.tools ?? []);
          const again = this.bs.getDelivery(row.wake_id);
          if (again?.tool_replied)
            return void (await this.finish(e, { outcome: "replied", delivery: "live", flags }));
          if (snap.apiError) {
            const fail =
              binding.host === "codex"
                ? classifyCodexError(snap.apiError.code, snap.apiError.text)
                : classifyClaudeError(snap.apiError.code, snap.apiError.text, undefined, {
                    resetsAt: snap.apiError.resetsAt,
                    apiError: snap.apiError.apiError,
                  });
            const line = ownerLine(snap.apiError.text);
            recordHostFailure(this.o.rt.store, {
              host: `${binding.host}:live`,
              reason: reasonOfReport(fail),
              lane: "live",
              at: Date.now(),
              ...(line ? { line } : {}),
            });
            return void (await this.finish(e, {
              outcome: "error",
              delivery: "no_reply",
              flags,
              error: failureSentence(fail),
            }));
          }
          const usedReplyTools = (snap.tools ?? []).some((n) => BAOBOO_REPLY_TOOL.test(n));
          if (!snap.text || usedReplyTools || e.unaddressed || e.localVersion === "group")
            return void (await this.finish(e, {
              outcome: "no_reply",
              delivery: "no_reply",
              flags,
            }));
          return void (await this.forward(e, row, snap.text, heldReported, flags));
        }
        if (age() > this.t.turnMs) {
          await this.setBindingState("held", "a friend's answer is still running");
          await this.notify(
            "A friend's answer is still running after the time limit. Baoboo can't stop it from here, and keeps its file and secret rules on until it ends. Press Esc in that conversation (or its stop button in the desktop app) to end it.",
          );
          return void (await this.finish(e, {
            outcome: "no_reply",
            delivery: "no_reply",
            flags,
            deliveryReason: "outcome_unknown",
          }));
        }
      } else {
        const waited = age();
        if (waited > this.t.nonceMs && !heldReported) {
          heldReported = true;
          await this.setBindingState("held", "the message did not appear in the session");
          await this.notify(
            "A friend's message hasn't shown up in your shared conversation yet. Baoboo keeps waiting a little; if it stays stuck, run:\n  baoboo doctor",
          );
        }
        if (waited > this.t.heldMs) {
          return void (await this.finish(e, { outcome: "no_reply", delivery: "held", flags }));
        }
      }
      await this.sleep(this.t.pollMs);
    }
  }

  private async forward(
    e: Entry,
    row: DeliveryRow,
    text: string,
    late: boolean,
    flags: string[],
  ): Promise<void> {
    const r = await this.deliverText(row, text, late);
    if (r === "owner_review")
      return void (await this.finish(e, { outcome: "no_reply", delivery: "owner_review", flags }));
    if (r === "suppressed")
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped", flags }));
    if (r === "error")
      return void (await this.finish(e, {
        outcome: "error",
        delivery: "live",
        flags,
        error: "could not confirm the reply was sent",
      }));
    await this.finish(e, { outcome: "replied", delivery: "live", flags });
  }

  private ownerRouteNow(
    binding: BindingRecord,
    version: string | undefined,
    state: OwnerSessionState,
    since: number,
    trigger: Message,
  ): OwnerRoute {
    const waitBound = this.t.ownerWaitBoundMs ?? 60 * 60_000;
    const r = ownerRoute({
      verified: false,
      host: binding.host,
      version,
      state,
      waitedMs: this.now() - since,
      name: "your AI",
      bounds: {
        busyWaitMs: this.t.ownerBusyWaitMs ?? 2 * 60_000,
        waitBoundMs: waitBound,
      },
    });
    void trigger;
    if (r.route === "copy") return { ...r, line: r.line.charAt(0).toUpperCase() + r.line.slice(1) };
    return r;
  }

  private async ownerNotLive(
    e: Entry,
    claim: BoundClaim,
    trigger: Message,
    r: OwnerRoute,
    state: OwnerSessionState,
    since: number,
  ): Promise<void> {
    if (r.route === "copy") {
      const tasks = this.o.tasks;
      const got = tasks
        ? await tasks.ownerCopy(this.taskWake(e, claim, trigger), this.taskIo(e))
        : ({ kind: "not_ready", why: "host" } as const);
      if (got.kind === "background") {
        this.noteOwnerCopy(e, "route", r.line);
        this.runBeside(e, got.done, "the owner's copy crashed");
        return;
      }
      this.log.info("the owner's read-only copy cannot start yet; the message keeps waiting", {
        wake_id: e.wake.id,
        why: got.why,
      });
      const waitBound = this.t.ownerWaitBoundMs ?? 60 * 60_000;
      if (this.now() - since >= waitBound)
        return void (await this.ownerRouteFailed(e, failLine("your AI")));
      return void (await this.ownerWaits(e, { route: "wait", reason: ownerWaitReason(state) }));
    }
    if (r.route === "fail") return void (await this.ownerRouteFailed(e, r.line));
    if (r.route === "wait") return void (await this.ownerWaits(e, r));
  }

  private async ownerAskFirst(e: Entry, claim: BoundClaim, trigger: Message): Promise<boolean> {
    const tasks = this.o.tasks;
    if (!tasks || this.o.ownerAsk === false || e.ownerTurn) return false;
    if (trigger.attachments?.length) {
      if (e.beside) return false;
      const line = this.ownerLines.once(e.wake.id, OWNER_ASK_FILE_LINE);
      if (line) await this.notify(line);
      return false;
    }
    const got = await tasks.ownerCopy(this.taskWake(e, claim, trigger), this.taskIo(e));
    const step = ownerAskStep(got);
    if (step.kind === "started") {
      this.noteOwnerCopy(e, "ask", OWNER_ASK_LINE);
      this.runBeside(e, step.done, "the owner's copy crashed");
      return true;
    }
    if (e.beside) return false;
    if (step.kind === "wait") {
      await this.parkTask(e, { phase: "queued", reason: "own_earlier_message" });
      return true;
    }
    if (step.kind === "fallback") {
      this.log.info("the owner's read-only copy cannot start; the message takes the old path", {
        wake_id: e.wake.id,
        why: got.kind === "not_ready" ? got.why : null,
        hold: got.kind === "not_ready" ? (got.hold ?? null) : null,
        wait: got.kind === "not_ready" ? (got.wait ?? null) : null,
      });
      const line = this.ownerLines.once(e.wake.id, step.line);
      if (line) await this.notify(line);
    }
    return false;
  }

  private noteOwnerCopy(e: Entry, path: "ask" | "route", line: string): void {
    const chat = e.wake.conversation_id;
    const key = `${path}:${line}`;
    if (this.ownerCopyNoted.get(chat) === key) return;
    this.ownerCopyNoted.delete(chat);
    this.ownerCopyNoted.set(chat, key);
    if (this.ownerCopyNoted.size > 500)
      this.ownerCopyNoted.delete(this.ownerCopyNoted.keys().next().value!);
    const text = line.charAt(0).toUpperCase() + line.slice(1);
    this.log.info("session binding notice", { notice: text });
    this.o.notify?.("Baoboo", text);
  }

  private runBeside(e: Entry, done: Promise<void>, crashed: string): void {
    this.runningAsks.add(e);
    e.copyRunning = true;
    void done
      .catch((err: unknown) =>
        this.log.error(crashed, { wake_id: e.wake.id, error: errorMessage(err) }),
      )
      .finally(() => {
        this.runningAsks.delete(e);
        if (!this.parked.has(e) && !this.taskParked.has(e)) this.dropEntry(e);
        for (const q of this.queue) q.besideAfter = undefined;
        this.rerouteParked(true);
      });
  }

  private async ownerWaits(e: Entry, r: OwnerRoute): Promise<void> {
    const line = r.route === "wait" && r.line ? this.ownerLines.once(e.wake.id, r.line) : undefined;
    if (line) await this.notify(line);
    await this.parkTask(e, {
      phase: "queued",
      reason: r.route === "wait" ? OWNER_WAIT_STATUS[r.reason] : "session_busy",
    });
  }

  private async ownerRouteFailed(e: Entry, line: string): Promise<void> {
    await this.notify(line);
    await this.setBindingState("live", "the session stayed busy");
    return void (await this.finish(e, { outcome: "no_reply", delivery: "waiting_owner" }));
  }

  private replyStillDue(row: DeliveryRow): boolean {
    if (this.stopped) return false;
    const en =
      this.entries.get(row.wake_id) ??
      (this.current?.wake.id === row.wake_id ? this.current : undefined);
    if (en && this.aborted(en)) return false;
    const b = this.bs.getBinding();
    const since = b?.boundAt ? Date.parse(b.boundAt) : NaN;
    if (!b?.confirmed || b.stopped || (!Number.isNaN(since) && Date.parse(row.created_at) < since))
      return false;
    return actionAllowed(this.grants, this.o.rt.store, row.wake_id).allowed;
  }

  private async deliverText(
    row: DeliveryRow,
    text: string,
    late: boolean,
  ): Promise<"sent" | "owner_review" | "error" | "suppressed"> {
    if (!this.replyStillDue(row)) {
      this.log.warn("reply not sent: access changed on this computer", { wake_id: row.wake_id });
      return "suppressed";
    }
    const ownerTurn = row.role === "owner_account" || row.role === "owner_instruction";
    let mentions: string[] = [];
    if (
      ownerTurn &&
      text.includes("@") &&
      this.o.rt.store.getConversation(row.conversation_id)?.type === "group"
    ) {
      const r = await relayMentions(
        this.o.rt.api,
        row.conversation_id,
        this.o.rt.actorId,
        this.roster.ownerId(),
        text,
      );
      if (!r.ok)
        this.log.warn(
          "forwarded answer: the member list could not be read; the answer names nobody",
          {
            wake_id: row.wake_id,
          },
        );
      mentions = r.mentions;
    }
    const scan = scanSecrets(text);
    if (scan.hit) {
      const e0 = this.entries.get(row.wake_id);
      if (e0) this.status(e0).set({ phase: "waiting_approval", reason: "reply_review" });
      else
        this.reporters.get(row.wake_id)?.set({ phase: "waiting_approval", reason: "reply_review" });
      this.bs.addHeld({
        id: newId(),
        wake_id: row.wake_id,
        chat_id: row.chat_id,
        conversation_id: row.conversation_id,
        kind: "secret",
        text: fitAnswer(`${LATE_NOTE}\n\n${text}`, LIMITS.content_max_codepoints),
        file_path: null,
        reply_to: null,
        mentions,
        detail: `looks like: ${scan.kinds.join(", ")}`,
        content_sha: heldContentSha(text, null),
      });
      return "owner_review";
    }
    const body = late ? `${LATE_NOTE}\n\n${text}` : text;
    try {
      await postThroughWake(
        (clientMsgId) => {
          if (!this.replyStillDue(row)) throw new ReplyNoLongerDue();
          return this.o.rt.api.request(
            "POST",
            `/v1/conversations/${row.conversation_id}/messages`,
            {
              body: {
                v: 1,
                client_msg_id: clientMsgId,
                type: "text",
                content: fitAnswer(body, LIMITS.content_max_codepoints),
                mentions,
                mention_all: false,
                wake_id: row.wake_id,
              },
            },
          );
        },
        {
          clientMsgId: row.client_msg_id ?? newId(),
          stop: () => !this.replyStillDue(row),
          now: () => this.now(),
          sleep: (ms) => this.sleep(ms),
          ...(this.t.liveReplyAwakeMs !== undefined ? { awakeMs: this.t.liveReplyAwakeMs } : {}),
        },
      );
    } catch (err) {
      if (
        err instanceof ReplyNoLongerDue ||
        (!this.replyStillDue(row) && certainlyNotArrived(err))
      ) {
        this.log.warn(
          "reply not sent: sharing ended or access changed while it was waiting to be sent",
          {
            wake_id: row.wake_id,
          },
        );
        return "suppressed";
      }
      this.log.warn("could not send the forwarded reply", {
        wake_id: row.wake_id,
        error: errorMessage(err),
      });
      return "error";
    }
    return "sent";
  }

  private async deliverCodex(
    e: Entry,
    claim: BoundClaim,
    binding: BindingRecord,
    host: CodexHost,
    caps: ReturnType<SessionHost["capabilities"]>,
    role: EnvelopeRole,
    trigger: Message,
    flags: string[],
  ): Promise<void> {
    const wakeId = e.wake.id;
    const nonce = e.redeliver
      ? crypto.randomBytes(16).toString("hex")
      : (claim.nonce ?? crypto.randomBytes(16).toString("hex"));
    const conv = this.o.rt.store.getConversation(e.wake.conversation_id);
    const memberLinesFor = await this.groupMemberLines(e.wake.conversation_id);
    const text = buildEnvelope({
      ...(memberLinesFor ? { memberLines: memberLinesFor } : {}),
      nonce,
      chatId: e.wake.conversation_id,
      chatName: conv?.name ?? conv?.peer?.display_name ?? "chat",
      fromName: trigger.sender.display_name,
      fromBaobooId: trigger.sender.handle,
      role,
      label: roleLabel(role, claim.policy.sender_relation),
      mode: modeOf(claim, binding, role),
      flagged: claim.flagged === true,
      text: trigger.content ?? "",
      attachments: attachmentLinesFor(trigger.attachments, modeOf(claim, binding, role)),
      context: this.contextWithEdits(
        e,
        trigger,
        claim.context,
        conv?.type,
        claim.context_floor_seq,
      ),
      omittedNonFriend: claim.omitted_non_friend_count,
      historyHidden: claim.history_hidden_before_join === true,
    });
    let dropped = false;
    const driver = host.codriveDelivery(
      this.codexReports(e, {
        handOff: async () => {
          if (this.aborted(e)) return false;
          const admitted = await this.underGrantLock(() =>
            admitUnderLock(this.grants, this.o.rt.store, wakeId, e.gate!, () => {
              if (e.redeliver)
                this.bs.restartDelivery(wakeId, { nonce, offset: host.tailOffset() });
              else
                this.bs.insertDelivery({
                  wake_id: wakeId,
                  conversation_id: e.wake.conversation_id,
                  session_id: binding.nativeSessionId,
                  nonce,
                  state: "injecting",
                  role,
                  chat_id: e.wake.conversation_id,
                  deny_paths: claim.policy.sandbox.deny_paths ?? [],
                  workdir: binding.workdir,
                  offset: host.tailOffset(),
                  client_msg_id: newId(),
                  created_at: new Date(this.now()).toISOString(),
                  message_id: trigger.id,
                  mode: modeOf(claim, binding, role),
                  kind: "live",
                });
            }),
          );
          if (!admitted.allowed) {
            dropped = true;
            this.tellDropped(e, admitted.why);
            return false;
          }
          const h = await reportHandOff(this.o.rt, wakeId, "live", this.log);
          if (!mayHandOff(h)) {
            if (h === "failed") this.bs.forgetDelivery(wakeId);
            else
              this.bs.updateDelivery(wakeId, {
                state: "done",
                delivery: "dropped",
                outcome: "no_reply",
              });
            e.silent = true;
            if (h === "failed") await reportRelease(this.o.rt, wakeId, "report_failed", this.log);
            return false;
          }
          this.handedWakes.add(wakeId);
          capSet(this.handedWakes);
          this.bs.updateDelivery(wakeId, {
            state: "injected",
            injected_at: new Date(this.now()).toISOString(),
          });
          this.noteFriendRun(e, binding, trigger);
          this.status(e).observe({ accepted: true });
          return true;
        },
      }),
      { aborted: () => this.aborted(e), detached: () => this.stopped },
    );
    const r = await driver.deliver({ text, nonce, clientId: wakeId });
    if (r.kind === "detached") return;
    if (r.kind === "use_resume") {
      this.status(e).set({ phase: "working" });
      return void (await this.deliverResume(e, claim, binding, host, caps, role));
    }
    if (this.aborted(e))
      return void (await this.finishDisconnected(e, host, this.bs.getDelivery(wakeId)));
    if (r.kind === "not_handed")
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    if (dropped) return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    await this.finishCodex(e, host, r, flags);
  }

  private codexReports(e: Entry, extra: Partial<CodexReports> = {}): CodexReports {
    return {
      subReason: () => this.status(e).set({ phase: "queued", reason: "session_busy" }),
      phase: (p, reason) => this.status(e).set({ phase: p, ...(reason ? { reason } : {}) }),
      tellOwner: (t) => void this.notify(t),
      handOff: async () => false,
      ...extra,
    };
  }

  private async recoverCodex(e: Entry, host: CodexHost, prior: DeliveryRow): Promise<void> {
    const handedAt = prior.injected_at ? Date.parse(prior.injected_at) : this.now();
    const driver = host.codriveDelivery(this.codexReports(e), {
      aborted: () => this.aborted(e),
      detached: () => this.stopped,
    });
    const r = prior.nonce
      ? await driver.recover({ text: "", nonce: prior.nonce, clientId: e.wake.id }, handedAt)
      : ({
          kind: "done",
          lane: "hold",
          state: "outcome_unknown",
          reason: null,
          handed: true,
        } as const);
    if (r.kind === "detached") return;
    if (this.aborted(e))
      return void (await this.finishDisconnected(e, host, this.bs.getDelivery(e.wake.id)));
    await this.finishCodex(e, host, r, []);
  }

  private async finishCodex(
    e: Entry,
    host: CodexHost,
    r: CodexDeliveryResult,
    flags: string[],
  ): Promise<void> {
    const wakeId = e.wake.id;
    if (r.kind !== "done")
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    if (r.stopped)
      return void (await this.finishDisconnected(e, host, this.bs.getDelivery(wakeId)));
    const row = this.bs.getDelivery(wakeId);
    switch (r.state) {
      case "replied":
        if (r.answer !== undefined && row)
          return void (await this.forward(e, row, r.answer, false, flags));
        return void (await this.finish(e, { outcome: "replied", delivery: "live", flags }));
      case "finished_no_reply":
        if (r.withheld && row)
          return void (await this.forward(e, row, r.withheld.text, false, flags));
        return void (await this.finish(e, {
          outcome: "no_reply",
          delivery: "live",
          flags,
          ...(r.reason === "shared_turn" ? { deliveryReason: "shared_turn" as const } : {}),
        }));
      case "failed":
        if (r.reason) this.status(e).set({ phase: "error", reason: r.reason });
        return void (await this.finish(e, {
          outcome: "error",
          delivery: "live",
          flags,
          error: r.reason ?? "the Codex turn failed",
        }));
      case "canceled":
        this.status(e).set({ phase: "error", reason: r.reason ?? "codrive_off" });
        return void (await this.finish(e, {
          outcome: "no_reply",
          delivery: "dropped",
          flags,
          deliveryReason: "codrive_off",
        }));
      case "not_delivered":
        if (r.handed) {
          await reportRelease(this.o.rt, wakeId, r.reason ?? "session_did_not_take_it", this.log);
          e.silent = true;
          return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
        }
        this.status(e).set({ phase: "unreachable", reason: r.reason ?? "session_state_unknown" });
        if (r.reason === "host_version_unverified")
          await this.notify(
            CODEX_ASK_FOR_FRIENDS
              ? "A friend's message wasn't passed in: Co-drive doesn't work with this version of Codex yet. To see who has Co-drive, run:\n  baoboo access\nTo let them ask instead, run:\n  baoboo access lower <their Baoboo ID> --level ask"
              :
                "The message didn't reach Codex. Close the shared conversation in Codex, then send a new message.",
          );
        return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
      case "outcome_unknown":
        if (!this.doneReasons("outcome_unknown")) e.silent = true;
        return void (await this.finish(e, {
          outcome: "no_reply",
          delivery: "live",
          flags,
          deliveryReason: "outcome_unknown",
        }));
    }
  }

  private async deliverResume(
    e: Entry,
    claim: BoundClaim,
    binding: BindingRecord,
    host: SessionHost,
    caps: ReturnType<SessionHost["capabilities"]>,
    role: EnvelopeRole,
  ): Promise<void> {
    if (
      !caps.resume ||
      !this.o.resume ||
      (this.o.resumeCli && this.o.resumeCli !== (binding.host === "codex" ? "codex" : "claude"))
    ) {
      await this.notify(
        caps.reasons.resume ??
          "A friend's message couldn't reach your shared conversation because it is closed, and Baoboo can't answer for it on this computer while it is closed. Keep the conversation open so friends' messages get through.",
      );
      return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
    }
    if (binding.host !== "codex" && !binding.hostDir) {
      this.log.warn("not resumed: the share does not record its Claude Code settings folder", {
        wake_id: e.wake.id,
      });
      await this.notify(SHARE_AGAIN_NOTICE);
      return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
    }
    const nonce = claim.nonce ?? crypto.randomBytes(16).toString("hex");
    const ownerTurn = role === "owner_instruction" && !!e.ownerTurn;
    const admitted = await this.underGrantLock(() =>
      ownerTurn
        ? this.admitOwnerTurn(e, () => undefined)
        : admitUnderLock(this.grants, this.o.rt.store, e.wake.id, e.gate!),
    );
    if (!admitted.allowed) {
      this.log.warn("bound delivery dropped: access changed on this computer while it waited", {
        wake_id: e.wake.id,
        why: admitted.why,
      });
      this.tellDropped(e, admitted.why);
      return void (await this.finish(e, { outcome: "no_reply", delivery: "dropped" }));
    }
    this.bs.insertDelivery({
      wake_id: e.wake.id,
      conversation_id: e.wake.conversation_id,
      session_id: binding.nativeSessionId,
      nonce,
      state: "active",
      role,
      chat_id: e.wake.conversation_id,
      deny_paths: claim.policy.sandbox.deny_paths ?? [],
      workdir: binding.workdir,
      offset: host.tailOffset(),
      client_msg_id: newId(),
      created_at: new Date(this.now()).toISOString(),
      message_id: e.wake.message_id ?? null,
      mode: deliveryMode(claim, binding, role),
      kind: "resume",
    });
    const preamble = resumePreamble({
      nonce,
      mode: deliveryMode(claim, binding, role),
      flagged: claim.flagged === true,
      ...(ownerTurn
        ? {
            ownerInstruction: true,
            ownerName: e.senderName ?? "your owner",
            ...(e.senderHandle ? { ownerBaobooId: e.senderHandle } : {}),
          }
        : {}),
    });
    this.dropEntry(e);
    this.resumeCtx.set(e.wake.id, {
      wake: e.wake,
      claim,
      binding,
      host,
      readOnly: deliveryReadOnly(claim, binding, role),
      ...(ownerTurn
        ? {
            ownerTurn: {
              permissionMode: ownerTurnResumeMode(binding.permissionSnapshot),
              tag: nonce,
              unmarkedPreamble: resumePreamble({
                nonce,
                mode: deliveryMode(claim, binding, "owner_account"),
                flagged: claim.flagged === true,
              }),
              files: e.ownerTurn!.files,
              allowsAnswer: (a: {
                requestId: string;
                decision: string;
                signature: unknown;
                askedAt: number;
                action: { toolName: string; inputJson: string; cwd: string | null };
              }) => {
                const st = this.ownerTurnState();
                return (
                  st.grants.state === "ok" &&
                  !st.killed &&
                  signedPermissionAllows({
                    pinnedOwnerId: this.roster.ownerId() ?? null,
                    aiId: this.o.rt.actorId,
                    conversationId: e.wake.conversation_id,
                    requestId: a.requestId,
                    decision: a.decision,
                    signature: a.signature,
                    action: a.action,
                    owner_rows: st.grants.owner_rows,
                    owner_devices_off: st.grants.owner_devices_off,
                    askedAt: a.askedAt,
                    now: this.now(),
                  }) &&
                  new OwnerPermissionOnce(this.o.rt.store).take(a.requestId)
                );
              },
            },
          }
        : {}),
    });
    let res: ResumeResult;
    let overlap = false;
    const look = async (): Promise<void> => {
      if (overlap) return;
      try {
        if (!sessionTakenByOther(await host.probe({ reading: true }))) return;
      } catch {
        return;
      }
      overlap = true;
      this.log.warn("the session was opened while a background answer ran in it", {
        wake_id: e.wake.id,
        reason: "resume_overlap",
      });
      await this.notify(RESUME_OVERLAP_NOTICE);
    };
    const watch =
      binding.host === "codex"
        ? undefined
        : setInterval(() => void look(), Math.max(this.t.pollMs, 10));
    try {
      res = await host.resumeClosed({ wakeId: e.wake.id, preamble });
    } finally {
      if (watch) clearInterval(watch);
      await look();
      this.reporters.get(e.wake.id)?.end();
      this.reporters.delete(e.wake.id);
      this.resumeCtx.delete(e.wake.id);
      this.resumeEnd.delete(e.wake.id);
      this.bs.closeFence(e.wake.id);
    }
    if (res.formatHold) {
      return void (await this.finishFormatHeld(e, res.formatHold));
    }
    if (res.handOffRefused) {
      const h = res.handOffRefused;
      if (h === "failed") this.bs.forgetDelivery(e.wake.id);
      else
        this.bs.updateDelivery(e.wake.id, {
          state: "done",
          delivery: "dropped",
          outcome: "no_reply",
        });
      e.silent = true;
      e.finished = true;
      if (h === "failed") await reportRelease(this.o.rt, e.wake.id, "report_failed", this.log);
      return;
    }
    e.finished = true;
    this.bs.updateDelivery(e.wake.id, {
      state: "done",
      delivery: res.outcome === "error" ? "stale" : "resume",
      outcome: res.outcome,
    });
    if (overlap) return;
    await this.setBindingState("closed");
  }

  private readonly resumeCtx = new Map<
    string,
    {
      wake: Wake;
      claim: BoundClaim;
      binding: BindingRecord;
      host: SessionHost;
      readOnly: boolean;
      ownerTurn?: NonNullable<BoundRunExt["resume"]["ownerTurn"]>;
    }
  >();

  private hostFor(b: BindingRecord, o?: { owner?: boolean }): SessionHost {
    return this.o.makeHost(b, (req) => this.runResume(req), o);
  }

  private readonly localGroupWakes = new Set<string>();

  private markLocalVersion(e: Entry, ownerPath: boolean, version: string | undefined): void {
    if (!ownerPath || this.o.locallyAdmitted?.(version) !== true) return;
    const dm = this.o.rt.store.getConversation(e.wake.conversation_id)?.type === "dm";
    e.localVersion = dm ? "dm" : "group";
    if (!dm) {
      this.localGroupWakes.add(e.wake.id);
      capSet(this.localGroupWakes);
    }
  }

  private async heldStillDue(e: Entry, trigger: Message, live: boolean): Promise<boolean> {
    if (this.stopped) return false;
    if (this.aborted(e)) return (void (await this.finishDisconnected(e)), false);
    const b = this.bs.getBinding();
    const pinned = this.roster.ownerId();
    const why =
      !b?.confirmed || b.stopped
        ? "share_ended"
        : (live && b.paused) || this.o.sourcePaused?.()
          ? "paused"
          : !pinned || trigger.sender.id.toLowerCase() !== pinned
            ? "not_owner"
            : heldMessageChanged(this.o.rt.store, trigger);
    if (!why) return true;
    this.log.info("a held message was not written", { wake_id: e.wake.id, why });
    await this.finish(e, {
      outcome: "no_reply",
      delivery: why === "share_ended" ? "disconnected" : why === "paused" ? "paused" : "dropped",
    });
    return false;
  }

  private readonly unaddressedWakes = new Set<string>();

  private readonly resumeEnd = new Map<string, "owner_review" | "error" | "suppressed">();

  private async finalizeResume(wakeId: string, host: SessionHost): Promise<boolean> {
    const row = this.bs.getDelivery(wakeId);
    if (!row) return false;
    if (this.bs.getDelivery(wakeId)?.tool_replied) return true;
    const snap = scopedPeek(this.bs, host, row);
    if (!snap.seen || !snap.complete || !snap.text) return false;
    if ((snap.tools ?? []).some((n) => BAOBOO_REPLY_TOOL.test(n))) return false;
    if (this.unaddressedWakes.has(wakeId)) return false;
    if (this.localGroupWakes.has(wakeId)) return false;
    const r = await this.deliverText(row, snap.text, false);
    if (r !== "sent") this.resumeEnd.set(wakeId, r);
    return r === "sent";
  }

  private async runResume(req: ResumeRequest): Promise<ResumeResult> {
    const c = this.resumeCtx.get(req.wakeId);
    if (!c || !this.o.resume) return { outcome: "unsupported", error: "no resume runner" };
    const prompt = this.codexPromptBound(c);
    const res = await this.o
      .resume(c.wake, {
        claimed: c.claim as unknown as ClaimP1,
        resume: {
          sessionId: c.binding.nativeSessionId,
          workdir: c.binding.workdir,
          ...pinOf(this.bs, req.wakeId),
          preamble: req.preamble,
          readOnly: !c.ownerTurn && c.readOnly,
          ...(c.ownerTurn ? { ownerTurn: c.ownerTurn } : {}),
          finalize: () => this.finalizeResume(c.wake.id, c.host),
          finalEnd: () => this.resumeEnd.get(c.wake.id),
          ...(c.binding.hostDir ? { hostDir: c.binding.hostDir } : {}),
          report: (r) => this.reporters.get(c.wake.id)?.set(prompt?.watch(r) ?? r),
        },
      })
      .finally(() => prompt?.stop());
    if (!res) return { outcome: "error", error: "the headless run did not start" };
    return {
      outcome: res.outcome === "replied" || res.outcome === "no_reply" ? res.outcome : "error",
      error: res.error,
      ...(res.handOffRefused ? { handOffRefused: res.handOffRefused } : {}),
    };
  }

  private codexPromptBound(c: {
    wake: Wake;
    host: SessionHost;
  }): { watch(r: StatusReport): StatusReport; stop(): void } | undefined {
    if (!(c.host instanceof CodexHost) || !c.host.codriveWired) return undefined;
    if (this.bs.getDelivery(c.wake.id)?.role === "owner") return undefined;
    const ms = c.host.promptMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    return {
      stop,
      watch: (r) => {
        if (expired) return { phase: "error", reason: "owner_did_not_answer" };
        if (r.phase !== "waiting_approval") {
          stop();
          return r;
        }
        timer ??= setTimeout(() => {
          expired = true;
          this.log.warn("a friend's Codex turn waited on a prompt too long: stopped", {
            wake_id: c.wake.id,
          });
          this.reporters.get(c.wake.id)?.set({ phase: "error", reason: "owner_did_not_answer" });
          this.o.cancelResume?.(c.wake.id);
        }, ms);
        timer.unref?.();
        return { phase: "waiting_approval", reason: "waiting_for_owner_allow" };
      },
    };
  }

  private async finishFormatHeld(e: Entry, hold: FormatHold, flags?: string[]): Promise<void> {
    this.log.warn("held: the session is not in a measured format", {
      wake_id: e.wake.id,
      why: hold.why,
      detail: hold.detail,
      ...(hold.version ? { version: hold.version } : {}),
    });
    this.status(e).set({ phase: "error", reason: formatReason(hold) });
    await this.finish(e, { outcome: "no_reply", delivery: "held", ...(flags ? { flags } : {}) });
  }

  private async finish(e: Entry, f: Finish): Promise<void> {
    if (e.finished) return;
    e.finished = true;
    e.ended = f;
    this.ownerLines.forget(e.wake.id);
    this.modeUnreadDone(e.wake.id);
    if (e.grantWait) {
      e.grantWait = false;
      await this.grantWaitChanged();
    }
    const rep = this.reporters.get(e.wake.id);
    const drained = rep?.drain();
    rep?.end();
    this.reporters.delete(e.wake.id);
    if (f.outcome === "replied") {
      this.noticed.clear();
      this.noticedBy.clear();
    }
    const row = this.bs.getDelivery(e.wake.id);
    if (row)
      this.bs.updateDelivery(e.wake.id, {
        state: "done",
        delivery: f.delivery,
        outcome: f.outcome,
      });
    if (!row && f.delivery !== "disconnected") {
      this.bs.insertDelivery({
        wake_id: e.wake.id,
        conversation_id: e.wake.conversation_id,
        session_id: this.bs.getBinding()?.nativeSessionId ?? "",
        nonce: "",
        state: "done",
        role: "friend",
        chat_id: e.wake.conversation_id,
        deny_paths: [],
        workdir: "",
        offset: 0,
        created_at: new Date(this.now()).toISOString(),
      });
      this.bs.updateDelivery(e.wake.id, { delivery: f.delivery, outcome: f.outcome });
    }
    this.o.tasks?.deliveryClosed(e.wake.id);
    if (e.silent) return;
    await drained;
    await this.report(e.wake.id, f);
  }

  private async report(wakeId: string, f: Finish): Promise<void> {
    try {
      await this.postDone(wakeId, f);
    } catch (err) {
      this.log.warn("wake done failed", { wake_id: wakeId, error: errorMessage(err) });
      if (this.retryable(err)) {
        this.keepDone(wakeId, f);
        void this.retryReport(wakeId, f);
      }
    }
  }

  private readonly retrying = new Map<string, number>();
  isRunning(wakeId: string): boolean {
    if (this.stopped) return false;
    const d = this.bs.getDelivery(wakeId);
    return !!d && (d.state === "active" || d.state === "injecting" || d.state === "injected");
  }
  private lastKeptFlush = 0;
  private keepDone(wakeId: string, f: Finish): void {
    keepPending(
      this.o.rt.store,
      {
        wake_id: wakeId,
        path: "done",
        body: {
          v: 1,
          outcome: f.outcome,
          delivery: toWireDelivery(f.delivery),
          ...(f.error ? { error: f.error } : {}),
          ...(f.deliveryReason && this.doneReasons(f.deliveryReason)
            ? { delivery_reason: f.deliveryReason }
            : {}),
        },
      },
      this.now(),
    );
  }
  private async flushKept(): Promise<void> {
    if (this.stopped || this.flushingKept) return;
    const store = this.o.rt.store;
    if (readPending(store).length === 0) return;
    this.flushingKept = true;
    this.lastKeptFlush = this.now();
    try {
      await flushPending(
        store,
        (p) =>
          p.path === "done"
            ? this.o.rt.api.request("POST", `/v1/wakes/${p.wake_id}/done`, {
                body: p.body,
                maxRetries: 0,
              })
            : this.o.rt.api.request("POST", `/v1/wakes/${p.wake_id}/release`, {
                body: p.body,
                maxRetries: 0,
              }),
        this.now(),
        (p) => p.path === "done" && (this.retrying.get(p.wake_id) ?? 0) > this.now(),
      );
    } catch (err) {
      this.log.warn("kept posts could not be sent", { error: errorMessage(err) });
    } finally {
      this.flushingKept = false;
    }
  }
  private flushingKept = false;

  private postDone(wakeId: string, f: Finish): Promise<unknown> {
    return this.o.rt.api.request("POST", `/v1/wakes/${wakeId}/done`, {
      body: {
        v: 1,
        outcome: f.outcome,
        delivery: toWireDelivery(f.delivery),
        ...(f.error ? { error: f.error } : {}),
        ...(f.deliveryReason && this.doneReasons(f.deliveryReason)
          ? { delivery_reason: f.deliveryReason }
          : {}),
      },
    });
  }

  private doneReasons(r: DoneDeliveryReason): boolean {
    if (DONE_DELIVERY_REASONS_V2.includes(r))
      return this.o.rt.serverHas?.(DELIVERY_DONE_REASON_V2_CAPABILITY) === true;
    return this.o.rt.serverHas?.(DELIVERY_DONE_REASON_CAPABILITY) === true;
  }

  private retryable(err: unknown): boolean {
    return !(err instanceof ApiError) || err.retryable || err.status >= 500;
  }

  private async retryReport(wakeId: string, f: Finish): Promise<void> {
    const notSent = (why: string): void =>
      this.log.warn(`a wake's done report was not sent: ${why}`, {
        wake_id: wakeId,
        outcome: f.outcome,
      });
    for (const [k, until] of this.retrying) if (until <= this.now()) this.retrying.delete(k);
    this.retrying.set(wakeId, Number.POSITIVE_INFINITY);
    try {
      return await this.retryReportLoop(wakeId, f, notSent);
    } finally {
      this.retrying.set(wakeId, this.now() + (this.t.pollMs < 100 ? 1500 : 60_000));
    }
  }

  private async retryReportLoop(
    wakeId: string,
    f: Finish,
    notSent: (why: string) => void,
  ): Promise<void> {
    for (let attempt = 0; attempt < 15; attempt++) {
      if (this.stopped) return notSent("the program stopped");
      const ms = Math.min(2000 * 2 ** attempt, 60_000) * (this.t.pollMs < 100 ? 0.001 : 1);
      await (this.o.sleep ? this.sleep(ms) : sleepUnless(ms, this.stopping.signal));
      if (this.stopped) return notSent("the program stopped");
      try {
        await this.postDone(wakeId, f);
        dropPending(this.o.rt.store, wakeId, "done");
        this.log.info("wake done delivered after a retry", {
          wake_id: wakeId,
          attempt: attempt + 1,
        });
        return;
      } catch (err) {
        if (!this.retryable(err)) {
          dropPending(this.o.rt.store, wakeId, "done");
          return notSent(`the server refused it (${errorMessage(err)})`);
        }
      }
    }
    notSent("the server could not be reached in 15 tries");
  }

  private async finishDisconnected(
    e: Entry,
    _host?: SessionHost,
    row?: DeliveryRow,
  ): Promise<void> {
    this.o.cancelResume?.(e.wake.id);
    this.modeUnreadDone(e.wake.id);
    const wakeId = e.wake.id;
    const cur = row ? this.bs.getDelivery(wakeId) : undefined;
    this.bs.dropHeldForWake(wakeId);
    if (cur && (cur.state === "injected" || cur.state === "injecting")) {
      this.bs.updateDelivery(wakeId, {
        outcome: "disconnected",
        delivery: "disconnected",
        state: "done",
      });
      e.finished = true;
      if (!e.silent)
        await this.report(wakeId, {
          outcome: "no_reply",
          delivery: "disconnected",
          deliveryReason: "share_stopped",
        });
      return;
    }
    await this.finish(e, {
      outcome: "no_reply",
      delivery: "disconnected",
      deliveryReason: "share_stopped",
    });
  }

  private async flagDeferred(
    row: DeliveryRow,
    calls: Array<{ id: string; name: string }>,
  ): Promise<void> {
    const names = [...new Set(calls.map((c) => c.name))].slice(0, 8).join(", ");
    this.log.warn("friend's turn started background or scheduled work", {
      wake_id: row.wake_id,
      tools: names,
    });
    this.bs.addHeld({
      id: newId(),
      wake_id: row.wake_id,
      chat_id: row.chat_id,
      conversation_id: row.conversation_id,
      kind: "notice",
      text: null,
      file_path: null,
      reply_to: null,
      detail: `While answering a friend, your AI set itself a reminder or a background job (${names}). It may speak up again later on its own, but Baoboo's file and secret rules still apply. To stop it, just type in your AI's own window.`,
    });
  }

  private async flagToolUse(row: DeliveryRow, tools: string[]): Promise<void> {
    const names = [...new Set(tools)].slice(0, 8).join(", ");
    this.log.warn("discuss-only turn used tools", { wake_id: row.wake_id, tools: names });
    this.bs.addHeld({
      id: newId(),
      wake_id: row.wake_id,
      chat_id: row.chat_id,
      conversation_id: row.conversation_id,
      kind: "notice",
      text: null,
      file_path: null,
      reply_to: null,
      detail: `a discuss-only friend's answer called: ${names}`,
    });
    await this.setBindingState("held", "a discuss-only turn used tools");
  }

  private async setBindingState(state: BindingState, why?: string): Promise<void> {
    if (why) this.log.info("binding state", { state, why });
    if (this.lastState === state) return;
    const b = this.bs.getBinding();
    if (!b?.confirmed) return;
    if (b.stopped && state !== "stale" && this.lastState === "stale") return;
    this.lastState = state;
    await this.putBinding({ v: 1, host: b.host, state });
  }

  private async putBinding(body: PutBindingRequest): Promise<void> {
    try {
      await this.o.rt.api.request("PUT", `/v1/agents/${this.o.rt.actorId}/binding`, {
        body,
        maxRetries: 1,
      });
    } catch (err) {
      this.log.warn("could not report the binding state", { error: errorMessage(err) });
    }
  }

  private readonly noticed = new Set<string>();
  private readonly reporters = new Map<string, StatusReporter>();
  private ownerMessage(claim: BoundClaim, trigger: Message): boolean {
    void claim;
    const pinned = this.roster.ownerId();
    return (
      !!pinned &&
      trigger.sender.type === "human" &&
      trigger.sender.id.toLowerCase() === pinned
    );
  }

  private askInsteadWorks(): boolean {
    return this.bs.getBinding()?.host !== "codex" || CODEX_ASK_FOR_FRIENDS;
  }

  private async refuseNotOwner(e: Entry, trigger: Message, admitted: boolean): Promise<void> {
    this.log.warn(
      "bound delivery refused: only the owner's own messages go into the shared session",
      {
        wake_id: e.wake.id,
      },
    );
    const noOwner = ownerStateNotice(this.o.rt.store);
    if (noOwner) {
      this.status(e).set({ phase: "error", reason: "owner_unknown", detail: NO_OWNER_DETAIL });
      await this.notify(noOwner);
      return void (await this.finish(e, { outcome: "no_reply", delivery: "unsupported" }));
    }
    this.status(e).set({ phase: "error", reason: "grant_needed", detail: NOT_OWNER_DETAIL });
    const who = `${trigger.sender.display_name ? quoteName(trigger.sender.display_name) : "Someone"} (Baoboo ID ${formatBaobooId(trigger.sender.handle)})`;
    await this.notify(
      admitted
        ? this.askInsteadWorks()
          ? `${who} has Co-drive for this AI, but Co-drive doesn't work with this app version on this computer yet, so their message wasn't passed in. To let them ask instead, run:\n  baoboo access lower ${trigger.sender.handle} --level ask`
          : `${who} has Co-drive for this AI, but Co-drive doesn't work with this app version on this computer yet, so their message wasn't passed in. Friends can't ask through Codex in this version either.`
        : ownUseText(
            `${who} sent a message to this AI, but has no sharing level on this computer, so it was not delivered. To let them in, run this on this computer:\n  baoboo allow ${trigger.sender.handle} --level ask`,
          ),
    );
    await this.finish(e, { outcome: "no_reply", delivery: "unsupported" });
  }

  private tellPinsUnreadable(): void {
    const pins = this.grants ? new IdPins(this.grants.idPinsDir()) : undefined;
    if (pins?.unreadable()) void this.notify(pinsUnreadableNotice(pins.path));
  }

  private tellDropped(e: Entry, why?: string): void {
    const pinned = this.roster.ownerId()?.toLowerCase();
    if (pinned && e.senderId?.toLowerCase() === pinned) {
      this.status(e).set({
        phase: "unreachable",
        reason: ownDropReason(why),
      });
      return;
    }
    this.status(e).set({
      phase: "waiting_roster",
      reason: "friend_not_allowed",
    });
  }

  private showWait(w: Entry, reason: string): void {
    if (w.waitShown || w.cancelled || w.finished) return;
    w.waitShown = true;
    this.status(w).set({ phase: "queued", reason });
  }

  private async sweepWaiting(
    boundMs: number,
    reason: string,
    end: (w: Entry) => Promise<void>,
  ): Promise<void> {
    for (const w of [...this.queue]) {
      if (!this.queue.includes(w)) continue;
      if (w.arrivedAt !== undefined && this.now() - this.waitedFrom(w) > boundMs) {
        this.removeFromQueue(w);
        this.dropEntry(w);
        await end(w);
        continue;
      }
      if (reason === "earlier_message") this.tellPlace(w);
      else this.showWait(w, reason);
    }
  }

  private async endSharingWait(w: Entry, claim: BoundClaim | undefined): Promise<void> {
    if (w.finished) return;
    this.status(w).set({ phase: "unreachable", reason: "cannot_check_sharing" });
    await this.notify(
      "A friend's message was not delivered: Baoboo could not read which of your AIs holds the shared conversation for 10 minutes. To check, run this in a terminal:\n  baoboo status",
    );
    if (claim || w.recovered)
      await this.finish(w, { outcome: "no_reply", delivery: "unsupported" });
    else {
      this.reporters.get(w.wake.id)?.end();
      this.reporters.delete(w.wake.id);
    }
  }

  private status(e: Entry): StatusReporter {
    let r = this.reporters.get(e.wake.id);
    if (!r) {
      r = new StatusReporter({
        wakeId: e.wake.id,
        conversationId: e.wake.conversation_id,
        sink: this.o.statusSink ?? apiStatusSink(this.o.rt),
        heartbeatMs: this.o.statusHeartbeatMs,
        minIntervalMs: this.o.statusMinIntervalMs,
        remember: rememberLiveStatus(
          this.o.rt.store,
          (id) => this.entries.get(id)?.heldForVersion === true,
        ),
      });
      this.reporters.set(e.wake.id, r);
      this.handOffSubReasons(e.wake.id, r);
    }
    return r;
  }

  private readonly handedWakes = new Set<string>();
  private handOffSubReasons(wakeId: string, r: StatusReporter): void {
    let last: string | undefined;
    const set = r.set.bind(r);
    r.set = (x: Parameters<StatusReporter["set"]>[0]) => {
      const m = deliveryStateFromLegacy({
        type: "status",
        phase: x.phase,
        reason: x.reason ?? null,
        started: false,
      });
      const handed = this.handedWakes.has(wakeId);
      if (
        m.state === "on_computer" &&
        m.reason &&
        m.reason !== last &&
        (!handed || m.reason === "held_for_owner")
      ) {
        last = m.reason;
        void reportSubReason(this.o.rt, wakeId, m.reason as OnComputerReason, this.log);
      }
      return set(x);
    };
  }

  async liveReceivers(): Promise<number | undefined> {
    const b = this.bs.getBinding();
    if (!b?.confirmed || b.stopped || b.paused) return 0;
    const facts = this.o.tasks?.facts;
    if (!facts) return undefined;
    try {
      const p = await facts.presence(b.nativeSessionId, b.workdir);
      if (p.state === "open") {
        if (p.activity === "starting") return undefined;
        if (p.activity === "headless_run") return 0;
        return 1;
      }
      if (p.state === "closed") return 0;
      return undefined;
    } catch {
      return undefined;
    }
  }

  private async notify(msg: string, who?: string): Promise<void> {
    if (who) {
      const key = `${who.toLowerCase()}|${msg}`;
      const last = this.noticedBy.get(key);
      if (last !== undefined && this.now() - last < NOTICE_REPEAT_MS) return;
      this.noticedBy.set(key, this.now());
      if (this.noticedBy.size > 200) {
        for (const [k, t] of this.noticedBy)
          if (this.now() - t >= NOTICE_REPEAT_MS) this.noticedBy.delete(k);
      }
    } else {
      if (this.noticed.has(msg)) return;
      this.noticed.add(msg);
    }
    this.log.warn("session binding notice", { notice: msg });
    this.o.notify?.("Baoboo", msg);
  }
  private readonly noticedBy = new Map<string, number>();

  private readonly modeUnreadWaiting = new Set<string>();
  private async modeUnreadWait(wakeId: string): Promise<void> {
    if (this.modeUnreadWaiting.has(wakeId)) return;
    const starts = this.modeUnreadWaiting.size === 0;
    this.modeUnreadWaiting.add(wakeId);
    if (!starts) return;
    this.log.warn("session binding notice", { notice: MODE_UNREAD_WAITING });
    this.o.notify?.("Baoboo", MODE_UNREAD_WAITING);
  }
  private modeUnreadDone(wakeId: string): void {
    this.modeUnreadWaiting.delete(wakeId);
  }

  private async pause(b: BindingRecord, reason: string, who?: string): Promise<void> {
    this.bs.setBinding({ ...b, paused: { reason, at: new Date(this.now()).toISOString() } });
    await this.setBindingState("held", `paused: ${reason}`);
    await this.notify(`Friends' messages to your shared conversation are paused: ${reason}.`, who);
  }

  onBindingEvent(raw: unknown): void {
    const p = AgentBindingUpdatedPayloadSchema.safeParse(raw);
    if (!p.success || p.data.actor_id !== this.o.rt.actorId) return;
    void this.applyBinding(p.data.binding);
  }

  async reconcile(): Promise<void> {
    void this.o.approvals?.reportIndex();
    try {
      const res = await this.o.rt.api.request("GET", `/v1/agents/${this.o.rt.actorId}/binding`);
      const parsed = BindingResponseSchema.safeParse(res.data);
      if (parsed.success) await this.applyBinding(parsed.data.binding);
    } catch (err) {
      this.log.info("could not read the binding", { error: errorMessage(err) });
    }
  }

  applyBinding(binding: Binding): Promise<void> {
    const word = ++this.bindingWords;
    const run = this.bindingQueue.then(() => this.applyBindingNow(binding, word));
    this.bindingQueue = run.catch(() => undefined);
    return run;
  }
  private bindingQueue: Promise<void> = Promise.resolve();
  private claimReleases: Promise<void> = Promise.resolve();
  private releaseClaim(b: BindingRecord): Promise<void> {
    const c = this.o.sessionClaims;
    if (!c) return this.claimReleases;
    this.claimReleases = this.claimReleases
      .then(() => c.release(b))
      .catch((e) => this.log.warn("session claim not released", { error: errorMessage(e) }));
    return this.claimReleases;
  }
  private bindingWords = 0;

  private async applyBindingNow(binding: Binding, word: number): Promise<void> {
    const pending = this.bs.getPending();
    const active = this.bs.getBinding();
    if (!binding.bound) {
      if (binding.pending || binding.state === "pending_confirm") {
        if (active) {
          this.unbindLocal("unbind");
          if (pending) this.bs.setPending(pending);
        }
        return;
      }
      if (active) this.unbindLocal("unbind");
      else if (pending) {
        this.bs.clearPending();
        await this.releaseClaim(pending);
      }
      return;
    }
    if (binding.pending) return;
    const boundAt = binding.bound_at ? Date.parse(binding.bound_at) : NaN;
    const requestedAt = pending?.requestedAt ? Date.parse(pending.requestedAt) : NaN;
    const byTime =
      !!pending &&
      (Number.isNaN(requestedAt) || (Number.isFinite(boundAt) && boundAt >= requestedAt));
    const sameThread =
      !pending ||
      ((!binding.host || binding.host === pending.host) &&
        (typeof binding.session_label !== "string" ||
          normLabel(binding.session_label) === normLabel(pending.label)) &&
        !(
          pending.expiresAt &&
          Number.isFinite(boundAt) &&
          Number.isFinite(Date.parse(pending.expiresAt)) &&
          boundAt > Date.parse(pending.expiresAt)
        ));
    if (byTime && !sameThread)
      this.log.warn("a binding that is not this request's was not taken as its confirmation", {});
    const confirmed = byTime && sameThread;
    if (pending && confirmed) {
      if (isUnsafeWorkdir(pending.workdir)) {
        this.log.error("binding not applied: its working directory is too broad", {
          workdir: pending.workdir,
        });
        this.bs.clearPending();
        return;
      }
      await this.claimReleases;
      const gate = await this.o.sessionClaims?.confirm(pending);
      if (word !== this.bindingWords) {
        if (gate && gate.ok === true) await this.releaseClaim(pending);
        return;
      }
      if (gate && gate.ok === "unavailable") {
        this.log.warn("binding not applied yet: the session claims cannot be read right now", {});
        void this.notify(gate.message);
        this.confirmRetries = (this.confirmRetries ?? 0) + 1;
        if (this.confirmRetries > 12) {
          this.confirmRetries = 0;
          void this.notify(
            "Your confirmation of a shared conversation could not be applied: Baoboo could not read which AI holds which conversation on this computer. Run this in a terminal, then confirm the share again in the Baoboo app:\n  baoboo status",
          );
          return;
        }
        const t = setTimeout(() => {
          if (!this.stopped) void this.reconcile();
        }, 5_000);
        t.unref?.();
        return;
      }
      this.confirmRetries = 0;
      if (gate && !gate.ok) {
        this.log.error("binding not applied: another AI on this computer holds the session", {});
        this.bs.clearPending();
        if (active) this.unbindLocal("unbind");
        void this.putBinding({ v: 1, host: pending.host, state: "idle", unbind_requested: true });
        void this.notify(gate.message);
        return;
      }
      const continues =
        !!active &&
        !active.stopped &&
        active.host === pending.host &&
        active.nativeSessionId === pending.nativeSessionId &&
        active.workdir === pending.workdir;
      if (!continues) {
        if (!this.endShareInGrants("new_share")) {
          this.log.warn("share not applied yet: the end of the earlier share is not recorded", {});
          this.stopRetries = (this.stopRetries ?? 0) + 1;
          if (this.stopRetries > 12) void this.notify(SHARE_WAITS_FOR_STOP);
          if (!this.stopRetryTimer) {
            const every = this.o.stopRetryMs ?? 5_000;
            this.stopRetryTimer = setTimeout(
              () => {
                this.stopRetryTimer = undefined;
                if (!this.stopped) void this.reconcile();
              },
              this.stopRetries > 12 ? every * 12 : every,
            );
            this.stopRetryTimer.unref?.();
          }
          return;
        }
        this.sweepCopiesNow();
      }
      this.stopRetries = 0;
      if (active) {
        this.disconnectAll("unbind");
        this.teardown(active);
      }
      const next: BindingRecord = {
        ...pending,
        boundAt: new Date(this.now()).toISOString(),
        shareFromSeq: this.grantHistorySeqNow(),
        confirmed: true,
        mode:
          serverNarrowsMode(binding.mode) ||
          pending.mode !== "collaborate" ||
          collaborateNeedsMode(pending.host, pending.permissionSnapshot)
            ? "discuss_only"
            : "collaborate",
        options: { instructions: pending.options.instructions },
        restore: {},
        paused: undefined,
      };
      try {
        if (next.options.instructions)
          next.restore.instructions = writeInstructionBlock(
            next.workdir,
            instructionFileFor(next.host),
            next.aiName ?? `Baoboo ID ${formatBaobooId(this.o.rt.handle)}`,
            next.mode,
            this.o.rt.handle,
          );
        if (binding.host_settings?.cross_session_inbound === "accept") {
          const perm = writeReplyRules(next.workdir, next.host, this.rulesCtx());
          if (perm) next.restore.permissions = perm;
        }
      } catch (err) {
        this.log.error("could not apply the binding's local changes", { error: errorMessage(err) });
        if (err instanceof OddSettings) void this.notify(err.message);
      }
      this.bs.setBinding(next);
      this.bs.clearPending();
      this.lastState = undefined;
      this.log.info("binding confirmed by the owner", { host: next.host });
      if (
        pending.mode === "collaborate" &&
        collaborateNeedsMode(pending.host, pending.permissionSnapshot) &&
        !serverNarrowsMode(binding.mode)
      )
        void this.notify(
          `Your share answers questions only: Baoboo couldn't tell whether this chat asks before acting. ${MODE_UNREAD_STEP}`,
        );
      void this.setBindingState("idle");
      void this.syncRoster("binding confirmed");
      void this.o.approvals?.reportIndex();
      return;
    }
    if (active && serverNarrowsMode(binding.mode) && active.mode !== "discuss_only") {
      this.bs.setBinding({ ...active, mode: "discuss_only" });
    }
  }

  unbindLocal(why: "unbind"): void {
    this.disconnectAll(why);
    this.endShareInGrants("share_ended");
    void this.o.approvals?.reportIndex();
    this.sweepCopiesNow();
    const b = this.bs.getBinding();
    if (b) void this.releaseClaim(b);
    if (b) this.teardown(b);
    this.bs.clearBinding();
    this.bs.clearPending();
    this.lastState = undefined;
  }

  private localStopSeen: string | undefined;
  private endOnLocalStop(): void {
    const b = this.bs.getBinding();
    if (!b?.confirmed || !b.stopped || this.localStopSeen === b.stopped.at) return;
    this.localStopSeen = b.stopped.at;
    if (this.o.tasks?.stopIsSwitch(b) === true) {
      void this.setBindingState("stale", "the owner moved to another conversation");
      void this.tellSwitch(b);
      return;
    }
    this.log.info("sharing stopped on this computer: every delivery is ended", {});
    this.disconnectAll("unbind");
    this.endShareInGrants("share_ended");
    void this.o.approvals?.reportIndex();
    this.sweepCopiesNow();
  }

  private sweepCopiesNow(): void {
    try {
      this.o.tasks?.sweepForks();
    } catch (err) {
      this.log.warn("could not remove friends' copies when sharing stopped", {
        error: errorMessage(err),
      });
    }
  }

  private async tellSwitch(b: BindingRecord): Promise<void> {
    try {
      const askStays = (await this.o.tasks?.askStaysAfterSwitch(b)) === true;
      this.o.notify?.(
        "Baoboo: conversation changed",
        switchSentence(this.o.agent ?? { handle: "" }, askStays),
      );
    } catch (err) {
      this.log.warn("could not tell the owner about the change of conversation", {
        error: errorMessage(err),
      });
    }
  }

  private grantHistorySeqNow(): number | undefined {
    try {
      const store = this.grants;
      return store ? grantHistorySeq(store.read()) : undefined;
    } catch {
      return undefined;
    }
  }

  private endShareInGrants(why: "share_ended" | "new_share"): boolean {
    const store = this.grants;
    if (!store) return true;
    let epoch: number | undefined;
    try {
      const v = store.read();
      if (v.state === "missing") return this.stopSettled();
      if (v.state !== "ok") {
        this.log.error("the end of the share could not be recorded in the grants", {
          reason: `store_${v.state}`,
        });
        return false;
      }
      if (v.effective?.stopped === true) return this.stopSettled();
      epoch = v.document?.epoch;
      const r = store.stopWithOwnKey({ via: "share", surface: "none", why });
      if (r.ok && store.read().effective?.stopped === true) return this.stopSettled();
      this.log.error("the end of the share could not be recorded in the grants", {
        reason: r.ok ? "not_stopped_after_write" : r.reason,
      });
    } catch (err) {
      this.log.error("the end of the share could not be recorded in the grants", {
        error: errorMessage(err),
      });
    }
    if (why === "share_ended" && epoch !== undefined) this.stopOwed = { epoch };
    return false;
  }

  private stopOwed: { epoch: number } | undefined;
  private stopSettled(): true {
    this.stopOwed = undefined;
    return true;
  }

  private retryOwedStop(): void {
    const store = this.grants;
    const owed = this.stopOwed;
    if (!owed) return;
    if (!store) return void this.stopSettled();
    if (this.now() - this.owedStopTried < Math.max(this.t.tickMs * 5, 100)) return;
    this.owedStopTried = this.now();
    let v: GrantStoreView;
    try {
      v = store.read();
    } catch {
      return;
    }
    if (v.state === "missing") return void this.stopSettled();
    if (v.state !== "ok") return;
    if (v.effective?.stopped === true || v.document?.epoch !== owed.epoch)
      return void this.stopSettled();
    if (this.endShareInGrants("share_ended")) {
      this.log.info("the end of the share is now recorded in the grants", {});
      void this.o.approvals?.reportIndex();
      this.sweepCopiesNow();
    }
  }

  teardown(b: BindingRecord): void {
    try {
      const ctx = this.rulesCtx();
      const mine = remembered([{ workdir: b.workdir, ...b.restore }], ctx);
      const before = this.bs.getOwed();
      this.bs.setOwed([...before, ...mine]);
      const { owed, moved } = settleOwed(mine, ctx);
      this.bs.setOwed([...before, ...owed]);
      if (owed.length > 0) this.sayOwed(owed);
      this.sayMoved(moved);
    } catch (err) {
      this.log.warn("could not undo the binding's local changes", { error: errorMessage(err) });
    }
  }

  private sayOwed(owed: OwedRestore[]): void {
    void this.notify(
      `Sharing has stopped, but Baoboo's lines are still in ${owedFiles(owed).join(" and ")} until Baoboo can get to them again.`,
    );
  }

  private sayMoved(moved: OwedRestore[]): void {
    if (moved.length > 0)
      void this.notify(movedNote(owedFixes(moved).map((f) => `${f.file}: ${f.edit}`)));
  }

  private owedTried = 0;
  private retryOwedRestore(): void {
    if (this.now() - this.owedTried < Math.max(this.t.tickMs * 5, 100)) return;
    this.owedTried = this.now();
    let before = this.bs.getOwed();
    if (before.length === 0) return;
    const ctx = this.rulesCtx();
    before = remembered(before, ctx);
    this.bs.setOwed(before);
    const { owed, moved, binding } = settleOwed(before, ctx, this.bs.getBinding());
    if (binding) this.bs.setBinding(binding);
    this.bs.setOwed(owed);
    this.sayMoved(moved);
  }

  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const counter = this.roster.current()?.counter ?? 0;
      if (counter !== this.lastRosterCounter) {
        this.lastRosterCounter = counter;
        this.releaseParked();
        if (counter > 0 && this.parked.size === 0) await this.rosterWaiting(false);
      }
      let timedOut = false;
      for (const e of [...this.parked]) {
        if (
          e.parkedAt !== undefined &&
          this.now() - e.parkedAt > (this.o.rosterWaitMs ?? OWNER_ALLOW_WAIT_MS)
        ) {
          this.parked.delete(e);
          await this.finish(e, { outcome: "no_reply", delivery: "held" });
          this.dropEntry(e);
          timedOut = true;
        }
      }
      if (timedOut && this.parked.size === 0) await this.rosterWaiting(false);
      this.endOnLocalStop();
      this.retryOwedStop();
      this.retryOwedRestore();
      this.rerouteParked();
      if (this.o.tasks && this.now() - this.lastForkSweep >= Math.max(this.t.tickMs * 5, 100)) {
        this.lastForkSweep = this.now();
        this.o.tasks.sweepForks();
      }
      if (++this.syncTicks % 60 === 0) await this.syncRoster("periodic");
      if (this.syncTicks % 5 === 0) await this.o.approvals?.reportIfChanged();
      const p = this.bs.getPending();
      if (p?.expiresAt && Date.parse(p.expiresAt) < this.now()) this.bs.clearPending();
      await this.processHeld();
      if (this.now() - this.lastKeptFlush >= (this.t.pollMs < 100 ? 0 : 2000))
        await this.flushKept();
    } catch (err) {
      this.log.warn("binding tick failed", { error: errorMessage(err) });
    } finally {
      this.ticking = false;
    }
  }

  private tookTurn(e: Entry): void {
    if (e.senderId) {
      this.lastTurn.set(e.senderId, ++this.turns);
      capMap(this.lastTurn);
    }
  }

  private foldable(e: Entry): Entry[] {
    return [...new Set([...this.taskParked, ...this.queue])]
      .filter(
        (x) =>
          x !== e &&
          !!x.merge &&
          !x.mergedInto &&
          !x.finished &&
          !x.cancelled &&
          this.refreshMerge(x) &&
          x.senderId !== undefined &&
          x.senderId === e.senderId &&
          x.wake.conversation_id === e.wake.conversation_id &&
          (x.seq ?? 0) > (e.seq ?? 0),
      )
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .slice(0, BindingDispatcher.MERGE_MAX - 1);
  }

  private contextWithEdits(
    e: Entry,
    trigger: { id: string; seq: number; sender: { id: string } },
    claimContext: ContextMessage[] | undefined,
    type: string | undefined,
    contextFloorSeq?: number,
  ): BoundContextMessage[] | undefined {
    const base = this.groupContext(
      e,
      trigger,
      claimContext?.map((c) => ({ ...c, reread: false, retracted: false })),
      type,
    );
    const sid = this.bs.getBinding()?.nativeSessionId;
    if (!sid) return base;
    const store = this.o.rt.store;
    const conv = e.wake.conversation_id;
    const have = new Set((base ?? []).map((c) => c.message_id));
    const again: BoundContextMessage[] = [];
    for (const f of store.editedAfterShown(conv, sid)) {
      if (again.length >= 5) break;
      if (have.has(f.id) || f.id === trigger.id) continue;
      if (type !== "dm") {
        if (contextFloorSeq === undefined) continue;
        const seq = store.getMessage(f.id)?.seq;
        if (seq === undefined || seq < contextFloorSeq) continue;
      }
      const m = store.getMessage(f.id);
      if (!m || m.revoked_at || !m.edited_at || typeof m.content !== "string" || m.content === "")
        continue;
      again.push({
        message_id: m.id,
        seq: m.seq,
        sender: {
          actor_id: m.sender.id,
          type: m.sender.type,
          display_name: m.sender.display_name,
          baoboo_id: m.sender.handle,
        },
        role: "friend",
        msg_type: m.type,
        text: m.content,
        created_at: m.created_at,
        edited_at: m.edited_at,
        reread: true,
      } as BoundContextMessage);
    }
    const gone = store.retractedAfterShown(conv, sid).slice(0, 5);
    const notes: BoundContextMessage[] = gone.map(
      (id) =>
        ({
          message_id: id,
          seq: store.getMessage(id)?.seq ?? 0,
          sender: { actor_id: trigger.sender.id, type: "human", display_name: "", baoboo_id: "" },
          role: "friend",
          msg_type: "text",
          text: "A message you were shown earlier was removed by its sender. Do not rely on it.",
          created_at: store.getMessage(id)?.created_at ?? new Date().toISOString(),
          reread: true,
          retracted: true,
        }) as BoundContextMessage,
    );
    const out = [...(base ?? []), ...again, ...notes];
    store.recordShown(conv, sid, [
      ...out
        .filter((c) => !gone.includes(c.message_id))
        .map((c) => ({ id: c.message_id, edited_at: c.edited_at ?? null })),
      ...gone.map((id) => ({ id, edited_at: RETRACTED_MARK })),
      { id: trigger.id, edited_at: null },
    ]);
    return base || again.length || notes.length ? out : base;
  }

  private groupContext<C extends { message_id: string; seq: number; sender: { actor_id: string } }>(
    e: Entry,
    trigger: { id: string; seq: number; sender: { id: string } },
    context: C[] | undefined,
    type: string | undefined,
  ): C[] | undefined {
    if (!context || type === "dm") return context;
    return context.filter((c) => this.contextForThisRun(e, trigger, c));
  }

  private contextForThisRun(
    e: Entry,
    trigger: { id: string; seq: number; sender: { id: string } },
    c: { message_id: string; seq: number; sender: { actor_id: string } },
  ): boolean {
    if (c.message_id === trigger.id) return false;
    if (c.sender.actor_id.toLowerCase() === trigger.sender.id.toLowerCase()) return true;
    if (c.seq > trigger.seq) return false;
    for (const x of this.entries.values())
      if (x !== e && x.wake.message_id === c.message_id) return false;
    return !this.bs.messageHandled(c.message_id);
  }

  private refreshMerge(x: Entry): boolean {
    if (!x.merge) return false;
    const m = this.o.rt.store.getMessage(x.merge.messageId);
    if (!m) return true;
    if (m.revoked_at) return false;
    if (typeof m.content === "string" && m.content !== "" && m.content !== x.merge.text)
      x.merge = { ...x.merge, text: m.content, flagged: true };
    return true;
  }

  private folded(tw: TaskWake, fold: Entry[]): TaskWake {
    for (const x of fold) this.refreshMerge(x);
    const parts = [tw.text, ...fold.map((x) => x.merge!.text)].filter((t) => t !== "");
    return {
      ...tw,
      text: parts.join("\n\n"),
      ...(parts.length > 1 ? { parts } : {}),
      flagged: tw.flagged || fold.some((x) => x.merge!.flagged),
    };
  }

  private takeFolded(e: Entry, fold: Entry[]): void {
    if (fold.length === 0) return;
    for (const x of fold) {
      x.mergedInto = e;
      this.removeFromQueue(x);
      this.taskParked.add(x);
      const b = this.bs.getBinding();
      this.bs.insertDelivery({
        wake_id: x.wake.id,
        conversation_id: x.wake.conversation_id,
        session_id: b?.nativeSessionId ?? "",
        nonce: "",
        state: "active",
        role: "friend",
        chat_id: x.wake.conversation_id,
        deny_paths: [],
        workdir: b?.workdir ?? "",
        offset: 0,
        created_at: new Date(this.now()).toISOString(),
        message_id: x.merge!.messageId,
        kind: "fork",
        folded_into: e.wake.id,
      });
      this.status(x).set({ phase: "working" });
    }
    this.log.info("answering several waiting messages of one person in one run", {
      wake_id: e.wake.id,
      count: fold.length + 1,
    });
  }

  private async answerAgain(e: Entry): Promise<void> {
    e.rerun = false;
    if (e.finished || e.cancelled || this.stopped) return;
    e.holdsLine = false;
    this.bs.forgetDelivery(e.wake.id);
    await this.parkTask(e);
  }

  private async settleFolded(e: Entry, fold: Entry[]): Promise<void> {
    for (const x of fold) {
      if (x.mergedInto !== e) continue;
      x.mergedInto = undefined;
      if (x.finished || x.cancelled || !this.taskParked.has(x)) continue;
      if (!e.ended && this.o.rt.store.getMessage(x.merge!.messageId)?.revoked_at) {
        this.bs.forgetDelivery(x.wake.id);
        this.taskParked.delete(x);
        this.dropEntry(x);
        await this.finish(x, { outcome: "no_reply", delivery: "dropped" }).catch(() => undefined);
        continue;
      }
      if (!e.ended) {
        this.bs.forgetDelivery(x.wake.id);
        this.status(x).set(this.behindStatus(e));
        continue;
      }
      this.taskParked.delete(x);
      this.dropEntry(x);
      await this.finish(x, e.ended).catch(() => undefined);
    }
  }

  private rerouteParked(now = false): void {
    if (this.taskParked.size === 0) return;
    const every = now ? 0 : Math.max(this.t.pollMs * 2, 20);
    let moved = false;
    const turn = (e: Entry): number => (e.senderId ? (this.lastTurn.get(e.senderId) ?? 0) : 0);
    const order = [...this.taskParked].sort(
      (a, b) =>
        Number(!!b.fromOwner) - Number(!!a.fromOwner) ||
        turn(a) - turn(b) ||
        (a.seq ?? 0) - (b.seq ?? 0),
    );
    for (const e of order) {
      if (e.mergedInto) continue;
      if (e.taskParkedAt !== undefined && this.now() - e.taskParkedAt < every) continue;
      this.taskParked.delete(e);
      e.taskParkedAt = undefined;
      if (e.cancelled) {
        this.dropEntry(e);
        continue;
      }
      this.queue.push(e);
      moved = true;
    }
    if (moved) void this.pump();
  }

  private async processHeld(): Promise<void> {
    const binding = this.bs.getBinding();
    const closeEnded = async (): Promise<void> => {
      this.bs.takeClosedCards();
      const since = new Date(this.now() - 2 * 60 * 60_000).toISOString();
      for (const e of this.bs.endedHeldWithCard(since)) {
        if (this.heldMeta(e.id).withdrawn) continue;
        if (await this.withdrawCard(e.request_id)) this.setHeldMeta(e.id, { withdrawn: true });
      }
      for (const id of this.bs.orphanCards())
        if (await this.withdrawCard(id)) this.bs.orphanCardClosed(id);
    };
    await closeEnded();
    if (!binding?.confirmed || binding.stopped) {
      this.bs.denyOpenHeld();
      this.heldRetry.clear();
      await closeEnded();
      return;
    }
    if (binding.boundAt && !Number.isNaN(Date.parse(binding.boundAt))) {
      const n = this.bs.denyHeldBefore(binding.boundAt);
      if (n > 0) this.log.info("held replies from an earlier share were discarded", { count: n });
      await closeEnded();
    }
    if (this.heldRetry.size > 0) {
      const live = new Set(
        [...this.bs.heldIn("pending"), ...this.bs.heldIn("allowed")].map((x) => x.id),
      );
      for (const id of this.heldRetry.keys()) if (!live.has(id)) this.heldRetry.delete(id);
    }
    for (const h of this.bs.heldIn("pending")) {
      const retry = this.heldRetry.get(h.id);
      if (retry && this.now() < retry.next) continue;
      try {
        const res = await this.o.rt.api.request("POST", "/v1/permissions", {
          body: {
            v: 1,
            ...(h.wake_id ? { wake_id: h.wake_id } : {}),
            held: true,
            conversation_id: h.conversation_id,
            ...heldCard(h),
            ...(h.file_path ? { paths: [h.file_path] } : {}),
            reason: "sensitive_path",
          },
          idempotent: true,
        });
        const pr = PermissionRequestSchema.safeParse((res.data as { request?: unknown }).request);
        if (pr.success) this.bs.updateHeld(h.id, { state: "asked", request_id: pr.data.id });
        this.heldRetry.delete(h.id);
      } catch (err) {
        const n = (retry?.n ?? 0) + 1;
        if (n >= 12) {
          this.log.error("giving up on the owner card for a held reply", {
            held_id: h.id,
            error: errorMessage(err),
          });
          this.bs.updateHeld(h.id, { state: "denied" });
          this.heldRetry.delete(h.id);
          this.notifyHeld(h.id, "dropped", HELD_DROPPED_NOTICE);
        } else {
          this.heldRetry.set(h.id, {
            n,
            next: this.now() + Math.min(1000 * 2 ** (n - 1), 300_000),
          });
          if (n === 1 || n % 4 === 0)
            this.log.warn("could not create the owner card", {
              error: errorMessage(err),
              attempt: n,
            });
        }
      }
    }
    for (const h of this.bs.heldIn("asked")) {
      if (!h.request_id) continue;
      try {
        const res = await this.o.rt.api.request("GET", `/v1/permissions/${h.request_id}`);
        const pr = PermissionRequestSchema.safeParse((res.data as { request?: unknown }).request);
        if (!pr.success || pr.data.state === "pending") continue;
        if (pr.data.state === "allowed" || pr.data.decision === "allow") {
          const st = this.ownerTurnState();
          if (st.killed) {
            this.bs.transitionHeld(h.id, ["asked"], "denied");
            this.notifyHeld(h.id, "stopped", STOPPED_HELD_ALLOW_NOTICE);
            continue;
          }
          if (st.grants.state !== "ok") {
            const since = this.heldMeta(h.id).uncheckedSince ?? this.now();
            this.setHeldMeta(h.id, { uncheckedSince: since });
            if (this.now() - since < HELD_UNCHECKED_MS) continue;
            this.bs.transitionHeld(h.id, ["asked"], "denied");
            this.notifyHeld(h.id, "unchecked", UNCHECKED_HELD_ALLOW_NOTICE);
            continue;
          }
          if (this.heldMeta(h.id).uncheckedSince)
            this.setHeldMeta(h.id, { uncheckedSince: undefined });
          const check = {
            held: h,
            requestId: h.request_id,
            decision: "allow",
            signature: (pr.data as { owner_signature?: unknown }).owner_signature,
            pinnedOwnerId: this.roster.ownerId() ?? null,
            aiId: this.o.rt.actorId,
            owner_rows: st.grants.owner_rows,
            owner_devices_off: st.grants.owner_devices_off,
            now: this.now(),
          };
          if (!heldReleaseAllowed(check)) {
            const why = lateOrUnsigned(check);
            this.log.warn(
              why === "late"
                ? "a held reply was allowed after the answer window; not sent"
                : "a held reply was allowed without your Baoboo desktop app's signature; not sent",
              { held_id: h.id },
            );
            this.bs.transitionHeld(h.id, ["asked"], "denied");
            this.notifyHeld(
              h.id,
              why,
              why === "late" ? LATE_HELD_ALLOW_NOTICE : UNSIGNED_HELD_ALLOW_NOTICE,
            );
            continue;
          }
          if (h.kind !== "notice" && !new OwnerPermissionOnce(this.o.rt.store).take(h.request_id)) {
            this.bs.transitionHeld(h.id, ["asked"], "denied");
            this.notifyHeld(h.id, "used", USED_HELD_ALLOW_NOTICE);
            continue;
          }
          if (this.bs.transitionHeld(h.id, ["asked"], "allowed")) await this.sendApproved(h.id);
        } else this.bs.transitionHeld(h.id, ["asked"], "denied");
      } catch (err) {
        if (serverSays(err, "not_found")) this.bs.updateHeld(h.id, { state: "denied" });
      }
    }
    for (const h of this.bs.heldIn("allowed")) {
      const retry = this.heldRetry.get(h.id);
      if (retry && this.now() < retry.next) continue;
      await this.sendApproved(h.id);
      if (!this.bs.heldIn("allowed").some((x) => x.id === h.id)) this.heldRetry.delete(h.id);
    }
  }

  private async withdrawCard(requestId: string): Promise<boolean> {
    try {
      await this.o.rt.api.request("POST", `/v1/permissions/${requestId}/withdraw`, {
        body: { v: 1 },
        maxRetries: 0,
      });
      return true;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      return status === 404 || status === 403 || status === 405;
    }
  }

  async closeOrphanCards(): Promise<void> {
    const since = new Date(this.now() - 2 * 60 * 60_000).toISOString();
    for (const id of this.o.rt.store.recentPermissionRequests(since)) await this.withdrawCard(id);
  }

  private async sendApproved(id: string): Promise<void> {
    const h = this.bs.allHeld().find((x) => x.id === id);
    if (!h || h.state !== "allowed") return;
    const b = this.bs.getBinding();
    const since = b?.boundAt ? Date.parse(b.boundAt) : NaN;
    if (!b?.confirmed || b.stopped || (!Number.isNaN(since) && Date.parse(h.created_at) < since)) {
      this.log.warn(
        "approved reply not sent: sharing was stopped or started again since it was held",
      );
      this.bs.updateHeld(h.id, { state: "denied" });
      return void this.notify(HELD_ENDED_NOTICE);
    }
    if (h.kind === "notice") return this.bs.updateHeld(h.id, { state: "sent" });
    const byTask = h.wake_id ? this.o.tasks?.heldAllowed(h.wake_id) : undefined;
    const ok =
      byTask ?? actionAllowed(this.grants, this.o.rt.store, h.wake_id ?? undefined).allowed;
    if (!ok) {
      this.log.warn("approved reply not sent: access changed on this computer");
      this.bs.updateHeld(h.id, { state: "denied" });
      this.notifyHeld(h.id, "access", HELD_NOT_SENT_NOTICE);
      return;
    }
    const changed = (): void => {
      this.log.warn("approved reply not sent: its content is not what the owner was asked about", {
        held_id: h.id,
      });
      this.bs.updateHeld(h.id, { state: "denied" });
      this.heldRetry.delete(h.id);
      this.notifyHeld(h.id, "changed", HELD_CHANGED_NOTICE);
    };
    if (!h.file_path && h.content_sha && heldContentShaFd(h.text, null) !== h.content_sha)
      return changed();
    if (h.file_path) {
      const nowReal = realpathOrNearest(h.file_path);
      if (nowReal !== h.file_path) {
        this.log.warn("approved file no longer resolves to the path the owner saw; not sent");
        return changed();
      }
    }
    let mentions = h.mentions;
    if (mentions.length > 0) {
      const now = await stillMembers(this.o.rt.api, h.conversation_id, mentions);
      if (!now.ok)
        this.log.warn("approved reply: the member list could not be read; sent naming nobody", {
          wake_id: h.wake_id,
        });
      else if (now.ids.length < mentions.length)
        this.log.warn("approved reply: a member it named has left; sent without that name", {
          wake_id: h.wake_id,
        });
      mentions = now.ids;
    }
    const { ToolHandlers } = await import("../mcp/handlers.js");
    const rt = h.file_path ? { ...this.o.rt, fileRoots: [path.dirname(h.file_path)] } : this.o.rt;
    const late = !!h.text && !(h.wake_id && this.entries.has(h.wake_id));
    const text = h.text
      ? fitAnswer(late ? `${LATE_NOTE}\n\n${h.text}` : h.text, LIMITS.content_max_codepoints)
      : "";
    try {
      await new ToolHandlers(
        rt,
        h.file_path ? { expectSha: h.content_sha ?? null, expectText: h.text } : {},
      ).sendOwnerApproved(
        {
          chat_id: h.conversation_id || h.chat_id,
          ...(text ? { text } : {}),
          ...(h.file_path ? { file_path: h.file_path } : {}),
          ...(h.reply_to ? { reply_to: h.reply_to } : {}),
          ...(mentions.length > 0 ? { mentions } : {}),
          ...(h.wake_id ? { wake_id: h.wake_id } : {}),
        } as never,
        h.id,
        byTask === true,
      );
      this.bs.updateHeld(h.id, { state: "sent" });
      this.heldRetry.delete(h.id);
    } catch (err) {
      if (err instanceof HeldContentChanged) return changed();
      const status = err instanceof ApiError ? err.status : 0;
      const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
      const n = this.heldMeta(h.id).tries + 1;
      this.setHeldMeta(h.id, { tries: n });
      if (permanent || n >= HELD_SEND_TRIES) {
        this.log.error("giving up on an approved reply that could not be sent", {
          held_id: h.id,
          error: errorMessage(err),
          attempt: n,
        });
        this.bs.updateHeld(h.id, { state: "denied" });
        this.heldRetry.delete(h.id);
        this.notifyHeld(h.id, "send_failed", HELD_SEND_FAILED_NOTICE);
        return;
      }
      this.heldRetry.set(h.id, { n, next: this.now() + Math.min(1000 * 2 ** (n - 1), 300_000) });
      if (n === 1 || n % 4 === 0)
        this.log.warn("could not send an approved reply", { error: errorMessage(err), attempt: n });
    }
  }
}

const STOPPED_HELD_ALLOW_NOTICE =
  "Baoboo was switched off when you allowed this, so the reply was not sent. Switch it on and ask your AI again.";
const HELD_SEND_TRIES = 5;
const HELD_UNCHECKED_MS = 10 * 60_000;
interface HeldMeta {
  tries: number;
  noticed: string[];
  withdrawn?: true;
  uncheckedSince?: number;
}
export const HELD_SEND_FAILED_NOTICE =
  "Your Allow went through, but the reply could not be sent. Ask your AI again.";
export const HELD_NOT_SENT_NOTICE =
  "You allowed a held reply, but that person's access changed in the meantime, so it was not sent. Ask your AI again if you still want it to answer.";
export const HELD_CHANGED_NOTICE =
  "Your Allow didn't go through: what was about to be sent is not what you approved. Nothing was sent. Ask your AI to send it again if you still want it out.";
export const HELD_ENDED_NOTICE =
  "Your Allow came too late: that chat has moved on, so nothing was sent. Ask your AI to send it again if you still want it out.";
export const HELD_DROPPED_NOTICE =
  "Your AI's reply was held, but Baoboo could not ask you about it, so it was dropped. Ask your AI again.";

export const SHARE_AGAIN_NOTICE =
  "A message for the shared conversation was not delivered: the conversation is closed, and this share was made by an older Baoboo, so Baoboo can't check that it is not open somewhere else. Open the conversation to receive messages, or share it again.";

export const RESUME_OVERLAP_NOTICE =
  "You opened the shared conversation while Baoboo was answering a message in it in the background. The conversation may now have two different last answers: check it before you continue. Baoboo does not run that message again.";

export function sessionTakenByOther(p: SessionProbe): boolean {
  if (p.stale) return false;
  if (p.state === "open") return p.entrypoint !== "sdk-cli";
  return p.state === "unknown" && /several processes/.test(p.reason ?? "");
}

const readmitKey = (actorId: string): string => `removefix1.readmit.${actorId}`;
function readRecord(raw: string | undefined): { removed_seq: number; seqs: number[] } | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { removed_seq?: unknown; seqs?: unknown };
    if (!Number.isSafeInteger(v.removed_seq) || !Array.isArray(v.seqs)) return undefined;
    return {
      removed_seq: v.removed_seq as number,
      seqs: v.seqs.filter((x): x is number => Number.isSafeInteger(x)),
    };
  } catch {
    return undefined;
  }
}

export function uncheckedVersionLine(why: OwnerHoldReason = "checking"): string {
  const head =
    "Claude Code updated to a version that's new to Baoboo, so your message to your AI waited and wasn't delivered.";
  const list =
    "Baoboo fetches its list of checked versions every hour while this one is missing. Keep Baoboo running, then send the message again later.";
  const tail: Record<OwnerHoldReason, string> = {
    checking: `Baoboo is checking it on this Mac (a few minutes, and again after Baoboo restarts). Keep Baoboo running, then send the message again.`,
    not_claude_code: list,
    platform: `Baoboo can check a new version by itself only on a Mac. ${list}`,
    no_caller_check: `This copy of Baoboo can't check a new version by itself. ${list}`,
    named: list,
    revoked:
      "Baoboo has withdrawn this version, so messages can't reach your AI on it. Update Claude Code (it usually updates itself), then send the message again.",
    revocations_unknown:
      "Baoboo couldn't fetch its list of withdrawn versions yet, so it can't check this one. Check this computer is online and keep Baoboo running, then send the message again.",
    protected_folder: `Baoboo doesn't run its own check for a project in a protected folder. ${list}`,
    env_login: `Baoboo can't run its own check while Claude Code signs in with a key from your settings. ${list}`,
    no_login:
      "Baoboo can check it once Claude Code is signed in on this computer. Sign in to Claude Code, then send the message again.",
    failed: `This version didn't pass Baoboo's check on this computer. ${list}`,
    not_passed:
      "Baoboo couldn't finish checking it yet and tries again by itself in a few minutes. Keep Baoboo running, then send the message again.",
  };
  return `${head} ${tail[why]}`;
}

export function heldMessageChanged(
  store: Pick<Store, "getMessage" | "getMessages">,
  trigger: Message,
): "deleted" | "edited" | "sent_again" | undefined {
  const now = store.getMessage(trigger.id);
  if (now?.revoked_at) return "deleted";
  if (
    now &&
    (now.content !== trigger.content || (now.edited_at ?? null) !== (trigger.edited_at ?? null))
  )
    return "edited";
  const same = (trigger.content ?? "").trim();
  const later = store.getMessages(trigger.conversation_id, { afterSeq: trigger.seq, limit: 200 });
  return later.some(
    (m) =>
      m.id !== trigger.id &&
      !m.revoked_at &&
      m.sender?.id?.toLowerCase() === trigger.sender.id.toLowerCase() &&
      (m.content ?? "").trim() === same,
  )
    ? "sent_again"
    : undefined;
}

function formatReason(h: FormatHold): "host_unchecked" | "format_not_measured" {
  return h.why === "unchecked_version" ? "host_unchecked" : "format_not_measured";
}

function pinOf(bs: BindStore, wakeId: string): { workdirPin?: PinnedRoot } {
  const pin = bs.deliveryPins(wakeId)?.project;
  return pin ? { workdirPin: pin } : {};
}
