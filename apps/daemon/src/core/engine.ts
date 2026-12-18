// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { PROCESS_INSTANCE } from "./process-instance.js";
import { OwnUseGate } from "./own-use.js";
import type { OthersMeasured } from "./peer-admission.js";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { CLIENT_NAMES, ROUTES, type DeviceDriver, type Wake } from "@baoboo/protocol";
import { serverSays } from "../api/errors.js";
import { SnapshotSchema, SyncResponseSchema, type EventFrame } from "./frames.js";
import { z } from "zod";
import type { ApiClient } from "../api/client.js";
import type { TokenProvider } from "../api/auth.js";
import { RealtimeClient, type RealtimeOptions } from "./realtime.js";
import type { KillSwitch } from "./kill.js";
import { HandledPlace, ownerRemovedOf, SERVER_CAPS_KEY, type Store } from "./store.js";
import { NoopWakeExecutor, executorAction, type WakeExecutor } from "./wakes.js";
import { nullLogger, type Logger } from "./logger.js";
import {
  removeCopiesOfChat,
  removeRecalledCopies,
  settleAllLeftovers,
} from "../mcp/received-files.js";
import { errorMessage, sleepUnless } from "./util.js";
import type { BindingDispatcher } from "../session-bind/dispatcher.js";
import { versionInfo } from "../version.js";
import { IntakeQueue } from "./intake-queue.js";
import { WakeTracker, separateRunMayClaim } from "./wakes.js";
import {
  READINESS_READ_TIMEOUT_MS,
  buildReadiness,
  readFacts,
  sameReadiness,
  serviceInstalled,
  type ReadinessFacts,
} from "./readiness.js";
import {
  dropTaker,
  mayHandOff,
  pruneTakers,
  reportRelease,
  reportSubReason,
  reportsSupported,
  takeOver,
  takeWake,
  takerOf,
  takerRow,
  wasHandedOff,
  handedLane,
  reportHeadDetailed,
  serverStateAllowsStart,
  writerGone,
  type ReportTarget,
} from "./wake-report.js";
import { DELIVERY_LIMITS, serverSupportsDelivery, type Readiness } from "@baoboo/protocol";
import { ClaimP1Schema, WakeIntakeSchema } from "./p1-wake.js";
import type { ProcInfo } from "./proc.js";
import { stopwatchForPoll } from "./awake.js";

const CLAIM_RETRY_MS = [1000, 3000, 9000];
import { engineHelloCapabilities } from "../ask-rule/computer.js";
const CHANNEL_HAND_OFF_BOUND_MS = DELIVERY_LIMITS.claim_within_ms;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function byMessageOrder(a: Wake, b: Wake): number {
  return a.created_at < b.created_at
    ? -1
    : a.created_at > b.created_at
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;
}

const WakeAssignedPayload = z.object({ wake: WakeIntakeSchema });
const PendingWakesSchema = ROUTES.wakes_list.responses[200].extend({
  wakes: z.array(WakeIntakeSchema),
});
const IntakeSnapshotSchema = SnapshotSchema.extend({ pending_wakes: z.array(WakeIntakeSchema) });

export interface EngineOptions {
  api: ApiClient;
  tokens: TokenProvider;
  store: Store;
  wsUrl: string;
  deviceId: string;
  actorId: string;
  log?: Logger;
  executor?: WakeExecutor;
  channelAttached?: () => boolean;
  clientVersion?: string;
  driver?: DeviceDriver;
  realtime?: Partial<RealtimeOptions>;
  termsNotice?: (until: string | undefined) => void;
  kill?: KillSwitch;
  binding?: BindingDispatcher;
  ownUse?: OwnUseGate;
  othersMeasured?: OthersMeasured;
  askOpen?: () => Promise<boolean>;
  tellOwner?: (line: string) => void;
  readiness?: () => Promise<ReadinessFacts>;
  env?: NodeJS.ProcessEnv;
  userHome?: string;
  readinessPollMs?: number;
  channelGraceMs?: number;
  renewEveryMs?: number;
  claimRetryMs?: number[];
  channelHandOffBoundMs?: number;
  bounds?: { willStartMs?: number; sessionBusyMs?: number };
  readinessTimeoutMs?: number;
  procInfo?: (pid: number) => ProcInfo;
}

