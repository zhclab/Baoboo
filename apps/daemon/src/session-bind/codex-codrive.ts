// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { findCodexTurnsWith, readCodexTurn, type CodexTurnView } from "./codex-turns.js";
import { scanForOthers as scanSecrets } from "../tasks/secret-unlabelled.js";
import { stopwatchForPoll } from "../core/awake.js";

export type CodexHolderKind =
  "shared_server" | "tui_private" | "desktop_app" | "other" | "none" | "unknown";
export interface CodexHolderFacts {
  kind: CodexHolderKind;
  pid: number | null;
  startedAt: number | null;
  exe: string | null;
  exeInode: number | null;
  inodeMatches: boolean;
  version: string | null;
}
export interface CodexThreadStatus {
  type: string;
  activeFlags?: string[];
}
export interface CodexServerEvent {
  method: string;
  params?: Record<string, unknown>;
}
export interface CodexServerPortLike {
  initialize(): Promise<{ serverVersion: string }>;
  status(threadId: string): Promise<CodexThreadStatus>;
  resume(threadId: string): Promise<unknown>;
  startTurn(
    threadId: string,
    text: string,
    clientId: string,
  ): Promise<{ turnId: string; isNew: boolean }>;
  interrupt(threadId: string, turnId: string): Promise<unknown>;
  onEvent(cb: (e: CodexServerEvent) => void): unknown;
  close(): unknown;
}

export type CodexHoldReason = "host_version_unverified" | "session_state_unknown";
export type CodexLane =
  { lane: "L1" } | { lane: "L2" } | { lane: "L3" } | { lane: "hold"; reason: CodexHoldReason };

export function chooseCodexLane(
  h: CodexHolderFacts,
  isMeasured: (h: CodexHolderFacts) => boolean,
  o: { canWithdraw?: boolean } = {},
): CodexLane {
  if (h.kind === "none") return { lane: "L3" };
  if (h.kind === "unknown") return { lane: "hold", reason: "session_state_unknown" };
  const unverified = { lane: "hold", reason: "host_version_unverified" } as const;
  if (h.kind !== "shared_server" && h.kind !== "tui_private") return unverified;
  if (h.version === null || !h.inodeMatches) return unverified;
  let measured: boolean;
  try {
    measured = isMeasured(h) === true;
  } catch {
    measured = false;
  }
  if (!measured) return unverified;
  if (h.kind === "shared_server") return { lane: "L1" };
  return o.canWithdraw ? { lane: "L2" } : unverified;
}

export type CodexDeliveryState =
  "replied" | "finished_no_reply" | "failed" | "not_delivered" | "canceled" | "outcome_unknown";

export type CodexDeliveryResult =
  | { kind: "use_resume" }
  | { kind: "not_handed" }
  | { kind: "detached" }
  | {
      kind: "done";
      lane: "L1" | "L2" | "hold";
      state: CodexDeliveryState;
      reason: string | null;
      turnId?: string;
      answer?: string;
      withheld?: { text: string; kinds: string[] };
      handed: boolean;
      stopped?: boolean;
    };

export interface CodexReports {
  subReason(r: "session_busy"): Promise<void> | void;
  handOff(lane: "L1" | "L2"): Promise<boolean>;
  phase(p: "working" | "waiting_approval", reason?: string): void;
  tellOwner?(text: string): void;
}

export interface CodexBounds {
  holdMs: number;
  busyMs: number;
  takeMs: number;
  runMs: number;
  promptMs: number;
  pollMs: number;
}
export const CODEX_BOUNDS: CodexBounds = {
  holdMs: 10 * 60_000,
  busyMs: 10 * 60_000,
  takeMs: 30_000,
  runMs: 60 * 60_000,
  promptMs: 10 * 60_000,
  pollMs: 1000,
};
export const CODEX_ANSWER_MAX = 30_000;
const BAOBOO_REPLY_TOOL = /(^|__|\.)im_send_message$/;

