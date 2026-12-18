// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { IdPins } from "../session-bind/id-pins.js";
import { identityReport } from "../session-bind/id-gate.js";
import { serverSays } from "../api/errors.js";
import { OWNER_UNKNOWN_NOTICE, ownerCardHints, pinnedOwner } from "../core/owner-pin.js";
import {
  AI_LINK_CAPABILITY,
  AUDIENCE_CAPABILITY,
  AudienceStopEventSchema,
  AudienceWaitingResponseSchema,
  GRANTS_CAPABILITY,
  GrantRequestCanceledPayloadSchema,
  GrantRequestEventPayloadSchema,
  TASK_LIMITS,
  compareLevels,
  GRANT_LEVELS,
  type GrantIndexReport,
  type GrantLevel,
  type GrantRequestResult,
  type GrantWindowFailure,
} from "@baoboo/protocol";
import fs from "node:fs";
import path from "node:path";
import type { DeviceKey } from "../core/keys.js";
import { withFileLockAsync } from "../core/lock.js";
import type { Logger } from "../core/logger.js";
import { nullLogger } from "../core/logger.js";
import { errorMessage } from "../core/util.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import type { BindingRecord } from "../session-bind/bind-store.js";
import {
  ApprovalWindows,
  approveProposal,
  isNotShownReason,
  REQUEST_ENDED_REASON,
  CALLER_REFUSED_NOTICE,
  CALLER_REFUSED_REASON,
  handleGrantRequestCanceled,
  type ApprovalChannel,
} from "../session-bind/grants-approve.js";
import {
  AudienceMemory,
  askStopsReport,
  audiencesInForce,
  FRIENDS_SCOPE,
  friendsRowInForce,
  groupOpen,
  linkReportFields,
} from "../session-bind/grants-audience.js";
import { stopIsOfEarlierShare } from "../session-bind/grants-eval.js";
import { readHandledSeq } from "../core/store.js";
import type { CardHints } from "../session-bind/grants-content.js";
import {
  ProposalError,
  proposeAddAtAsk,
  proposeAudiences,
  proposeChange,
  proposeOwnerDevice,
  type Installation,
  type Person,
} from "../session-bind/grants-propose.js";
import type { GrantStore } from "../session-bind/grants-store.js";
import { recordIndexReport, type StopsSent } from "../session-bind/index-report-status.js";
import {
  ASK_STOPS_CAPABILITY,
  ASK_RULE_SERVER_CAPABILITY,
  ASK_RULE_VERSION,
  ASK_ID_REPORT_CAPABILITY,
  askRuleOn,
  PERSON_CUT_EVENT,
  PersonCutPayloadSchema,
} from "../ask-rule/index.js";
import { askRunConfined } from "./ask-claude.js";
import {
  codriveSupport,
  hostLevelsFor,
  levelOffered,
  type CodriveMeasurement,
  type HostName,
  type LevelGateSource,
} from "./admission.js";

const HOUR = 3_600_000;
const AUDIENCE_SYNC_MS = 5 * 60_000;
const K_DECLINED = (id: string): string => `tasks.approvals.declined.${id}`;

export interface ApprovalsOptions {
  rt: AgentRuntime;
  grants: () => GrantStore | undefined;
  binding: () => BindingRecord | undefined;
  deviceKey: DeviceKey;
  windowsFile: string;
  deviceId: string;
  keyDir: string;
  channel: () => ApprovalChannel | undefined;
  declared: readonly string[];
  ownerId: () => string | undefined;
  pairedOwner?: () => import("../core/config.js").AgentConfig["owner"];
  pairedAiName?: () => string | undefined;
  hostVersion?: () => Promise<string | undefined>;
  askSupported?: () => Promise<boolean>;
  askChecking?: () => Promise<boolean>;
  pendingChanges?: () => Array<{
    task_id: string;
    conversation_id: string;
    grantee_id: string;
    files_changed: number;
    created_at: string;
  }>;
  levels?: Pick<LevelGateSource, "current">;
  askForFriends?: boolean;
  codriveMeasured?: readonly CodriveMeasurement[];
  platform?: NodeJS.Platform;
  now?: () => number;
  log?: Logger;
  terminalNotice?: (text: string) => void;
  tellOwner?: (line: string) => void;
  batchCollectMs?: number;
  env?: NodeJS.ProcessEnv;
  claims?: (
    b: BindingRecord,
  ) => "yes" | "no" | "unavailable" | Promise<"yes" | "no" | "unavailable">;
}

export type WindowOutcome =
  | "allowed"
  | "declined"
  | "failed"
  | "not_opened"
  | "unanswered"
  | "busy"
  | "ended";
type ShowOutcome = Exclude<WindowOutcome, "not_opened"> | GrantWindowFailure;
const toResult = (out: ShowOutcome): GrantRequestResult =>
  out === "allowed"
    ? "applied"
    : out === "busy"
      ? "busy"
      : out === "unanswered" || out === "ended"
        ? "expired"
        : out === "failed"
          ? "window_unavailable"
          : out;
const REOPEN_AFTER_MS = 5 * 60_000;
export const WAITING_MANY_LINE = "Open Baoboo to see which AIs need your approval.";
export const ENDED_LINE =
  "Too late: that question had already closed, so your Allow was not saved. Ask again if you still want it.";

const REVOKE_TRIES = 3;
const REVOKE_PAUSE_MS = 200;
const K_OPEN_REVOKES = "tasks.approvals.open_revokes";
export const removalRequestKey = (requestId: string): string =>
  `removefix1.request.${requestId.toLowerCase()}`;
export function readSeqs(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is number => Number.isSafeInteger(x)) : [];
  } catch {
    return [];
  }
}
const K_OPEN_CUTS = "tasks.approvals.open_cuts";
interface OpenCut {
  actor: string;
  cut_gen: number;
  at: number;
  ids?: string[];
}
const RETRYING = new Set<string>();
type PlainRequest = {
  request_id: string;
  grantee_id: string;
  requested_by: "owner" | "friend";
  request: { action: string } & Record<string, unknown>;
};
function isPlainFirstAsk(p: PlainRequest): boolean {
  const r = p.request;
  return (
    p.requested_by === "owner" &&
    r.action === "set" &&
    (r.level === undefined || r.level === "ask") &&
    r.conversation_id === undefined &&
    r.budget === undefined &&
    r.expires_at === undefined
  );
}
const K_OPEN_STOPS = "tasks.approvals.open_stops";
interface OpenRevoke {
  request_id: string;
  grantee: string;
  scope?: string;
  ran_at: number;
  grant_ids?: string[];
}
function uuidv7Ms(id: string): number | undefined {
  const h = id.toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(h))
    return undefined;
  return parseInt(h.replace(/-/g, "").slice(0, 12), 16);
}