type EngineEvents = {
  persisted: [EventFrame];
  wake: [Wake];
  fatal: [
    {
      code: number;
      reason: string;
      upgrade?: "client_too_old" | "other";
      refused?: boolean;
      replaced?: boolean;
    },
  ];
  online: [];
};

interface LineEntry {
  wake: Wake;
  receipt: Promise<"ours" | "channel" | "no">;
  started: boolean;
  displaced: boolean;
  takenBack?: boolean;
}

export class Engine extends EventEmitter<EngineEvents> {
  readonly realtime: RealtimeClient;
  private readonly log: Logger;
  private readonly executor: WakeExecutor;
  private readonly ownUse: OwnUseGate;
  private readonly gating = new Set<string>();
  serverCapabilities: string[] = [];
  lastFatal:
    | {
        code: number;
        reason: string;
        upgrade?: "client_too_old" | "other";
        refused?: boolean;
        replaced?: boolean;
        accountDeleted?: boolean;
      }
    | undefined;
  readonly intake = new IntakeQueue();
  private readonly lines = new Map<string, LineEntry[]>();
  private readonly inLine = new Set<string>();
  private readonly receipts: WakeTracker;
  private lastReadiness: Readiness | undefined;
  private readinessTimer: NodeJS.Timeout | undefined;
  private readinessReading = false;
  private readonly watching = new Set<string>();
  private readonly reoffered = new Set<string>();
  private stopped = false;
  private readonly handled: HandledPlace;
  private rerunDone = false;

  constructor(private readonly o: EngineOptions) {
    super();
    o.api.setInstance?.(PROCESS_INSTANCE);
    this.handled = new HandledPlace(o.store);
    this.log = o.log ?? nullLogger;
    this.executor = o.executor ?? new NoopWakeExecutor();
    this.ownUse =
      o.ownUse ??
      new OwnUseGate({
        api: o.api,
        store: o.store,
        log: this.log,
        ...(o.tellOwner ? { tellOwner: o.tellOwner } : {}),
        ...(o.othersMeasured ? { othersMeasured: o.othersMeasured } : {}),
        ...(o.askOpen ? { askOpen: o.askOpen } : {}),
      });
    this.receipts = new WakeTracker(o.api, {
      tier: this.executor.tier,
      renewEveryMs: o.renewEveryMs,
      log: this.log,
      onLost: (id) => this.log.warn("a waiting wake's lease was lost", { wake_id: id }),
    });
    this.realtime = new RealtimeClient({
      url: o.wsUrl,
      deviceId: o.deviceId,
      tokens: o.tokens,
      client: {
        name: CLIENT_NAMES.cli,
        version: o.clientVersion ?? versionInfo().version,
        platform: process.platform,
        role: "engine",
        instance: PROCESS_INSTANCE,
      },
      log: this.log,
      clock: o.api.clock,
      ...(engineHelloCapabilities(o.env ?? process.env)
        ? { capabilities: engineHelloCapabilities(o.env ?? process.env) }
        : {}),
      ...o.realtime,
      hooks: {
        getCursor: () => o.store.getCursor(),
        persist: (ev) => this.intake.run(() => this.persistNow(ev)),
        fillGap: (after) => this.intake.run(() => this.fillGapNow(after)),
        fullResync: (reason) => this.intake.run(() => this.fullResyncNow(reason)),
        onHeartbeat: () => void this.sendReadiness(true),
      },
    });
    this.realtime.on("fatal", (f) => {
      this.lastFatal = f;
      this.emit("fatal", f);
    });
    this.realtime.on("hello_ok", (h) => {
      this.serverCapabilities = h.server_capabilities;
      this.o.store.setKv(SERVER_CAPS_KEY, JSON.stringify(h.server_capabilities));
      if (h.agent_state !== undefined) this.o.kill?.applyHello(h.agent_state);
      try {
        this.o.termsNotice?.(h.terms_notice_until);
      } catch {
      }
      this.lastReadiness = undefined;
      void this.sendReadiness(true);
    });
    this.realtime.on("online", () => {
      this.emit("online");
      const check = this.handled.resyncCheck();
      if (check !== undefined) void this.checkAfterResync(check);
      void this.catchUpWakes();
    });
  }

  private life = new AbortController();