export const CODEX_DELIVERY_LINES = {
  shared_turn:
    "Your message was answered together with {owner}'s; ask again if you need a separate answer.",
  owner_shared_turn:
    "A friend's message in this Codex conversation was answered together with yours, so their answer was not sent.",
  waiting_for_owner_allow: "Waiting for {owner} to allow an action.",
  owner_did_not_answer: "Stopped: {owner} didn't answer in time.",
  turn_interrupted: "Stopped in Codex before it finished.",
  codrive_off: "Stopped: {owner} turned off co-drive.",
  session_busy: "{AI} is busy. This message is in line.",
  host_version_unverified: "Not delivered: co-drive isn't available for this version of Codex yet.",
  owner_host_version_unverified: "Co-drive isn't available for this version of Codex yet.",
} as const;

export interface CodexDeliveryDeps {
  threadId: string;
  recordPath(): string | undefined;
  holder(): Promise<CodexHolderFacts>;
  isMeasured(h: CodexHolderFacts): boolean;
  server?(): Promise<CodexServerPortLike>;
  queue?(threadId: string, text: string): Promise<void>;
  withdraw?(threadId: string, nonce: string): Promise<"withdrawn" | "taken" | "unknown">;
  reports: CodexReports;
  aborted?: () => boolean;
  detached?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  bounds?: Partial<CodexBounds>;
  log?: (msg: string, fields?: Record<string, unknown>) => void;
}

export interface CodexDeliveryRequest {
  text: string;
  nonce: string;
  clientId: string;
}

export function codexAnswer(text: string | null): {
  answer?: string;
  withheld?: { text: string; kinds: string[] };
} {
  if (text === null || !text.trim()) return {};
  const scan = scanSecrets(text);
  if (scan.hit) return { withheld: { text, kinds: scan.kinds } };
  return { answer: [...text].slice(0, CODEX_ANSWER_MAX).join("") };
}

const isMine = (v: CodexTurnView, r: CodexDeliveryRequest, lane: "L1" | "L2" | "hold") =>
  v.inputs.length === 1 &&
  v.inputs[0]!.text.includes(r.nonce) &&
  (lane !== "L1" || v.inputs[0]!.clientId === r.clientId);

export function codexTurnOutcome(
  v: CodexTurnView,
  r: CodexDeliveryRequest,
  lane: "L1" | "L2" | "hold",
): {
  state: CodexDeliveryState;
  reason: string | null;
  answer?: string;
  withheld?: { text: string; kinds: string[] };
} {
  if (!isMine(v, r, lane) || v.bareUserItems.length > 0)
    return { state: "finished_no_reply", reason: "shared_turn" };
  if (v.status === "interrupted") return { state: "failed", reason: "turn_interrupted" };
  if (v.status === "failed") return { state: "failed", reason: null };
  if (v.unknownKinds.length > 0) return { state: "outcome_unknown", reason: null };
  if (v.tools.some((t) => BAOBOO_REPLY_TOOL.test(t))) return { state: "replied", reason: null };
  const a = codexAnswer(v.lastAgentText);
  if (a.answer) return { state: "replied", reason: null, answer: a.answer };
  if (a.withheld) return { state: "finished_no_reply", reason: null, withheld: a.withheld };
  return { state: "finished_no_reply", reason: null };
}

interface Active {
  threadId: string;
  off: (() => Promise<void>) | undefined;
  revoked: boolean;
}
const ACTIVE = new Set<Active>();

export async function codexCodriveOff(threadId: string): Promise<number> {
  let n = 0;
  for (const a of [...ACTIVE]) {
    if (a.threadId !== threadId || a.revoked) continue;
    a.revoked = true;
    n++;
    try {
      await a.off?.();
    } catch {
    }
  }
  return n;
}