export class Approvals {
  readonly windows = new ApprovalWindows();
  private readOpened(): number[] {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(this.o.windowsFile, "utf8"));
      return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT"
        ? []
        : Array(TASK_LIMITS.approval_windows_per_hour).fill(this.now());
    }
  }
  private async takeWindowSlot(): Promise<number | false> {
    try {
      fs.mkdirSync(path.dirname(this.o.windowsFile), { recursive: true });
      return await withFileLockAsync(`${this.o.windowsFile}.lock`, () => {
        const t = this.now();
        const cur = this.readOpened().filter((x) => t - x < HOUR);
        if (cur.length >= TASK_LIMITS.approval_windows_per_hour) return false;
        const tmp = `${this.o.windowsFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify([...cur, t]));
        fs.renameSync(tmp, this.o.windowsFile);
        return t;
      });
    } catch (e) {
      this.log.warn("approval window count not available", { error: errorMessage(e) });
      return false;
    }
  }
  private async giveBackSlot(t: number): Promise<void> {
    try {
      await withFileLockAsync(`${this.o.windowsFile}.lock`, () => {
        const cur = this.readOpened();
        const i = cur.indexOf(t);
        if (i < 0) return;
        cur.splice(i, 1);
        const tmp = `${this.o.windowsFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(cur));
        fs.renameSync(tmp, this.o.windowsFile);
      });
    } catch (e) {
      this.log.warn("approval window place not given back", { error: errorMessage(e) });
    }
  }
  private tellOwnerLine(line: string): void {
    try {
      (
        this.o.tellOwner ??
        ((l) => (this.o.terminalNotice ?? ((x) => void process.stderr.write(x)))(`${l}\n`))
      )(line);
    } catch {
    }
  }
  private readonly toldWaiting = new Map<string, number>();
  private tellWaiting(...ids: string[]): void {
    const t = this.now();
    const due = ids.filter((id) => {
      const last = this.toldWaiting.get(id);
      return last === undefined || t - last >= 10 * 60_000;
    });
    if (due.length === 0) return;
    for (const id of due) this.toldWaiting.set(id, t);
    try {
      (
        this.o.tellOwner ??
        ((l) => (this.o.terminalNotice ?? ((x) => void process.stderr.write(x)))(`${l}\n`))
      )(WAITING_MANY_LINE);
    } catch {
    }
  }
  private declinedAtOf(id: string): number | undefined {
    const v = Number(this.o.rt.store.getKv(K_DECLINED(id)));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  }
  private readonly asking = new Set<string>();
  private readonly unansweredAt = new Map<string, number>();
  mayReopen(senderId: string): boolean {
    const id = senderId.toLowerCase();
    const at = this.unansweredAt.get(id);
    if (at === undefined || this.asking.has(id)) return false;
    const d = this.declinedAtOf(id);
    if (d !== undefined && this.now() - d < TASK_LIMITS.declined_ms) return false;
    return this.now() - at >= REOPEN_AFTER_MS;
  }
  private audienceSyncedAt = 0;
  private audienceQueued = false;
  private audienceOwed = false;
  private reportedMark: string | undefined;
  private lastUnticked: string[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private readonly log: Logger;
  private callerRefusedTold = false;
  private readonly now: () => number;

  constructor(private readonly o: ApprovalsOptions) {
    this.log = o.log ?? nullLogger;
    this.now = o.now ?? Date.now;
  }

  private async askOk(): Promise<boolean> {
    try {
      return (await this.o.askSupported?.()) ?? false;
    } catch {
      return false;
    }
  }

  private async askStillChecking(): Promise<boolean> {
    try {
      return (await this.o.askChecking?.()) ?? false;
    } catch {
      return false;
    }
  }

  private async codriveLevel(): Promise<ReturnType<typeof codriveSupport>> {
    const b = this.o.binding();
    if (!b) return { state: "unsupported" };
    const host: HostName =
      b.host === "codex" ? "codex" : b.host === "claude-desktop" ? "claude-desktop" : "claude-code";
    let v: string | undefined;
    try {
      v = await this.o.hostVersion?.();
    } catch {
      v = undefined;
    }
    return codriveSupport(host, this.o.platform ?? process.platform, v, this.o.codriveMeasured);
  }

  declinedRecently(actorId: string): boolean {
    const d = this.declinedAtOf(actorId.toLowerCase());
    return d !== undefined && this.now() - d < TASK_LIMITS.declined_ms;
  }
  waitingFor(actorId: string): boolean {
    return this.asking.has(actorId.toLowerCase());
  }

  private get audienceMemory(): AudienceMemory {
    return new AudienceMemory(this.o.rt.store, this.now);
  }

  private audienceOn(): boolean {
    return (
      this.o.declared.includes(AUDIENCE_CAPABILITY) &&
      (this.o.rt.serverHas?.(AUDIENCE_CAPABILITY) ?? false)
    );
  }

  friendsRowActive(): boolean {
    const store = this.o.grants();
    return !!store && friendsRowInForce(store.read());
  }

  async syncAudience(why: string, force = true): Promise<void> {
    if (!force && !this.audienceOwed && this.now() - this.audienceSyncedAt < AUDIENCE_SYNC_MS)
      return;
    this.audienceSyncedAt = this.now();
    if (!this.audienceOn()) return;
    if (this.audienceQueued) return;
    this.audienceQueued = true;
    await this.serial(() => {
      this.audienceQueued = false;
      return this.audienceWindows();
    }).catch((e) => this.log.warn("audience windows not opened", { why, error: errorMessage(e) }));
  }

  async levelsChanged(): Promise<void> {
    const owed = this.audienceOwed;
    await Promise.all([this.reportIndex(), owed ? this.syncAudience("ask checked") : undefined]);
  }

  async reportIfChanged(): Promise<void> {
    await this.retryCuts().catch((e) =>
      this.log.warn("cuts still to apply: not tried", { error: errorMessage(e) }),
    );
    await this.serial(() => this.retryOpenRevokes()).catch((e) =>
      this.log.warn("removals still to apply: not tried", { error: errorMessage(e) }),
    );
    const store = this.o.grants();
    if (!store || !this.audienceOn()) return;
    const v = store.read();
    if (v.state !== "ok" || !v.document) return;
    const mark = `${v.document.epoch}:${v.log_seq}`;
    if (mark === this.reportedMark) return;
    this.reportedMark = mark;
    await this.reportIndex();
  }

  private async audienceWindows(): Promise<void> {
    this.audienceOwed = false;
    const store = this.o.grants();
    const b = this.o.binding();
    if (!store || !b?.confirmed || b.stopped) return;
    if (b.host === "codex") return;
    const memory = this.audienceMemory;
    if (memory.onlyConfirmed(b.nativeSessionId)) return;
    if (!(await this.askOk())) {
      this.audienceOwed = await this.askStillChecking();
      return;
    }
    if (!friendsRowInForce(store.read()) && !memory.declinedRecently(FRIENDS_SCOPE)) {
      const out = await this.show(
        undefined,
        (inst) => proposeAudiences(store.read(), inst, { friends: true }),
        undefined,
      );
      if (out === "declined") memory.notNow(FRIENDS_SCOPE);
    }
    if (askRuleOn(this.o.env ?? process.env, this.o.rt.serverHas)) return;
    const r = await this.o.rt.api.request(
      "GET",
      `/v1/agents/${this.o.rt.actorId}/audiences/waiting`,
      {
        maxRetries: 0,
      },
    );
    const waiting = AudienceWaitingResponseSchema.safeParse(r.data);
    if (!waiting.success) return;
    const groups = memory.pick(waiting.data.groups, (id) => groupOpen(store.read(), id));
    if (groups.length === 0) return;
    const asked = store.read();
    let names: Map<string, string> | undefined;
    const out = await this.show(
      undefined,
      (inst) => {
        const p = proposeAudiences(asked, inst, { groups });
        names = new Map(
          (p?.next.audiences ?? []).flatMap((a) =>
            a.kind === "group" ? [[a.audience_id, a.conversation_id] as const] : [],
          ),
        );
        return p;
      },
      undefined,
    );
    if (out === "declined") for (const g of groups) memory.notNow(g.conversation_id);
    if (out === "allowed")
      for (const id of this.lastUnticked) {
        const conv = names?.get(id);
        if (conv) memory.notNow(conv);
      }
  }

  private async stopAudience(audienceId: string): Promise<void> {
    if ((await this.stopNow(audienceId)) === "done") return;
    this.log.error("a Stop was NOT applied: it is tried again", { audience_id: audienceId });
    this.saveOpenStops([...new Set([...this.openStops(), audienceId])]);
  }

  private async stopNow(audienceId: string): Promise<"done" | "failed"> {
    const store = this.o.grants();
    if (!store) return "done";
    let out: "failed" | { row?: ReturnType<typeof audiencesInForce>[number] } = "failed";
    try {
      out = await store.whenLocked(() => {
        const view = store.read();
        if (view.state !== "ok") return "failed" as const;
        const row = audiencesInForce(view).find((r) => r.audience_id === audienceId);
        if (!row) return {};
        const done = store.narrow(
          this.o.deviceKey,
          { kind: "audience_off", audience_id: audienceId },
          { via: "audience_stop" },
        );
        if (!done.ok) {
          this.log.warn("audience row not stopped", { reason: done.reason });
          return "failed" as const;
        }
        return { row };
      });
    } catch (e) {
      this.log.warn("audience row not stopped", { error: errorMessage(e) });
    }
    if (out === "failed") return "failed";
    const { row } = out;
    if (!row) return "done";
    if (row.kind === "group") this.audienceMemory.stopped(row.conversation_id);
    else this.audienceMemory.notNow(FRIENDS_SCOPE);
    await this.reportIndex();
    return "done";
  }

  private openStops(): string[] {
    try {
      const v: unknown = JSON.parse(this.o.rt.store.getKv(K_OPEN_STOPS) ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      this.log.error("the list of Stops still to apply could not be read");
      return [];
    }
  }
  private saveOpenStops(list: string[]): void {
    this.o.rt.store.setKv(K_OPEN_STOPS, JSON.stringify(list));
  }

  async onEvent(type: string, payload: unknown): Promise<void> {
    if (type === PERSON_CUT_EVENT) return void (await this.personCut(payload));
    if (type === "audience.waiting") return void (await this.syncAudience("event"));
    if (type === "audience.stop") {
      const p = AudienceStopEventSchema.safeParse(payload);
      if (p.success) await this.stopAudience(p.data.audience_id.toLowerCase());
      return;
    }
    if (type === "grant.request.canceled") {
      const c = GrantRequestCanceledPayloadSchema.safeParse(payload);
      if (c.success)
        this.saveOpenRevokes(
          this.openRevokes().filter((x) => x.request_id !== c.data.request_id.toLowerCase()),
        );
      const r = handleGrantRequestCanceled(payload, this.windows, this.o.declared);
      this.log.info("grant request canceled", { closed: r.closed, why: r.why });
      return;
    }
    if (type !== "grant.request") return;
    if (!this.o.declared.includes(GRANTS_CAPABILITY)) return;
    const p = GrantRequestEventPayloadSchema.safeParse(payload);
    if (!p.success)
      return void this.log.warn("grant request ignored: malformed", {
        at: p.error.issues.map((i) => i.path.join(".")).join(","),
      });
    const queuedAt = this.now();
    const plain = isPlainFirstAsk(p.data);
    if (plain) this.plainQueue.set(p.data.request_id, { data: p.data, queuedAt });
    await this.serial(async () => {
      if (plain) {
        if (!this.plainQueue.has(p.data.request_id)) return;
        await new Promise<void>((r) => setTimeout(r, this.o.batchCollectMs ?? 400));
        const batch = [...this.plainQueue.values()].slice(0, TASK_LIMITS.approval_batch_max);
        for (const b of batch) this.plainQueue.delete(b.data.request_id);
        if (batch.length > 1) return this.onBatch(batch);
        if (batch.length === 1) {
          const only = batch[0]!;
          if (this.cutSince(only.data.grantee_id, only.queuedAt))
            return void (await this.postResult(only.data.request_id, "declined"));
          return this.onRequest(only.data);
        }
        return;
      }
      if (this.cutSince(p.data.grantee_id, queuedAt))
        return void (await this.postResult(p.data.request_id, "declined"));
      return this.onRequest(p.data);
    });
  }

  private readonly plainQueue = new Map<string, { data: PlainRequest; queuedAt: number }>();

  private async onBatch(batch: Array<{ data: PlainRequest; queuedAt: number }>): Promise<void> {
    const store = this.o.grants();
    const result = (b: { data: PlainRequest }, state: Parameters<Approvals["postResult"]>[1]) =>
      this.postResult(b.data.request_id, state);
    if (!store) {
      for (const b of batch) await result(b, "unsupported");
      return;
    }
    if (!(await this.askOk())) {
      for (const b of batch) await result(b, "unsupported");
      return;
    }
    const people: Person[] = [];
    const owners: Array<{ id: string; b: (typeof batch)[number] }> = [];
    for (const b of batch) {
      const id = b.data.grantee_id.toLowerCase();
      if (this.cutSince(id, b.queuedAt)) {
        await result(b, "declined");
        continue;
      }
      const v = store.read();
      const has =
        v.state === "ok" &&
        !v.effective?.stopped &&
        v.effective!.grants.some((g) => g.grantee === id && g.conversation_id === undefined);
      if (has) {
        await this.onRequest(b.data);
        continue;
      }
      const person = await this.person(id);
      if (typeof person === "string") {
        await result(b, person);
        continue;
      }
      people.push(person);
      owners.push({ id, b });
    }
    if (people.length === 0) return;
    const out = await this.show(
      people,
      (inst) => proposeAddAtAsk(store.read(), inst, people),
      undefined,
    );
    if (out === "busy") this.tellWaiting(...people.map((x) => x.actor_id));
    const view = store.read();
    for (const { id, b } of owners) {
      const has =
        view.state === "ok" && view.effective?.grants.some((g) => g.grantee === id) === true;
      await result(
        b,
        out === "allowed"
          ? has
            ? "applied"
            : "declined"
          : toResult(out),
      );
    }
  }

  private readonly cutAt = new Map<string, number>();
  private readonly personWindows = new Map<string, AbortController>();

  private async personCut(payload: unknown): Promise<void> {
    if (!askRuleOn(this.o.env ?? process.env, this.o.rt.serverHas)) return;
    const p = PersonCutPayloadSchema.safeParse(payload);
    if (!p.success) return void this.log.warn("a cut was ignored: malformed", {});
    const id = p.data.actor_id.toLowerCase();
    this.cutAt.set(id, this.now());
    this.personWindows.get(id)?.abort();
    this.personWindows.delete(id);
    this.asking.delete(id);
    this.keepCut({ actor: id, cut_gen: p.data.cut_gen, at: this.cutTime(id), ...this.heldBy(id) });
    await this.retryCuts();
  }

  private cutTime(actor: string): number {
    let at = this.now();
    try {
      for (const g of this.o.grants()?.read().document?.grants ?? [])
        if (g.grantee === actor) at = Math.max(at, uuidv7Ms(g.grant_id) ?? 0);
    } catch {
    }
    return at;
  }

  private heldBy(actor: string): { ids?: string[] } {
    try {
      const v = this.o.grants()?.read();
      if (!v || v.state === "missing") return { ids: [] };
      if (v.state !== "ok" || !v.document) return {};
      return { ids: v.document.grants.filter((g) => g.grantee === actor).map((g) => g.grant_id) };
    } catch {
      return {};
    }
  }

  private openCuts(): OpenCut[] {
    try {
      const v: unknown = JSON.parse(this.o.rt.store.getKv(K_OPEN_CUTS) ?? "[]");
      return Array.isArray(v)
        ? v.filter(
            (x): x is OpenCut =>
              !!x &&
              typeof x.actor === "string" &&
              Number.isSafeInteger(x.cut_gen) &&
              typeof x.at === "number" &&
              (x.ids === undefined ||
                (Array.isArray(x.ids) && x.ids.every((i: unknown) => typeof i === "string"))),
          )
        : [];
    } catch {
      this.log.error("the list of cuts still to apply could not be read");
      return [];
    }
  }
  private saveOpenCuts(list: OpenCut[]): void {
    this.o.rt.store.setKv(K_OPEN_CUTS, JSON.stringify(list));
  }
  private keepCut(c: OpenCut): void {
    const list = this.openCuts();
    const had = list.find((x) => x.actor === c.actor);
    if (had && had.cut_gen > c.cut_gen) return;
    const ids = c.ids ? [...new Set([...c.ids, ...(had?.ids ?? [])])] : undefined;
    this.saveOpenCuts([
      ...list.filter((x) => x.actor !== c.actor),
      { actor: c.actor, cut_gen: c.cut_gen, at: c.at, ...(ids ? { ids } : {}) },
    ]);
  }

  async retryCuts(): Promise<void> {
    const list = this.openCuts();
    if (!list.length) return;
    const store = this.o.grants();
    let revoked = 0;
    for (const c of list) {
      let done = false;
      if (!store)
        done = true;
      else
        try {
          done = await store.whenLocked(() => {
            const v = store.read();
            if (v.state === "missing") return true;
            if (v.state !== "ok" || !v.document) return false;
            const ours = (id: string): boolean => {
              if (c.ids) return c.ids.includes(id);
              const t = uuidv7Ms(id);
              return t === undefined || t <= c.at;
            };
            const gone = new Set(
              (v.log?.body.entries ?? [])
                .filter((e) => e.kind === "revoke" && e.seq > v.document!.folded_rev_seq)
                .map((e) => (e as { grant_id: string }).grant_id),
            );
            const mine = (
              v.effective?.stopped
                ? v.document.grants.filter((g) => !gone.has(g.grant_id))
                : (v.effective?.grants ?? [])
            ).filter((g) => g.grantee === c.actor && ours(g.grant_id));
            let all = true;
            for (const g of mine)
              if (
                store.narrow(
                  this.o.deviceKey,
                  { kind: "revoke", grant_id: g.grant_id },
                  { via: "person_cut", cut_gen: c.cut_gen },
                ).ok
              )
                revoked++;
              else all = false;
            return all;
          });
        } catch (err) {
          this.log.warn("a cut person's levels could not be revoked here", {
            error: errorMessage(err),
          });
        }
      if (done)
        this.saveOpenCuts(
          this.openCuts().filter(
            (x) => !(x.actor === c.actor && x.cut_gen === c.cut_gen && x.at === c.at),
          ),
        );
    }
    if (revoked > 0) {
      this.log.info("a person was cut off this AI", { revoked });
      void this.reportIndex();
    }
  }

  private cutSince(id: string, since: number): boolean {
    const t = this.cutAt.get(id.toLowerCase());
    return t !== undefined && t >= since;
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.queue.then(f, f);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async installation(ownerId: string): Promise<Installation | GrantWindowFailure> {
    const b = this.o.binding();
    if (!b?.confirmed) return "window_owner_unconfirmed";
    if (b.stopped || !/^[\x21-\x7e]{1,200}$/.test(b.nativeSessionId)) return "window_unavailable";
    const claim = this.o.claims ? await this.o.claims(b) : "yes";
    if (claim === "no") return "window_session_taken";
    if (claim !== "yes") return "window_unavailable";
    return {
      ai_id: this.o.rt.actorId,
      device_id: this.o.deviceId,
      owner_id: ownerId,
      source: { host: b.host, native_session_id: b.nativeSessionId, project_dir: b.workdir },
      project_dir: b.workdir,
    };
  }

  private async me(ownerId: string): Promise<{ hints: CardHints; ownerId?: string }> {
    try {
      const r = await this.o.rt.api.request("GET", "/v1/me", { maxRetries: 0 });
      const d = r.data as {
        owner?: { id?: string; handle?: string; display_name?: string };
      };
      const aiName = this.o.pairedAiName?.();
      return {
        hints: {
          ...(aiName ? { ai_name: aiName } : {}),
          ...ownerCardHints(ownerId, this.o.pairedOwner?.(), d.owner),
        },
        ...(d.owner?.id ? { ownerId: d.owner.id.toLowerCase() } : {}),
      };
    } catch {
      const aiName = this.o.pairedAiName?.();
      return {
        hints: {
          ...(aiName ? { ai_name: aiName } : {}),
          ...ownerCardHints(ownerId, this.o.pairedOwner?.(), undefined),
        },
      };
    }
  }

  private async person(actorId: string): Promise<Person | GrantWindowFailure> {
    try {
      const r = await this.o.rt.api.request("GET", `/v1/actors/${encodeURIComponent(actorId)}`, {
        maxRetries: 0,
      });
      const a =
        (r.data as { actor?: { id?: string; handle?: string; display_name?: string } }).actor ??
        (r.data as { id?: string; handle?: string; display_name?: string });
      if (!a?.handle || !/^[1-9][0-9]{7,11}$/.test(a.handle)) return "window_unavailable";
      const pin = new IdPins(this.o.keyDir).see([{ actorId, handle: a.handle }])[0]!;
      if (!pin.ok) {
        this.o.log?.warn(
          "a Baoboo ID does not match the account this computer saw it with (or the record cannot be read); no window",
          { actor: actorId, why: pin.why },
        );
        return pin.why === "pins_unreadable" ? "window_unavailable" : "window_id_mismatch";
      }
      return { actor_id: actorId.toLowerCase(), baoboo_id: a.handle, name: a.display_name ?? "" };
    } catch {
      return "window_unavailable";
    }
  }

  private async show(
    person: Person | Person[] | undefined,
    make: (inst: Installation) => ReturnType<typeof proposeAddAtAsk>,
    requestId: string | undefined,
    channel = this.o.channel(),
  ): Promise<ShowOutcome> {
    const store = this.o.grants();
    if (!channel) return "window_no_helper";
    if (!store) return "window_unavailable";
    const recorded = this.o.ownerId() ?? store.read().top?.owner_id;
    const pinned = pinnedOwner(this.o.rt.store);
    if (recorded && pinned && recorded.toLowerCase() !== pinned) return "window_id_mismatch";
    const ownerId = recorded ?? pinned;
    if (!ownerId) {
      this.log.warn(OWNER_UNKNOWN_NOTICE, {});
      return "window_owner_unconfirmed";
    }
    const me = await this.me(ownerId);
    void me.ownerId;
    const inst = await this.installation(ownerId);
    if (typeof inst === "string") return inst;
    let proposal: ReturnType<typeof proposeAddAtAsk>;
    try {
      proposal = make(inst);
    } catch (e) {
      if (e instanceof ProposalError) return "failed";
      throw e;
    }
    if (!proposal) return "window_unavailable";
    const slot = await this.takeWindowSlot();
    if (slot === false) {
      this.log.info("approval window not opened: six windows this hour on this computer already");
      return "busy";
    }
    let slotBack = false;
    const giveBack = (): void => {
      if (slotBack) return;
      slotBack = true;
      void this.giveBackSlot(slot);
    };
    const w = requestId ? this.windows.open(requestId) : undefined;
    const people = Array.isArray(person) ? person : person ? [person] : [];
    for (const x of people) this.asking.add(x.actor_id);
    const cut = people.length > 0 ? new AbortController() : undefined;
    if (cut) for (const x of people) this.personWindows.set(x.actor_id, cut);
    const signal = w && cut ? AbortSignal.any([w.signal, cut.signal]) : (w?.signal ?? cut?.signal);
    this.lastUnticked = [];
    try {
      const r = await approveProposal({
        store,
        proposal,
        channel,
        deviceKey: this.o.deviceKey,
        keyDir: this.o.keyDir,
        hints: me.hints,
        meta: { via: requestId ? "grant_request" : "first_message" },
        ...(signal ? { signal } : {}),
        onNotShown: giveBack,
      });
      this.log.info("approval window answered", { result: r.result });
      if (r.result === "failed" && isNotShownReason(r.reason)) giveBack();
      if (r.result === "failed" && r.reason === REQUEST_ENDED_REASON) {
        this.tellOwnerLine(ENDED_LINE);
        return "ended";
      }
      if (r.result === "failed" && r.reason === CALLER_REFUSED_REASON && !this.callerRefusedTold) {
        this.callerRefusedTold = true;
        this.log.warn(CALLER_REFUSED_NOTICE, {});
        try {
          (this.o.terminalNotice ?? ((t) => void process.stderr.write(t)))(
            `${CALLER_REFUSED_NOTICE}\n`,
          );
        } catch {
        }
      }
      if (r.result === "allowed") {
        this.lastUnticked = r.unticked ?? [];
        void this.reportIndex();
      }
      return r.result === "declined" && r.unanswered ? "unanswered" : r.result;
    } finally {
      w?.release();
      for (const x of people) {
        this.asking.delete(x.actor_id);
        if (this.personWindows.get(x.actor_id) === cut) this.personWindows.delete(x.actor_id);
      }
    }
  }

  private async postResult(
    requestId: string,
    state: GrantRequestResult,
  ): Promise<"ok" | "gone" | "failed"> {
    try {
      await this.o.rt.api.request(
        "POST",
        `/v1/agents/${this.o.rt.actorId}/grant-requests/${requestId}/result`,
        { body: { v: 1, state }, maxRetries: 1 },
      );
      return "ok";
    } catch (e) {
      if ((e as { status?: number }).status === 404) return "gone";
      if (state.startsWith("window_") && serverSays(e, "validation_failed"))
        return this.postResult(requestId, "unsupported");
      this.log.warn("grant request result not reported", { error: errorMessage(e) });
      return "failed";
    }
  }

  private async revokeNow(
    store: GrantStore,
    o: OpenRevoke,
    tries: number,
    seen?: Set<string>,
  ): Promise<"done" | "failed"> {
    const ids = o.grant_ids ? new Set(o.grant_ids) : undefined;
    const ours = (grantId: string): boolean => {
      if (o.ran_at === 0) return true;
      if (ids) return ids.has(grantId);
      const t = uuidv7Ms(grantId);
      return t === undefined || t <= o.ran_at;
    };
    const removeAll = (): "done" | "failed" => {
      const view = store.read();
      if (view.state !== "ok") return "failed";
      if (view.effective?.stopped) return "done";
      const theirs = (v: typeof view) =>
        (v.state === "ok" && !v.effective?.stopped ? v.effective!.grants : []).filter(
          (g) =>
            g.grantee === o.grantee &&
            (o.scope === undefined || g.conversation_id === o.scope) &&
            ours(g.grant_id),
        );
      for (const g of theirs(view)) seen?.add(g.grant_id);
      const ids = new Set(theirs(view).map((g) => g.grant_id));
      for (const g of theirs(view))
        store.narrow(
          this.o.deviceKey,
          { kind: "revoke", grant_id: g.grant_id },
          { via: "grant_request" },
        );
      const after = store.read();
      if (o.scope === undefined && after.state === "ok") {
        const wrote = (after.log?.body.entries ?? [])
          .filter(
            (e) =>
              e.seq > view.log_seq &&
              ((e.kind === "revoke" && ids.has(e.grant_id)) ||
                (e.kind === "audience_exclude" && e.actor_id === o.grantee)),
          )
          .map((e) => e.seq);
        if (wrote.length > 0) {
          const k = removalRequestKey(o.request_id);
          const had = readSeqs(this.o.rt.store.getKv(k));
          this.o.rt.store.setKv(k, JSON.stringify([...new Set([...had, ...wrote])]));
        }
      }
      return after.state === "ok" && theirs(after).length === 0 ? "done" : "failed";
    };
    let outcome: "done" | "failed" = "failed";
    for (let i = 0; i < tries && outcome !== "done"; i++) {
      if (i > 0) await new Promise((res) => setTimeout(res, REVOKE_PAUSE_MS));
      try {
        outcome = await store.whenLocked(removeAll);
      } catch (e) {
        this.log.warn("removing access: the grant store could not be changed", {
          error: errorMessage(e),
        });
      }
    }
    return outcome;
  }

  private openRevokes(): OpenRevoke[] {
    const raw = this.o.rt.store.getKv(K_OPEN_REVOKES);
    if (!raw) return [];
    try {
      const v: unknown = JSON.parse(raw);
      return Array.isArray(v)
        ? v.filter(
            (x): x is OpenRevoke =>
              !!x &&
              typeof x.request_id === "string" &&
              typeof x.grantee === "string" &&
              typeof x.ran_at === "number" &&
              (x.grant_ids === undefined ||
                (Array.isArray(x.grant_ids) &&
                  x.grant_ids.every((y: unknown) => typeof y === "string"))) &&
              (x.scope === undefined || typeof x.scope === "string"),
          )
        : [];
    } catch {
      this.log.error("the list of removals still to apply could not be read");
      return [];
    }
  }
  private saveOpenRevokes(list: OpenRevoke[]): void {
    this.o.rt.store.setKv(K_OPEN_REVOKES, JSON.stringify(list));
  }

  private async retryOpenRevokes(): Promise<void> {
    for (const id of this.openStops()) {
      if (RETRYING.has(`stop:${id}`) || !this.openStops().includes(id)) continue;
      RETRYING.add(`stop:${id}`);
      try {
        if ((await this.stopNow(id)) === "done")
          this.saveOpenStops(this.openStops().filter((x) => x !== id));
      } finally {
        RETRYING.delete(`stop:${id}`);
      }
    }
    const list = this.openRevokes();
    if (!list.length) return;
    const store = this.o.grants();
    if (!store) return;
    for (const o of list) {
      if (RETRYING.has(o.request_id)) continue;
      if (!this.openRevokes().some((x) => x.request_id === o.request_id)) continue;
      RETRYING.add(o.request_id);
      try {
        const outcome = await this.revokeNow(store, o, 1);
        if (outcome !== "done") continue;
        await this.reportIndex();
        if ((await this.postResult(o.request_id, "applied")) !== "failed")
          this.saveOpenRevokes(this.openRevokes().filter((x) => x.request_id !== o.request_id));
      } finally {
        RETRYING.delete(o.request_id);
      }
    }
  }

  private async onRequest(p: {
    request_id: string;
    grantee_id: string;
    requested_by: "owner" | "friend";
    request: { action: string } & Record<string, unknown>;
  }): Promise<void> {
    const store = this.o.grants();
    const result = async (state: GrantRequestResult) =>
      void (await this.postResult(p.request_id, state));
    if (p.requested_by !== "owner") return;
    if (!store)
      return void (await result(p.request.action === "set" ? "window_unavailable" : "unsupported"));
    const req = p.request;
    const grantee = p.grantee_id.toLowerCase();
    if (req.action === "revoke") {
      const open: OpenRevoke = {
        request_id: p.request_id.toLowerCase(),
        grantee,
        ...(typeof req.conversation_id === "string"
          ? { scope: req.conversation_id.toLowerCase() }
          : {}),
        ran_at: 0,
      };
      const seen = new Set<string>();
      const outcome = await this.revokeNow(store, open, REVOKE_TRIES, seen);
      await this.reportIndex();
      if (outcome === "done" && (await this.postResult(p.request_id, "applied")) !== "failed")
        return;
      this.saveOpenRevokes([
        ...this.openRevokes().filter((x) => x.request_id !== open.request_id),
        { ...open, ran_at: this.now(), ...(seen.size ? { grant_ids: [...seen] } : {}) },
      ]);
      if (outcome !== "done")
        this.log.error("access was NOT removed: the request stays open and is tried again", {
          grantee,
        });
      return;
    }
    if (req.action !== "set") return;
    if (!this.o.binding()?.confirmed) return void (await result("window_owner_unconfirmed"));
    const channel = this.o.channel();
    if (!channel) return void (await result("window_no_helper"));
    {
      const v0 = store.read();
      const sc =
        typeof req.conversation_id === "string" ? req.conversation_id.toLowerCase() : undefined;
      const existing =
        v0.state === "ok" && !v0.effective?.stopped
          ? v0.effective!.grants.find((g) => g.grantee === grantee && g.conversation_id === sc)
          : undefined;
      const resultsInAsk =
        !existing || req.level === "ask" || (!req.level && existing.level === "ask");
      if (resultsInAsk && !(await this.askOk())) return void (await result("unsupported"));
      const lv = req.level as GrantLevel | undefined;
      if (
        lv &&
        !levelOffered(lv) &&
        (!existing || !GRANT_LEVELS.includes(lv) || compareLevels(lv, existing.level) > 0)
      )
        return void (await result("unsupported"));
      if (
        req.level === "codrive" &&
        grantee !== this.o.ownerId()?.toLowerCase() &&
        (await this.codriveLevel()).state !== "supported"
      )
        return void (await result("unsupported"));
    }
    const person = await this.person(grantee);
    if (typeof person === "string") return void (await result(person));
    const view = store.read();
    const scope =
      typeof req.conversation_id === "string" ? req.conversation_id.toLowerCase() : undefined;
    const has =
      view.state === "ok" &&
      !view.effective?.stopped &&
      view.effective!.grants.some((g) => g.grantee === grantee && g.conversation_id === scope);
    const out = await this.show(
      person,
      (inst) =>
        has
          ? proposeChange(view, inst, grantee, {
              ...(req.level ? { level: req.level as never } : {}),
              ...(req.budget ? { budget: req.budget as never } : {}),
              ...(req.expires_at !== undefined ? { expires_at: req.expires_at as never } : {}),
              ...(scope ? { scope_conversation_id: scope } : {}),
            })
          : proposeAddAtAsk(view, inst, [person], {
              ...(scope ? { conversation_id: scope } : {}),
              ...(req.budget ? { budget: req.budget as never } : {}),
              ...(typeof req.expires_at === "string" ? { expires_at: req.expires_at } : {}),
            }),
      p.request_id,
      channel,
    );
    if (out === "busy") this.tellWaiting(person?.actor_id ?? "");
    await result(toResult(out));
  }

  ownerDevice(device: {
    key_id: string;
    alg: "ed25519";
    public_key: string;
    name: string;
  }): Promise<WindowOutcome> {
    return this.serial(async () => {
      const ownerId = this.o.ownerId() ?? pinnedOwner(this.o.rt.store);
      const store = this.o.grants();
      if (!ownerId || !store) return "not_opened";
      const view = store.read();
      const out = await this.show(
        { actor_id: ownerId.toLowerCase(), baoboo_id: "", name: "You" },
        (inst) => proposeOwnerDevice(view, inst, device),
        undefined,
      );
      return out === "allowed" ||
        out === "declined" ||
        out === "unanswered" ||
        out === "failed" ||
        out === "busy" ||
        out === "ended"
        ? out
        : "not_opened";
    });
  }

  private nextSlotAt(): number | undefined {
    const t = this.now();
    const cur = this.readOpened()
      .filter((x) => t - x < HOUR)
      .sort((a, b) => a - b);
    return cur.length >= TASK_LIMITS.approval_windows_per_hour ? cur[0]! + HOUR : undefined;
  }
  private readonly firstWaiting = new Map<string, number>();
  private firstScheduled = false;
  private firstRetry: ReturnType<typeof setTimeout> | undefined;
  firstGrant(w: { senderId: string; senderType: "human" | "agent"; role: string }): void {
    if (w.senderType !== "human" || w.role !== "friend") return;
    const id = w.senderId.toLowerCase();
    const d = this.declinedAtOf(id);
    if (d !== undefined && this.now() - d < TASK_LIMITS.declined_ms) return;
    if (this.asking.has(id)) {
      if (this.firstRetry && this.firstWaiting.has(id)) {
        clearTimeout(this.firstRetry);
        this.firstRetry = undefined;
        this.scheduleFirst();
      }
      return;
    }
    this.asking.add(id);
    this.firstWaiting.set(id, this.now());
    this.scheduleFirst();
  }

  private scheduleFirst(): void {
    if (this.firstScheduled || this.firstWaiting.size === 0) return;
    this.firstScheduled = true;
    void this.serial(() => this.runFirst())
      .catch((e) => {
        this.log.warn("first-grant window failed", { error: errorMessage(e) });
      })
      .finally(() => {
        this.firstScheduled = false;
        if (this.firstWaiting.size > 0 && !this.firstRetry) this.scheduleFirst();
      });
  }

  private async runFirst(): Promise<void> {
    const batch = [...this.firstWaiting.entries()].slice(0, TASK_LIMITS.approval_batch_max);
    const give = (ids: string[]): void => {
      for (const id of ids) {
        this.firstWaiting.delete(id);
        this.asking.delete(id);
      }
    };
    const cut = batch.filter(([id, at]) => this.cutSince(id, at)).map(([id]) => id);
    give(cut);
    const ids = batch.map(([id]) => id).filter((id) => !cut.includes(id));
    if (ids.length === 0) return;
    if (!(await this.askOk())) return void give(ids);
    const store = this.o.grants();
    const found = await Promise.all(ids.map((id) => this.person(id)));
    const people = found.filter((x): x is Person => typeof x !== "string");
    give(ids.filter((id) => !people.some((x) => x.actor_id.toLowerCase() === id)));
    if (!store || people.length === 0)
      return void give(people.map((x) => x.actor_id.toLowerCase()));
    const mine = people.map((x) => x.actor_id.toLowerCase());
    for (const id of mine) this.firstWaiting.delete(id);
    const out = await this.show(
      people,
      (inst) => proposeAddAtAsk(store.read(), inst, people),
      undefined,
    );
    if (out === "busy") {
      for (const id of mine) {
        this.asking.add(id);
        this.firstWaiting.set(id, this.now());
      }
      this.tellWaiting(...mine);
      const at = this.nextSlotAt();
      const wait = Math.min(Math.max((at ?? this.now() + 60_000) - this.now() + 1000, 1000), HOUR);
      clearTimeout(this.firstRetry);
      this.firstRetry = setTimeout(() => {
        this.firstRetry = undefined;
        this.scheduleFirst();
      }, wait);
      this.firstRetry.unref?.();
      return;
    }
    if (out === "declined" || out === "allowed") {
      const view = store.read();
      for (const id of mine) {
        const has =
          out === "allowed" &&
          view.state === "ok" &&
          view.effective?.grants.some((g) => g.grantee === id) === true;
        if (!has) this.o.rt.store.setKv(K_DECLINED(id), String(this.now()));
      }
    } else if (out === "unanswered") {
      const queuedAt = new Map(batch);
      const waiting = mine.filter((id) => !this.cutSince(id, queuedAt.get(id) ?? 0));
      for (const id of mine)
        if (!waiting.includes(id)) this.o.rt.store.setKv(K_DECLINED(id), String(this.now()));
      for (const id of waiting) this.unansweredAt.set(id, this.now());
      try {
        if (waiting.length > 0)
          this.o.tellOwner?.(
            waiting.length === 1
              ? "Someone is waiting for you. Open Baoboo to let them in."
              : `${waiting.length} friends are waiting for you. Open Baoboo to let them in.`,
          );
      } catch {
      }
    }
    give(mine);
  }

  async reportIndex(): Promise<void> {
    try {
      await this.reportIndexNow();
    } catch (e) {
      this.log.warn("grants index not reported", { error: errorMessage(e) });
      recordIndexReport(this.o.rt.store, { kind: "broke", at: this.now(), error: errorMessage(e) });
    }
  }
  private lastIndexSkip: string | null = null;
  private async reportIndexNow(): Promise<void> {
    const store = this.o.grants();
    const b = this.o.binding();
    const view = store?.read();
    const why = whyNoIndexReport({
      hasStore: !!store,
      hasBinding: !!b,
      declared: this.o.declared.includes(GRANTS_CAPABILITY),
      state: view?.state,
      hasDocument: !!view?.document,
    });
    if (why !== null || !store || !b || !view?.document) {
      if (why !== null && why !== this.lastIndexSkip)
        this.log.warn("grants index not reported", { why });
      this.lastIndexSkip = why;
      recordIndexReport(this.o.rt.store, {
        kind: "skipped",
        at: this.now(),
        why: why ?? "grants_file_empty",
      });
      return;
    }
    this.lastIndexSkip = null;
    const host: HostName =
      b.host === "codex" ? "codex" : b.host === "claude-desktop" ? "claude-desktop" : "claude-code";
    const hostVersion = await this.o.hostVersion?.();
    let stopsSent: StopsSent = "not_asked";
    const body: GrantIndexReport = {
      v: 1,
      epoch: view.document.epoch,
      share_epoch: view.document.share_epoch,
      sharing: !view.effective?.stopped || stopIsOfEarlierShare(view, b),
      host: b.host,
      host_version: hostVersion ?? "unknown",
      levels: hostLevelsFor(
        host,
        this.o.platform ?? process.platform,
        this.o.askForFriends,
        hostVersion,
        this.o.codriveMeasured,
        this.o.levels?.current({ host, workdir: b.workdir }),
      ),
      grants: (view.effective?.stopped ? [] : view.effective!.grants).map((g) => ({
        grant_id: g.grant_id,
        grantee_id: g.grantee,
        conversation_id: g.conversation_id ?? null,
        level: g.level,
        tool_network: g.tool_network,
        budget: g.budget,
        issued_at: g.issued_at,
        expires_at: g.expires_at ?? null,
        epoch: g.issued_epoch,
      })),
      pending_changes: this.o.pendingChanges?.() ?? [],
      ...(this.audienceOn()
        ? {
            audiences: audiencesInForce(view).map((r) => ({
              audience_id: r.audience_id,
              kind: r.kind,
              conversation_id: r.kind === "group" ? r.conversation_id : null,
              shown_name: r.kind === "group" ? r.shown_name : null,
              rev: r.rev,
            })),
          }
        : {}),
      ...(this.o.rt.serverHas?.(AI_LINK_CAPABILITY)
        ? linkReportFields(view, {
            onlyConfirmed: this.audienceMemory.onlyConfirmed(b.nativeSessionId),
            handledSeq: readHandledSeq(this.o.rt.store),
          })
        : {}),
      ...(this.o.rt.serverHas?.(ASK_STOPS_CAPABILITY)
        ? ((memory) => {
            const stops = askStopsReport(view, memory);
            stopsSent = stops ? "sent" : memory === undefined ? "unreadable" : "too_many";
            return stops ? { stops } : {};
          })(this.audienceMemory.stoppedGroups())
        : {}),
      ...(this.o.rt.serverHas?.(ASK_RULE_SERVER_CAPABILITY) && askRunConfined()
        ? { rule_version: ASK_RULE_VERSION }
        : {}),
      ...(this.o.rt.serverHas?.(ASK_ID_REPORT_CAPABILITY)
        ? ((identity) => (identity ? { identity } : {}))(
            identityReport(new IdPins(this.o.keyDir), view.effective?.grants ?? [], (msg, data) =>
              this.log.warn(msg, data),
            ),
          )
        : {}),
    };
    try {
      await this.o.rt.api.request("PUT", `/v1/agents/${this.o.rt.actorId}/grants-index`, {
        body,
        maxRetries: 1,
      });
      recordIndexReport(this.o.rt.store, { kind: "sent", at: this.now(), stops: stopsSent });
    } catch (e) {
      this.log.warn("grants index not reported", { error: errorMessage(e) });
      recordIndexReport(this.o.rt.store, {
        kind: "failed",
        at: this.now(),
        error: errorMessage(e),
      });
    }
  }
}

export function whyNoIndexReport(i: {
  hasStore: boolean;
  hasBinding: boolean;
  declared: boolean;
  state: string | undefined;
  hasDocument: boolean;
}): string | null {
  if (!i.hasStore) return "no_grants_store";
  if (!i.hasBinding) return "no_binding";
  if (!i.declared) return "grants_capability_not_declared";
  if (i.state !== "ok") return `grants_file_${i.state ?? "unreadable"}`;
  if (!i.hasDocument) return "grants_file_empty";
  return null;
}