  private running = new AbortController();
  start(): void {
    if (this.running.signal.aborted) this.running = new AbortController();
    this.stopped = false;
    if (this.life.signal.aborted) this.life = new AbortController();
    if (!this.rerunDone) {
      this.rerunDone = true;
      for (const u of this.handled.unfinished())
        if (u.kind === "restored") this.friendRestored(u.seq, u.friendId, u.removedSeq!);
        else this.friendRemoved(u.seq, u.friendId, u.reason, u.ownerRemoved, u.requestId);
      const check = this.handled.resyncCheck();
      if (check !== undefined) void this.checkAfterResync(check);
      this.handled.sync();
    }
    this.realtime.start();
    clearInterval(this.readinessTimer);
    this.readinessTimer = setInterval(
      () => void this.sendReadiness(false),
      this.o.readinessPollMs ?? 5000,
    );
    this.readinessTimer.unref?.();
    pruneTakers(this.o.store);
    removeRecalledCopies(this.o.store, this.log);
    settleAllLeftovers(this.o.store, this.log);
  }
  stop(): void {
    this.running.abort();
    this.stopped = true;
    this.life.abort();
    clearInterval(this.readinessTimer);
    this.readinessTimer = undefined;
    this.receipts.stop();
    this.realtime.stop();
  }

  persist(ev: EventFrame): Promise<void> {
    return this.intake.run(() => this.persistNow(ev));
  }