export class CodexCodriveDelivery {
  private readonly b: CodexBounds;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(private readonly d: CodexDeliveryDeps) {
    this.b = { ...CODEX_BOUNDS, ...d.bounds };
    const wall = d.now ?? Date.now;
    const awake = stopwatchForPoll(this.b.pollMs, wall);
    const base = wall();
    this.now = () => base + awake.elapsed();
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private halted(me: Active): "revoke" | "abort" | undefined {
    if (me.revoked) return "revoke";
    try {
      return this.d.aborted?.() ? "abort" : undefined;
    } catch {
      return "abort";
    }
  }
  private haltedResult(
    how: "revoke" | "abort",
    lane: "L1" | "L2" | "hold",
    base: { turnId?: string; handed: boolean },
  ): CodexDeliveryResult {
    return how === "revoke"
      ? this.done(lane, "canceled", "codrive_off", base)
      : this.done(lane, "canceled", null, { ...base, stopped: true });
  }

  private gone(): boolean {
    try {
      return this.d.detached?.() === true;
    } catch {
      return true;
    }
  }

  private log(msg: string, f?: Record<string, unknown>) {
    this.d.log?.(msg, f);
  }

  private done(
    lane: "L1" | "L2" | "hold",
    state: CodexDeliveryState,
    reason: string | null,
    x: Partial<Extract<CodexDeliveryResult, { kind: "done" }>> = {},
  ): CodexDeliveryResult {
    return { kind: "done", lane, state, reason, handed: false, ...x };
  }

  async deliver(r: CodexDeliveryRequest): Promise<CodexDeliveryResult> {
    const me: Active = { threadId: this.d.threadId, off: undefined, revoked: false };
    ACTIVE.add(me);
    try {
      return await this.run(r, me);
    } catch (e) {
      this.log("codex delivery failed", { error: e instanceof Error ? e.message : String(e) });
      return this.done("hold", "outcome_unknown", null);
    } finally {
      ACTIVE.delete(me);
    }
  }

  private async run(r: CodexDeliveryRequest, me: Active): Promise<CodexDeliveryResult> {
    const rec0 = this.d.recordPath();
    if (rec0) {
      const seen = findCodexTurnsWith(rec0, r.nonce);
      if (seen.length > 0) {
        this.log("codex delivery already in the record: following it, not handing it over again");
        const lane = seen[0]!.trigger === "queue" ? "L2" : "L1";
        return this.follow(r, me, seen[0]!.turnId, lane, this.now(), true, 0);
      }
    }
    const t0 = this.now();
    let told = false;
    for (;;) {
      if (this.gone()) return { kind: "detached" };
      const stop0 = this.halted(me);
      if (stop0) return this.haltedResult(stop0, "hold", { handed: false });
      let h: CodexHolderFacts;
      try {
        h = await this.d.holder();
      } catch {
        h = {
          kind: "unknown",
          pid: null,
          startedAt: null,
          exe: null,
          exeInode: null,
          inodeMatches: false,
          version: null,
        };
      }
      const lane = chooseCodexLane(h, this.d.isMeasured, {
        canWithdraw: !!this.d.withdraw && !!this.d.queue,
      });
      if (lane.lane === "L3") return { kind: "use_resume" };
      if (lane.lane === "L1" && this.d.server) return this.l1(r, me, t0);
      if (lane.lane === "L2") return this.l2(r, me);
      const reason: CodexHoldReason =
        lane.lane === "hold" ? lane.reason : "host_version_unverified";
      if (!told) {
        told = true;
        await this.d.reports.subReason("session_busy");
      }
      if (this.now() - t0 >= this.b.holdMs) return this.done("hold", "not_delivered", reason);
      await this.sleep(this.b.pollMs);
    }
  }

  private async l1(r: CodexDeliveryRequest, me: Active, t0: number): Promise<CodexDeliveryResult> {
    const srv = await this.d.server!();
    const th = this.d.threadId;
    const st = {
      turnId: undefined as string | undefined,
      foreign: false,
      waitingSince: undefined as number | undefined,
      ended: undefined as string | undefined,
      closed: false,
      lastAgent: null as string | null,
      interruptedByUs: undefined as "prompt" | "revoke" | "abort" | undefined,
    };
    const buf: CodexServerEvent[] = [];
    let read = 0;
    srv.onEvent((ev) => {
      if (ev.method === "connection/closed") st.closed = true;
      buf.push(ev);
    });
    const drain = () => {
      if (!st.turnId) return;
      for (; read < buf.length; read++) {
        const ev = buf[read]!;
        const p = ev.params ?? {};
        const turn = p.turn as
          | { id?: string; status?: string; items?: Array<{ type?: string; text?: string }> }
          | undefined;
        const evTurn = (p.turnId as string | undefined) ?? turn?.id;
        if (ev.method === "turn/completed" && evTurn === st.turnId) {
          st.ended = turn?.status ?? "completed";
          const msgs = (turn?.items ?? []).filter(
            (i) => i.type === "agentMessage" && typeof i.text === "string",
          );
          if (msgs.length) st.lastAgent = msgs[msgs.length - 1]!.text!;
        }
        if (ev.method === "item/started" && evTurn === st.turnId) {
          const item = p.item as { type?: string; clientId?: string | null } | undefined;
          if (item?.type === "userMessage" && item.clientId !== r.clientId) st.foreign = true;
        }
        if (ev.method === "thread/status/changed" && p.threadId === th) {
          const s = p.status as CodexThreadStatus | undefined;
          const waiting =
            s?.type === "active" && (s.activeFlags ?? []).some((f) => /^waitingOn/.test(f));
          if (waiting) st.waitingSince ??= this.now();
          else st.waitingSince = undefined;
        }
      }
    };
    try {
      let busyTold = false;
      for (;;) {
        if (this.gone()) return { kind: "detached" };
        const stop1 = this.halted(me);
        if (stop1) return this.haltedResult(stop1, "L1", { handed: false });
        const s = await srv.status(th);
        if (s.type === "idle") break;
        if (!busyTold) {
          busyTold = true;
          await this.d.reports.subReason("session_busy");
        }
        if (this.now() - t0 >= this.b.busyMs)
          return this.done("L1", "not_delivered", "session_busy");
        await this.sleep(this.b.pollMs);
      }
      const offset = this.recordSize();
      if (!(await this.d.reports.handOff("L1"))) return { kind: "not_handed" };
      const stop2 = this.halted(me);
      if (stop2) return this.haltedResult(stop2, "L1", { handed: true });
      let started: { turnId: string; isNew: boolean };
      try {
        started = await srv.startTurn(th, r.text, r.clientId);
      } catch (e) {
        this.log("codex turn/start failed", { error: e instanceof Error ? e.message : String(e) });
        return this.followFromRecord(r, me, offset, "L1");
      }
      if (!started.isNew) {
        this.d.reports.tellOwner?.(CODEX_DELIVERY_LINES.owner_shared_turn);
        return this.done("L1", "finished_no_reply", "shared_turn", {
          turnId: started.turnId,
          handed: true,
        });
      }
      st.turnId = started.turnId;
      me.off = async () => {
        st.interruptedByUs ??= "revoke";
        await srv.interrupt(th, started.turnId);
      };
      this.d.reports.phase("working");
      const tStart = this.now();
      let promptShown = false;
      for (;;) {
        drain();
        if (st.ended) break;
        if (this.gone()) return { kind: "detached" };
        const stop3 = this.halted(me);
        if (stop3 && st.interruptedByUs !== "revoke" && st.interruptedByUs !== "abort") {
          st.interruptedByUs = stop3;
          await srv.interrupt(th, started.turnId).catch(() => undefined);
        }
        if (stop3 === "abort")
          return this.haltedResult("abort", "L1", { turnId: started.turnId, handed: true });
        if (st.closed) {
          return this.follow(r, me, started.turnId, "L1", tStart, true, offset);
        }
        if (st.waitingSince !== undefined) {
          if (!promptShown) {
            promptShown = true;
            this.d.reports.phase("waiting_approval", "waiting_for_owner_allow");
          }
          if (this.now() - st.waitingSince >= this.b.promptMs && !st.interruptedByUs) {
            st.interruptedByUs = "prompt";
            await srv.interrupt(th, started.turnId).catch(() => undefined);
          }
        } else if (promptShown) {
          promptShown = false;
          this.d.reports.phase("working");
        }
        if (this.now() - tStart >= this.b.runMs) {
          await srv.interrupt(th, started.turnId).catch(() => undefined);
          return this.done("L1", "failed", "timeout", { turnId: started.turnId, handed: true });
        }
        await this.sleep(this.b.pollMs);
      }
      const base = { turnId: started.turnId, handed: true };
      const stop4 = this.halted(me);
      if (stop4 === "abort" || st.interruptedByUs === "abort")
        return this.haltedResult("abort", "L1", base);
      if (st.interruptedByUs === "revoke" || stop4 === "revoke")
        return this.done("L1", "canceled", "codrive_off", base);
      if (st.interruptedByUs === "prompt")
        return this.done("L1", "failed", "owner_did_not_answer", base);
      if (st.foreign) return this.sharedTurn(base);
      if (st.ended === "interrupted") return this.done("L1", "failed", "turn_interrupted", base);
      if (st.ended === "failed") return this.done("L1", "failed", null, base);
      const v = await this.settledTurn(started.turnId, offset);
      if (v) {
        const o = codexTurnOutcome(v, r, "L1");
        if (o.reason === "shared_turn") return this.sharedTurn(base);
        return this.done("L1", o.state, o.reason, { ...base, ...pick(o) });
      }
      return this.done("L1", "finished_no_reply", null, base);
    } finally {
      try {
        await srv.close();
      } catch {
      }
    }
  }

  private sharedTurn(base: { turnId?: string; handed: boolean }): CodexDeliveryResult {
    this.d.reports.tellOwner?.(CODEX_DELIVERY_LINES.owner_shared_turn);
    return this.done("L1", "finished_no_reply", "shared_turn", base);
  }

  private async settledTurn(turnId: string, offset: number): Promise<CodexTurnView | undefined> {
    for (let i = 0; i < 10; i++) {
      const p = this.d.recordPath();
      if (p) {
        const v = readCodexTurn(p, turnId, offset);
        if (v.status !== "running" && v.status !== "absent") return v;
      }
      await this.sleep(Math.min(this.b.pollMs, 500));
    }
    return undefined;
  }

  private recordSize(): number {
    const p = this.d.recordPath();
    if (!p) return 0;
    try {
      return readCodexTurn(p, "", 0).endOffset;
    } catch {
      return 0;
    }
  }

  private async l2(r: CodexDeliveryRequest, me: Active): Promise<CodexDeliveryResult> {
    const th = this.d.threadId;
    const offset = this.recordSize();
    if (!(await this.d.reports.handOff("L2"))) return { kind: "not_handed" };
    const tHand = this.now();
    let queued = false;
    try {
      await this.d.queue!(th, r.text);
      queued = true;
    } catch (e) {
      this.log("codex queue failed", { error: e instanceof Error ? e.message : String(e) });
    }
    me.off = async () => {
      await this.d.withdraw!(th, r.nonce).catch(() => "unknown" as const);
    };
    let idleSince: number | undefined;
    let busyTold = false;
    for (;;) {
      const p = this.d.recordPath();
      if (this.gone()) return { kind: "detached" };
      const seen = p
        ? findCodexTurnsWith(p, r.nonce, offset).filter((t) => t.trigger === "queue")
        : [];
      if (seen.length > 0) return this.follow(r, me, seen[0]!.turnId, "L2", tHand, true, offset);
      if (this.now() - tHand >= this.b.runMs + this.b.takeMs) {
        const stopEnd = this.halted(me);
        if (stopEnd) return this.haltedResult(stopEnd, "L2", { handed: true });
        return this.done("L2", "outcome_unknown", null, { handed: true });
      }
      const stop = this.halted(me);
      if (stop) {
        const w = await this.d.withdraw!(th, r.nonce).catch(() => "unknown" as const);
        if (w === "taken") {
          await this.sleep(this.b.pollMs);
          continue;
        }
        if (w === "unknown") return this.done("L2", "outcome_unknown", null, { handed: true });
        return this.haltedResult(stop, "L2", { handed: true });
      }
      const h = await this.d.holder().catch(() => undefined);
      const holderGone = !h || h.kind === "none";
      const idle = p ? sessionIdle(p) : false;
      if (idle) idleSince ??= this.now();
      else {
        idleSince = undefined;
        if (!busyTold && queued) {
          busyTold = true;
          await this.d.reports.subReason("session_busy");
        }
      }
      const timedOut = this.now() - tHand >= this.b.runMs;
      const notTaken =
        !queued ||
        holderGone ||
        (idleSince !== undefined && this.now() - idleSince >= this.b.takeMs) ||
        timedOut;
      if (notTaken) {
        const w = queued
          ? await this.d.withdraw!(th, r.nonce).catch(() => "unknown" as const)
          : "withdrawn";
        if (w === "taken") {
          await this.sleep(this.b.pollMs);
          continue;
        }
        if (w === "unknown") return this.done("L2", "outcome_unknown", null, { handed: true });
        return timedOut
          ? this.done("L2", "failed", "timeout", { handed: true })
          : this.done("L2", "not_delivered", "session_did_not_take_it", { handed: true });
      }
      await this.sleep(this.b.pollMs);
    }
  }

  private async follow(
    r: CodexDeliveryRequest,
    me: Active,
    turnId: string,
    lane: "L1" | "L2" | "hold",
    t0: number,
    handed: boolean,
    offset: number,
  ): Promise<CodexDeliveryResult> {
    this.d.reports.phase("working");
    const base = { turnId, handed };
    const th = this.d.threadId;
    let srv: CodexServerPortLike | undefined;
    let srvClosed = false;
    const connect = async () => {
      if (srv && !srvClosed) return srv;
      if (lane === "L2" || !this.d.server) return undefined;
      const h = await this.d.holder().catch(() => undefined);
      if (h?.kind !== "shared_server") return undefined;
      try {
        srv = await this.d.server();
        srvClosed = false;
        srv.onEvent((ev) => {
          if (ev.method === "connection/closed") srvClosed = true;
        });
        return srv;
      } catch {
        srv = undefined;
        return undefined;
      }
    };
    me.off = async () => {
      const s2 = await connect();
      await s2?.interrupt(th, turnId);
    };
    let interrupted: "revoke" | "abort" | "prompt" | undefined;
    let waitingSince: number | undefined;
    let promptShown = false;
    try {
      for (;;) {
        const p = this.d.recordPath();
        if (this.gone()) return { kind: "detached" };
        const v = p ? readCodexTurn(p, turnId, offset) : undefined;
        const stop = this.halted(me);
        if (stop && !interrupted) {
          interrupted = stop;
          const s2 = await connect();
          await s2?.interrupt(th, turnId).catch(() => undefined);
        }
        if (stop === "abort") return this.haltedResult("abort", lane, base);
        if (v && v.status !== "running" && v.status !== "absent") {
          if (interrupted === "revoke" || stop === "revoke")
            return this.done(lane, "canceled", "codrive_off", base);
          if (interrupted === "prompt")
            return this.done(lane, "failed", "owner_did_not_answer", base);
          const o = codexTurnOutcome(v, r, lane);
          if (o.reason === "shared_turn")
            this.d.reports.tellOwner?.(CODEX_DELIVERY_LINES.owner_shared_turn);
          return this.done(lane, o.state, o.reason, { ...base, ...pick(o) });
        }
        const s2 = await connect();
        if (s2 && v?.status === "running") {
          const st = await s2.status(th).catch(() => undefined);
          const waiting =
            st?.type === "active" && (st.activeFlags ?? []).some((f) => /^waitingOn/.test(f));
          if (waiting) {
            waitingSince ??= this.now();
            if (!promptShown) {
              promptShown = true;
              this.d.reports.phase("waiting_approval", "waiting_for_owner_allow");
            }
            if (!interrupted && this.now() - waitingSince >= this.b.promptMs) {
              interrupted = "prompt";
              await s2.interrupt(th, turnId).catch(() => undefined);
            }
          } else {
            waitingSince = undefined;
            if (promptShown) {
              promptShown = false;
              this.d.reports.phase("working");
            }
          }
        }
        if (this.now() - t0 >= this.b.runMs) {
          if (interrupted === "revoke" || me.revoked)
            return this.done(lane, "canceled", "codrive_off", base);
          if (interrupted === "prompt")
            return this.done(lane, "failed", "owner_did_not_answer", base);
          if (lane !== "L2" && s2) await s2.interrupt(th, turnId).catch(() => undefined);
          return lane === "L2"
            ? this.done(lane, "failed", "timeout", base)
            : this.done(lane, "outcome_unknown", null, base);
        }
        await this.sleep(this.b.pollMs);
      }
    } finally {
      try {
        await srv?.close();
      } catch {
      }
    }
  }

  private async followFromRecord(
    r: CodexDeliveryRequest,
    me: Active,
    offset: number,
    lane: "L1",
  ): Promise<CodexDeliveryResult> {
    const p = this.d.recordPath();
    const seen = p ? findCodexTurnsWith(p, r.nonce, offset) : [];
    if (seen.length > 0) return this.follow(r, me, seen[0]!.turnId, lane, this.now(), true, offset);
    return this.done(lane, "outcome_unknown", null, { handed: true });
  }

  async recover(r: CodexDeliveryRequest, handedAt: number): Promise<CodexDeliveryResult> {
    const me: Active = { threadId: this.d.threadId, off: undefined, revoked: false };
    ACTIVE.add(me);
    try {
      for (;;) {
        if (this.gone()) return { kind: "detached" };
        const p = this.d.recordPath();
        const seen = p ? findCodexTurnsWith(p, r.nonce) : [];
        if (seen.length > 0) {
          const lane = seen[0]!.trigger === "queue" ? "L2" : "L1";
          return await this.follow(r, me, seen[0]!.turnId, lane, handedAt, true, 0);
        }
        const stop = this.halted(me);
        const waited = this.now() - handedAt >= this.b.takeMs;
        if (stop || waited) {
          if (this.d.withdraw) {
            const w = await this.d
              .withdraw(this.d.threadId, r.nonce)
              .catch(() => "unknown" as const);
            if (w === "taken" && this.now() - handedAt < this.b.runMs + this.b.takeMs) {
              await this.sleep(this.b.pollMs);
              continue;
            }
            if (w === "withdrawn")
              return stop
                ? this.haltedResult(stop, "L2", { handed: true })
                : this.done("L2", "not_delivered", "session_did_not_take_it", { handed: true });
          }
          return this.done("hold", "outcome_unknown", null, { handed: true });
        }
        await this.sleep(this.b.pollMs);
      }
    } catch (e) {
      this.log("codex recovery failed", { error: e instanceof Error ? e.message : String(e) });
      return this.done("hold", "outcome_unknown", null, { handed: true });
    } finally {
      ACTIVE.delete(me);
    }
  }
}

function pick(o: { answer?: string; withheld?: { text: string; kinds: string[] } }) {
  return {
    ...(o.answer !== undefined ? { answer: o.answer } : {}),
    ...(o.withheld ? { withheld: o.withheld } : {}),
  };
}

export function sessionIdle(recordPath: string): boolean {
  let text: string;
  try {
    text = fs.readFileSync(recordPath, "utf8");
  } catch {
    return false;
  }
  const open = new Set<string>();
  for (const line of text.split("\n")) {
    if (!/task_started|task_complete|turn_aborted/.test(line)) continue;
    let r: { type?: string; payload?: { type?: string; turn_id?: string } };
    try {
      r = JSON.parse(line) as typeof r;
    } catch {
      continue;
    }
    const id = r.payload?.turn_id;
    if (r.type !== "event_msg" || !id) continue;
    if (r.payload!.type === "task_started") open.add(id);
    else if (r.payload!.type === "task_complete" || r.payload!.type === "turn_aborted")
      open.delete(id);
  }
  return open.size === 0;
}