  private persistNow(ev: EventFrame): void {
    const inserted = this.o.store.persistEvent(ev);
    if (!inserted) return;
    this.emit("persisted", ev);
    if (ev.type === "wake.assigned") {
      const p = WakeAssignedPayload.safeParse(ev.payload);
      if (p.success) this.admitWake(p.data.wake);
    } else if (ev.type === "agent.killed") {
      this.o.kill?.applyKilledEvent(ev.payload);
    } else if (ev.type === "agent.resumed") {
      this.o.kill?.resume();
    } else if (ev.type === "wake.cancelled") {
      const id = (ev.payload as { wake_id?: unknown }).wake_id;
      if (typeof id === "string") {
        this.dropFromLine(id);
        this.o.api.forgetAskTicket?.(id);
        this.executor.cancel?.(id);
        this.o.binding?.cancel(
          id,
          (ev.payload as { reason?: unknown }).reason as string | undefined,
        );
        void this.o.binding?.syncRoster("a wake was cancelled (unfriend?)");
      }
    } else if (ev.type === "message.updated") {
      const m = (
        ev.payload as {
          message?: { id?: unknown; revoked_at?: unknown; conversation_id?: unknown };
        }
      ).message;
      const conv = typeof m?.conversation_id === "string" ? m.conversation_id : ev.conversation_id;
      if (m && typeof m.id === "string" && m.revoked_at && typeof conv === "string") {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            this.o.store.dropConversationSession(conv);
            break;
          } catch (e) {
            if (attempt === 3)
              this.log.error("could not drop the session of a recalled message", {
                conversation_id: conv,
                err: String(e),
              });
          }
        }
        this.o.binding?.messageRecalled(m.id, conv);
      }
      if (m?.revoked_at) removeRecalledCopies(this.o.store, this.log);
    } else if (ev.type === "conversation.updated") {
      this.chatChanged(ev);
    } else if (ev.type === "friend.accepted") {
      void this.o.binding?.syncRoster("a friend was accepted");
    } else if (ev.type === "friend.removed") {
      const p = ev.payload as {
        friend_id?: unknown;
        reason?: unknown;
        owner_removed?: unknown;
        request_id?: unknown;
      };
      if (typeof p.friend_id === "string")
        this.friendRemoved(
          ev.inbox_seq,
          p.friend_id,
          String(p.reason ?? ""),
          ownerRemovedOf(p.owner_removed),
          typeof p.request_id === "string" ? p.request_id : undefined,
        );
    } else if (ev.type === "actor.erased") {
      const id = (ev.payload as { actor_id?: unknown }).actor_id;
      if (typeof id === "string") this.o.store.purgeActor(id);
    } else if (ev.type === "friend.restored") {
      const p = ev.payload as { friend_id?: unknown; removed_seq?: unknown };
      if (typeof p.friend_id === "string" && Number.isSafeInteger(p.removed_seq))
        this.friendRestored(ev.inbox_seq, p.friend_id, p.removed_seq as number);
    } else if (ev.type === "agent.binding.updated") {
      this.o.binding?.onBindingEvent(ev.payload);
    }
    this.handled.sync();
  }

  private checkingResync = false;
  private async checkAfterResync(head: number, friends?: Set<string>): Promise<void> {
    if (this.checkingResync) return;
    this.checkingResync = true;
    try {
      const list = friends ?? (await this.friendIds());
      const gone = this.o.binding ? this.o.binding.holdersOutside(list) : [];
      if (gone === undefined) return;
      const b = this.o.binding;
      const done = await Promise.all(
        gone.map(
          (id) =>
            new Promise<boolean>((resolve) => {
              this.handled.started(head);
              let ok = false;
              b!
                .onFriendRemoved(id, "resync", () => {
                  ok = true;
                  this.handled.finished(head);
                })
                .then(
                  () => resolve(ok),
                  () => resolve(false),
                );
            }),
        ),
      );
      if (done.every(Boolean)) this.handled.resyncCheckDone();
    } catch (e) {
      this.log.warn(
        "the levels could not be checked after a full resync; tried again when online or at the next start",
        { error: errorMessage(e) },
      );
    } finally {
      this.checkingResync = false;
    }
  }
  private async friendIds(): Promise<Set<string>> {
    const out = new Set<string>();
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
      const res = await this.o.api.request("GET", "/v1/friends", {
        query: { limit: 200, ...(cursor ? { cursor } : {}) },
        signal: this.life.signal,
      });
      const d = res.data as {
        friends?: Array<{ actor?: { id?: string } }>;
        next_cursor?: string | null;
      };
      for (const f of d.friends ?? []) if (f.actor?.id) out.add(f.actor.id.toLowerCase());
      if (!d.next_cursor) return out;
      cursor = d.next_cursor;
    }
    throw new Error("the friends list did not end");
  }

  private friendRemoved(
    seq: number,
    friendId: string,
    reason: string,
    ownerRemoved?: { baoboo_id: string },
    requestId?: string,
  ): void {
    this.handled.started(seq);
    const b = this.o.binding;
    if (!b) return this.handled.finished(seq);
    b.onFriendRemoved(
      friendId,
      reason,
      () => this.handled.finished(seq),
      ownerRemoved,
      seq,
      requestId,
    ).catch((e: unknown) =>
      this.log.warn("a friend removal was not fully handled; it runs again at the next start", {
        error: errorMessage(e),
      }),
    );
  }
  private friendRestored(seq: number, friendId: string, removedSeq: number): void {
    this.handled.started(seq);
    const b = this.o.binding;
    if (!b) return this.handled.finished(seq);
    b.onFriendRestored(friendId, removedSeq, () => this.handled.finished(seq)).catch((e: unknown) =>
      this.log.warn("an Add back was not fully handled; it runs again at the next start", {
        error: errorMessage(e),
      }),
    );
  }

  rehello(): void {
    this.realtime.rehello();
  }

  serverHas(capability: string): boolean {
    return this.serverCapabilities.includes(capability);
  }

  private get target(): ReportTarget {
    return { api: this.o.api, store: this.o.store, serverHas: (c) => this.serverHas(c) };
  }

  private admitWake(wake: Wake): void {
    if (this.life.signal.aborted || this.intakeClosed) return;
    this.emit("wake", wake);
    if (this.inLine.has(wake.id) || this.watching.has(wake.id) || this.gating.has(wake.id)) return;
    if (this.o.kill?.killed) {
      void this.releaseStopped(wake);
      return;
    }
    this.gating.add(wake.id);
    void this.ownUse
      .check(wake)
      .then((v) => {
        this.gating.delete(wake.id);
        if (v === "run") this.admitChecked(wake);
        else if (v === "left") void reportRelease(this.target, wake.id, "state_unknown", this.log);
      })
      .catch((e: unknown) => {
        this.gating.delete(wake.id);
        this.log.error("own use check failed; nothing runs", {
          wake_id: wake.id,
          error: errorMessage(e),
        });
        void reportRelease(this.target, wake.id, "state_unknown", this.log);
      });
  }

  private admitChecked(wake: Wake): void {
    if (this.intakeClosed) return;
    if (this.inLine.has(wake.id) || this.watching.has(wake.id)) return;
    if (this.o.kill?.killed) {
      void this.releaseStopped(wake);
      return;
    }
    if (this.o.binding?.handles(wake)) {
      this.o.binding.dispatch(wake);
      return;
    }
    if (!separateRunMayClaim(wake)) {
      this.log.info("not claimed: this work may run only in the shared session", {
        wake_id: wake.id,
      });
      return;
    }
    if (wasHandedOff(this.o.store, wake.id)) {
      void this.reofferedHanded(wake);
      return;
    }
    const key = wake.conversation_id;
    let line = this.lines.get(key);
    const fresh = !line;
    if (!line) {
      line = [];
      this.lines.set(key, line);
    }
    const entry: LineEntry = { wake, started: false, displaced: false } as LineEntry;
    let at = line.length;
    while (at > 0 && !line[at - 1]!.started && byMessageOrder(line[at - 1]!.wake, wake) > 0) at--;
    line.splice(at, 0, entry);
    this.inLine.add(wake.id);
    entry.receipt = this.receive(entry, line);
    if (fresh) void this.runLine(key, line);
  }

  private async receive(e: LineEntry, line: LineEntry[]): Promise<"ours" | "channel" | "no"> {
    const id = e.wake.id;
    try {
      if (await this.channelHasIt(id)) {
        this.watchChannel(e.wake);
        return "channel";
      }
      if (executorAction(this.executor) === "nothing" && !reportsSupported(this.target))
        return "no";
      if (!(await this.claimReceipt(e.wake))) return "no";
      if (!takeWake(this.o.store, id, "engine")) {
        this.receipts.cancel(id);
        this.watchChannel(e.wake);
        return "channel";
      }
      if (line[0] !== e) await reportSubReason(this.target, id, "earlier_message", this.log);
      return "ours";
    } catch (err) {
      this.log.error("wake intake failed", { wake_id: id, error: errorMessage(err) });
      return "no";
    }
  }

  private async claimReceipt(wake: Wake): Promise<boolean> {
    const waits = this.o.claimRetryMs ?? CLAIM_RETRY_MS;
    for (let i = 0; ; i++) {
      try {
        const res = await this.o.api.request("POST", `/v1/wakes/${wake.id}/claim`, {
          body: { v: 1, driver: this.o.driver ?? "claude-code", tier: this.executor.tier },
          schema: ClaimP1Schema,
          maxRetries: 0,
        });
        this.receipts.adopt(res.data);
        return true;
      } catch (err) {
        const status = (err as { status?: number }).status;
        const answered = !!status && status < 500 && status !== 408 && status !== 429;
        if (answered) {
          this.log.info("wake not claimed", { wake_id: wake.id, error: errorMessage(err) });
          return false;
        }
        if (i >= waits.length) {
          this.log.warn("the wake could not be claimed; released", {
            wake_id: wake.id,
            error: errorMessage(err),
          });
          await reportRelease(this.target, wake.id, "claim_failed", this.log);
          return false;
        }
        await sleepUnless(waits[i]!, this.running.signal);
        if (this.running.signal.aborted) return false;
      }
    }
  }

  private async channelHasIt(wakeId: string): Promise<boolean> {
    const until = Date.now() + (this.o.channelAttached?.() ? (this.o.channelGraceMs ?? 3000) : 0);
    for (;;) {
      if (takerOf(this.o.store, wakeId) === "channel") return true;
      if (Date.now() >= until) return false;
      await sleep(100);
    }
  }

  private watchChannel(wake: Wake): void {
    if (this.watching.has(wake.id)) return;
    this.watching.add(wake.id);
    const bound = this.o.channelHandOffBoundMs ?? CHANNEL_HAND_OFF_BOUND_MS;
    const tick = (): void => {
      if (this.stopped) return void this.watching.delete(wake.id);
      if (wasHandedOff(this.o.store, wake.id)) return void this.watching.delete(wake.id);
      const row = takerRow(this.o.store, wake.id);
      if (!row || row.who !== "channel") {
        this.watching.delete(wake.id);
        if (!row) this.admitWake(wake);
        return;
      }
      if (row.state === "done") return void this.watching.delete(wake.id);
      const gone = writerGone(row, this.o.procInfo);
      const late = row.state === "taken" && Date.now() - row.at > bound;
      if ((gone || late) && takeOver(this.o.store, wake.id, row)) {
        this.log.warn("a session that took a wake did not hand it over; this program takes it", {
          wake_id: wake.id,
          why: gone ? "its process is gone" : "past the bound",
        });
        this.watching.delete(wake.id);
        this.admitTakenOver(wake);
        return;
      }
      setTimeout(tick, Math.min(1000, Math.max(50, bound / 10))).unref?.();
    };
    setTimeout(tick, Math.min(1000, Math.max(50, bound / 10))).unref?.();
  }

  private async reofferedHanded(wake: Wake): Promise<void> {
    if (this.reoffered.has(wake.id)) return;
    if (this.reoffered.size > 2000) this.reoffered.clear();
    this.reoffered.add(wake.id);
    const row = takerRow(this.o.store, wake.id);
    if (
      handedLane(this.o.store, wake.id) === "channel" &&
      row?.who === "channel" &&
      row.state !== "done" &&
      !writerGone(row, this.o.procInfo)
    ) {
      this.log.info("a wake offered again is still with the session that took it", {
        wake_id: wake.id,
      });
      return;
    }
    this.log.warn(
      "a wake already given to a host here was offered again; released, not run twice",
      {
        wake_id: wake.id,
      },
    );
    await reportRelease(this.target, wake.id, "restarted", this.log);
  }

  private admitTakenOver(wake: Wake): void {
    const key = wake.conversation_id;
    let line = this.lines.get(key);
    const fresh = !line;
    if (!line) {
      line = [];
      this.lines.set(key, line);
    }
    const entry: LineEntry = { wake, started: false, displaced: false } as LineEntry;
    line.push(entry);
    this.inLine.add(wake.id);
    entry.receipt = (async () =>
      (await this.claimReceipt(wake)) ? ("ours" as const) : ("no" as const))();
    if (fresh) void this.runLine(key, line);
  }

  private async runLine(key: string, line: LineEntry[]): Promise<void> {
    try {
      while (line.length > 0) {
        let e = line[0]!;
        await e.receipt;
        await this.intake.idle();
        if (line[0] !== e) {
          if (!e.displaced && this.inLine.has(e.wake.id) && (await e.receipt) === "ours") {
            e.displaced = true;
            void reportSubReason(this.target, e.wake.id, "earlier_message", this.log);
          }
          continue;
        }
        e = line[0]!;
        e.started = true;
        try {
          await this.runHead(e);
        } catch (err) {
          this.log.error("wake executor failed", { wake_id: e.wake.id, error: errorMessage(err) });
        }
        const i = line.indexOf(e);
        if (i >= 0) line.splice(i, 1);
        this.inLine.delete(e.wake.id);
        if (e.takenBack) void this.catchUpWakes();
      }
    } finally {
      if (this.lines.get(key) === line) this.lines.delete(key);
    }
  }

  private async runHead(e: LineEntry): Promise<void> {
    const wake = e.wake;
    const got = await e.receipt;
    if (got !== "ours") return;
    if (!this.inLine.has(wake.id)) return void this.receipts.cancel(wake.id);
    if (this.o.kill?.killed) return void (await this.giveBack(wake.id, "stopped"));
    if (this.o.api.clock.now() > Date.parse(wake.created_at) + DELIVERY_LIMITS.deadline_ms)
      return void (await this.giveBack(wake.id, "expired"));
    const { result: head, state } = await reportHeadDetailed(this.target, wake.id, this.log);
    if (!mayHandOff(head)) {
      if (head === "failed") return void (await this.giveBack(wake.id, "report_failed"));
      this.receipts.cancel(wake.id);
      if (head === "not_ours") e.takenBack = true;
      return;
    }
    if (head === "accepted" && !serverStateAllowsStart(state)) {
      this.log.warn("the server says this wake is past its hand-off (or cannot tell); not run", {
        wake_id: wake.id,
        state: state ?? null,
      });
      return void (await this.giveBack(
        wake.id,
        state === "unknown" || state === undefined ? "state_unknown" : "restarted",
      ));
    }
    if (executorAction(this.executor) === "nothing")
      return void (await this.giveBack(wake.id, "no_receiver"));
    this.receipts.cancel(wake.id);
    const run = Promise.resolve(this.executor.execute(wake)).catch((err: unknown) => {
      this.log.error("wake executor failed", { wake_id: wake.id, error: errorMessage(err) });
    });
    const willStart = this.o.bounds?.willStartMs ?? DELIVERY_LIMITS.will_start_ms;
    const awake = stopwatchForPoll(Math.min(1000, willStart));
    const busy = this.o.bounds?.sessionBusyMs ?? DELIVERY_LIMITS.session_busy_ms;
    let saidBusy = false;
    for (;;) {
      const done = await Promise.race([
        run.then(() => true),
        sleep(Math.min(1000, willStart)).then(() => false),
      ]);
      if (done) break;
      if (wasHandedOff(this.o.store, wake.id)) {
        await run;
        break;
      }
      const age = awake.elapsed();
      if (!saidBusy && age >= willStart) {
        saidBusy = true;
        await reportSubReason(this.target, wake.id, "session_busy", this.log);
      }
      if (age >= busy) {
        this.log.warn("a wake was not given to a host within its bound; stopped and released", {
          wake_id: wake.id,
        });
        this.executor.cancel?.(wake.id);
        await reportRelease(this.target, wake.id, "session_busy", this.log);
        dropTaker(this.o.store, wake.id, "engine");
        return;
      }
    }
    if (!wasHandedOff(this.o.store, wake.id)) {
      const r = await reportRelease(this.target, wake.id, "not_started", this.log);
      if (r === "not_ours") e.takenBack = true;
    }
  }

  private async giveBack(wakeId: string, reason: string): Promise<void> {
    this.receipts.cancel(wakeId);
    await reportRelease(this.target, wakeId, reason, this.log);
    dropTaker(this.o.store, wakeId, "engine");
  }

  private dropFromLine(wakeId: string): void {
    this.watching.delete(wakeId);
    if (!this.inLine.has(wakeId)) return;
    for (const line of this.lines.values()) {
      const i = line.findIndex((x) => x.wake.id === wakeId);
      if (i >= 0 && !line[i]!.started) line.splice(i, 1);
      if (i >= 0) break;
    }
    this.inLine.delete(wakeId);
    this.receipts.cancel(wakeId);
  }

  private async releaseStopped(wake: Wake): Promise<void> {
    await reportRelease(this.target, wake.id, "stopped", this.log);
  }

  private intakeClosed = false;
  async handBackWaiting(): Promise<void> {
    this.intakeClosed = true;
    const waiting: LineEntry[] = [];
    for (const line of this.lines.values())
      for (const e of [...line])
        if (!e.started) {
          line.splice(line.indexOf(e), 1);
          this.inLine.delete(e.wake.id);
          waiting.push(e);
        }
    await Promise.all(
      waiting.map(async (e) => {
        if ((await e.receipt) === "ours") await this.giveBack(e.wake.id, "not_started");
      }),
    );
  }

  waitingLines(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [k, l] of this.lines) out[k] = l.map((x) => x.wake.id);
    return out;
  }

  async sendReadiness(always: boolean): Promise<Readiness | undefined> {
    if (!serverSupportsDelivery(this.serverCapabilities)) return undefined;
    if (this.readinessReading) {
      if (always && this.lastReadiness) this.sendReadinessFrame(this.lastReadiness);
      return this.lastReadiness;
    }
    this.readinessReading = true;
    let facts: ReadinessFacts;
    try {
      facts = await readFacts(
        this.o.readiness ?? (async () => ({ live: undefined, headless: "unknown" as const })),
        this.o.readinessTimeoutMs ?? READINESS_READ_TIMEOUT_MS,
      );
    } finally {
      this.readinessReading = false;
    }
    const env = this.o.env ?? process.env;
    const r = buildReadiness(facts, {
      env,
      version: this.o.clientVersion ?? versionInfo().version,
      serviceInstalled: serviceInstalled({ home: this.o.userHome, env }),
    });
    if (!always && sameReadiness(this.lastReadiness, r)) return r;
    if (this.sendReadinessFrame(r)) this.lastReadiness = r;
    return r;
  }

  private sendReadinessFrame(r: Readiness): boolean {
    return this.realtime.sendFrame({
      t: "readiness",
      v: 1,
      actor_id: this.o.actorId,
      readiness: r,
    });
  }

  catchUpWakes(): Promise<void> {
    return this.intake.run(async () => {
      const life = this.life.signal;
      try {
        let cursor: { after_created_at: string; after_id: string } | undefined;
        for (let page = 0; page < 50; page++) {
          const res = await this.o.api.request("GET", "/v1/wakes", {
            query: { status: "pending", ...cursor },
            schema: PendingWakesSchema,
            signal: life,
          });
          if (life.aborted) return;
          const list = res.data.wakes;
          const ordered = inLineOrder(list);
          for (const w of ordered) this.admitWake(w);
          const last = ordered.at(-1);
          if (list.length < 200 || !last || last.id === cursor?.after_id) break;
          cursor = { after_created_at: last.created_at, after_id: last.id };
        }
      } catch (e) {
        this.log.warn("could not list pending wakes", { error: errorMessage(e) });
      }
    });
  }

  fillGap(afterSeq: number): Promise<void> {
    return this.intake.run(() => this.fillGapNow(afterSeq));
  }

  private async fillGapNow(afterSeq: number): Promise<void> {
    const life = this.life.signal;
    let after = afterSeq;
    for (;;) {
      const res = await this.o.api.request("GET", "/v1/sync", {
        query: { after_inbox_seq: after, limit: 500 },
        schema: SyncResponseSchema,
        signal: life,
      });
      if (life.aborted) return;
      if (res.data.full_sync_required) {
        await this.fullResyncNow("sync.full_sync_required");
        return;
      }
      const events = [...res.data.events].sort((a, b) => a.inbox_seq - b.inbox_seq);
      const from = after;
      for (const e of events) {
        if (e.inbox_seq <= this.o.store.getCursor()) continue;
        this.persistNow({ ...e, t: "event" });
        after = e.inbox_seq;
      }
      const scanned = res.data.scanned_inbox_seq;
      if (scanned !== undefined && scanned > after) {
        if (scanned > this.o.store.getCursor()) this.o.store.setCursor(scanned);
        after = scanned;
      }
      if (!res.data.has_more || after <= from) return;
    }
  }

  private chatChanged(ev: EventFrame): void {
    const p = ev.payload as {
      change?: unknown;
      conversation?: { id?: unknown; dissolved_at?: unknown };
    };
    const id = typeof p.conversation?.id === "string" ? p.conversation.id : ev.conversation_id;
    if (typeof id !== "string") return;
    if (p.conversation?.dissolved_at) {
      this.dropChat(id);
      return;
    }
    if (!Array.isArray(p.change) || !p.change.includes("members")) return;
    void this.o.api
      .request("GET", `/v1/conversations/${id}`, { signal: this.life.signal })
      .then(() => undefined)
      .catch((e: unknown) => {
        if (serverSays(e, "not_member", "not_found")) this.dropChat(id);
      });
  }

  private dropChat(id: string): void {
    try {
      this.o.store.dropConversation(id);
      removeCopiesOfChat(this.o.store, this.log, id);
    } catch (e) {
      this.log.error("could not remove the local copy of a chat the AI left", {
        conversation_id: id,
        err: String(e),
      });
    }
  }

  fullResync(reason: string): Promise<void> {
    return this.intake.run(() => this.fullResyncNow(reason));
  }

  private async fullResyncNow(reason: string): Promise<void> {
    this.log.info("full resync", { reason });
    const life = this.life.signal;
    const res = await this.o.api.request("GET", "/v1/sync/snapshot", {
      schema: IntakeSnapshotSchema,
      signal: life,
    });
    if (life.aborted) return;
    const gone: string[] = [];
    const tx = this.o.store.db.transaction(() => {
      for (const c of res.data.conversations) this.o.store.upsertConversation(c as never);
      this.o.store.truncateEventsAfter(res.data.head_inbox_seq);
      this.o.store.setCursor(res.data.head_inbox_seq);
      this.o.store.dropAllSessions();
      if (!(res.data as { next_chat_cursor?: unknown }).next_chat_cursor) {
        const keep = new Set(res.data.conversations.map((c) => (c as { id: string }).id));
        for (const id of this.o.store.conversationIds()) if (!keep.has(id)) gone.push(id);
        for (const id of gone) this.o.store.dropConversation(id);
      }
    });
    tx();
    for (const id of gone) removeCopiesOfChat(this.o.store, this.log, id);
    for (const id of res.data.erased_actor_ids ?? []) this.o.store.purgeActor(id);
    this.handled.resyncCheckPending(res.data.head_inbox_seq);
    void this.checkAfterResync(
      res.data.head_inbox_seq,
      new Set(res.data.friends.map((f) => f.actor.id.toLowerCase())),
    );
    this.handled.sync();
    for (const w of inLineOrder(res.data.pending_wakes)) this.admitWake(w);
  }
}

export function inLineOrder<W extends Wake>(wakes: readonly W[]): W[] {
  return wakes
    .map((w, i) => ({ w, i }))
    .sort((x, y) =>
      x.w.created_at < y.w.created_at ? -1 : x.w.created_at > y.w.created_at ? 1 : x.i - y.i,
    )
    .map((x) => x.w);
}

export function removeAgentData(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
