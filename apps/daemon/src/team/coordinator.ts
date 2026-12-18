// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import {
  TEAM_LIMITS,
  createSupervisorOrigins,
  teamSetCanonical,
  type SupervisorOrigins,
  type TeamPermissionMode,
  type TaskOrigin,
} from "@baoboo/protocol";
import { formatBaobooId } from "@baoboo/protocol";
import type { AgentConfig } from "../core/config.js";
import { matchesAgent } from "../core/identity.js";
import type {
  NotThenable,
  TeamAllowed,
  TeamDecision,
  TeamDecisionRequest,
} from "../session-bind/grants-store.js";
import type { TeamStoreView } from "../session-bind/grants-team-store.js";
import {
  FromEngineSchema,
  HandoverArgsSchema,
  ResultArgsSchema,
  TEAM_TEXT_MAX,
  type ToEngine,
} from "./ipc.js";
import type { HandoverRow } from "./ledger.js";
import {
  STOP_REASON,
  endLine,
  queuedLine,
  refusalText,
  resultNote,
  startedLine,
  type TeamEnd,
  type TeamRefusal,
} from "./text.js";

export interface TeamStorePort {
  decideTeam<T = undefined>(
    req: TeamDecisionRequest,
    act?: (r: TeamAllowed) => T & NotThenable,
  ): TeamDecision<T>;
  readTeam(): TeamStoreView;
  whenLocked<T>(op: () => T): Promise<T>;
  checkNow<T>(f: () => T): T | "busy";
}

export interface LedgerPort {
  countToday(teamId: string, ceiling: number): number;
  record(r: HandoverRow): void;
  addRuntime(rootId: string, taskId: string, ms: number): void;
  runtimeOf(rootId: string): number;
}

export interface SessionAsker {
  agent: AgentConfig;
  sessionId: string;
  hostPid: number;
  hostStartMs: number;
  cwd?: string;
}

export interface NotePort {
  trySend(asker: SessionAsker, text: string): Promise<"sent" | "later" | "never">;
}

export interface TeamLine {
  at: string;
  root_id: string;
  task_id: string;
  ai: string;
  text: string;
}

export interface TeamBounds {
  taskMs: number;
  queueMs: number;
  rootMs: number;
  cancelGraceMs: number;
  noteMs: number;
  keepMs: number;
}

export const DEFAULT_TEAM_BOUNDS: TeamBounds = {
  taskMs: 30 * 60_000,
  queueMs: 10 * 60_000,
  rootMs: TEAM_LIMITS.runtime_per_root_ms,
  cancelGraceMs: 30_000,
  noteMs: 10 * 60_000,
  keepMs: 24 * 60 * 60_000,
};

export interface CoordinatorDeps {
  agents(): AgentConfig[];
  store(agent: AgentConfig): TeamStorePort | undefined;
  ownerOf(agent: AgentConfig): string | undefined;
  hostRun(agent: AgentConfig): "fork" | "headless" | "none";
  engineSend(agent: AgentConfig, m: ToEngine): boolean;
  ledger: LedgerPort;
  notes?: NotePort;
  display?: (line: TeamLine) => void;
  now?: () => number;
  newTaskId?: () => string;
  bounds?: Partial<TeamBounds>;
}

type Asker = { kind: "session"; s: SessionAsker } | { kind: "task"; task_id: string };

interface Task {
  task_id: string;
  root_id: string;
  parent?: string;
  team_id: string;
  hop: number;
  max_hops: number;
  chain: string[];
  sender: AgentConfig;
  receiver: AgentConfig;
  text: string;
  asker: Asker;
  origin: TaskOrigin;
  req: TeamDecisionRequest;
  run: { mode: "fork" | "headless"; extra_reads: string[]; permission_mode: TeamPermissionMode };
  state: "queued" | "running" | "ended";
  end?: TeamEnd;
  why?: string;
  result?: string;
  created: number;
  started?: number;
  ended?: number;
  deadline: number;
  cancel?: { at: number; kind: "stop" | "deadline"; why: string };
  note?: { text: string; until: number; sending?: boolean };
}

interface Root {
  id: string;
  created: number;
  stopped?: string;
}

export type HandoverAnswer =
  | { ok: true; task_id: string; to: string; state: "queued" | "running"; message: string }
  | { ok: false; reason: TeamRefusal; message: string };

export type ResultAnswer =
  | {
      ok: true;
      task_id: string;
      to: string;
      state: "queued" | "running" | TeamEnd;
      result?: string;
      message: string;
    }
  | { ok: false; reason: TeamRefusal; message: string };

const lc = (s: string): string => s.toLowerCase();
const nameOf = (a: AgentConfig): string => formatBaobooId(a.handle);
const refuse = (
  reason: TeamRefusal,
  to = "",
): { ok: false; reason: TeamRefusal; message: string } => ({
  ok: false,
  reason,
  message: refusalText(reason, to),
});

export class TeamCoordinator {
  private readonly origins: SupervisorOrigins;
  private readonly tasks = new Map<string, Task>();
  private readonly roots = new Map<string, Root>();
  private readonly waiters = new Map<string, Array<() => void>>();
  private readonly lines: TeamLine[] = [];
  private readonly now: () => number;
  private readonly b: TeamBounds;
  private stopped = false;
  private stopsAll = 0;

  constructor(private readonly d: CoordinatorDeps) {
    this.now = d.now ?? Date.now;
    this.b = { ...DEFAULT_TEAM_BOUNDS, ...d.bounds };
    this.origins = createSupervisorOrigins({
      newTaskId: d.newTaskId ?? (() => crypto.randomUUID()),
    });
  }

  async handoverFromSession(asker: SessionAsker, rawArgs: unknown): Promise<HandoverAnswer> {
    const a = HandoverArgsSchema.safeParse(rawArgs);
    if (!a.success) return refuse(tooLong(rawArgs) ? "too_long" : "bad_request");
    return this.handover({ kind: "session", s: asker }, asker.agent, a.data.to, a.data.text);
  }

  async handoverFromTask(
    from: AgentConfig,
    parentTaskId: string,
    rawArgs: unknown,
  ): Promise<HandoverAnswer> {
    const a = HandoverArgsSchema.safeParse(rawArgs);
    if (!a.success) return refuse(tooLong(rawArgs) ? "too_long" : "bad_request");
    const parent = this.tasks.get(parentTaskId);
    if (!parent || parent.state !== "running" || lc(parent.receiver.actor_id) !== lc(from.actor_id))
      return refuse("unknown_task");
    return this.handover(
      { kind: "task", task_id: parentTaskId },
      from,
      a.data.to,
      a.data.text,
      parent,
    );
  }

  private async handover(
    asker: Asker,
    sender: AgentConfig,
    to: string,
    text: string,
    parent?: Task,
  ): Promise<HandoverAnswer> {
    if (this.stopped) return refuse("member_offline", to);
    const stopsAtAsk = this.stopsAll;
    const receiver = this.d.agents().find((x) => matchesAgent(x, to));
    if (!receiver) return refuse("unknown_member");
    const toName = nameOf(receiver);
    if (lc(receiver.device_id) === lc(sender.device_id)) return refuse("same_ai");
    if (parent && this.roots.get(parent.root_id)?.stopped) return refuse("team_stopped", toName);
    const store = this.d.store(receiver);
    if (!store) return refuse("team_store_unavailable", toName);
    const ownerId = this.d.ownerOf(sender);
    if (!ownerId) return refuse("team_store_unavailable", toName);
    const teamId = parent ? parent.team_id : this.pickTeam(store, sender);
    if (!teamId) return refuse("no_team_grant", toName);
    const hostRun = this.d.hostRun(receiver);
    const chain = parent ? [...parent.chain, lc(sender.actor_id)] : [lc(sender.actor_id)];
    if (parent) {
      const root = this.roots.get(parent.root_id)!;
      if (this.rootRuntime(root.id) >= this.b.rootMs) return refuse("not_allowed", toName);
    }
    const rec = parent
      ? this.origins.recordTeamChild(parent.task_id)
      : this.origins.recordLocalOwner();
    if (!rec) return refuse("unknown_task");
    const origin = rec.origin;
    const rootId = origin.kind === "remote" ? undefined : origin.root;
    if (!rootId) {
      this.origins.forget(rec.task_id);
      return refuse("origin_not_local", toName);
    }
    const req: TeamDecisionRequest = {
      team_set: this.teamSet(store),
      origin,
      team_id: teamId,
      sender: {
        ai_id: lc(sender.actor_id),
        owner_id: lc(ownerId),
        device_id: lc(sender.device_id),
      },
      hop: chain.length,
      chain,
      handovers_today: {
        team_id: teamId,
        count: this.d.ledger.countToday(teamId, TEAM_LIMITS.handovers_per_day),
      },
      host_run: hostRun,
    };
    const decision = await store.whenLocked(
      (): TeamDecision<Task["state"]> | { early: TeamRefusal } => {
        if (this.stopped) return { early: "member_offline" };
        if (this.stopsAll !== stopsAtAsk) return { early: "team_stopped" };
        if (this.roots.get(rootId)?.stopped || (parent && this.roots.get(parent.root_id)?.stopped))
          return { early: "team_stopped" };
        if (parent && this.rootRuntime(parent.root_id) >= this.b.rootMs)
          return { early: "not_allowed" };
        req.team_set = this.teamSet(store);
        req.handovers_today = {
          team_id: teamId,
          count: this.d.ledger.countToday(teamId, TEAM_LIMITS.handovers_per_day),
        };
        return store.decideTeam(req, (r) => {
          const now = this.now();
          const busy = this.runningFor(receiver);
          this.d.ledger.record({
            team_id: teamId,
            root_id: rootId,
            task_id: rec.task_id,
            sender: lc(sender.actor_id),
            receiver: lc(receiver.actor_id),
            hop: chain.length,
          });
          if (!this.roots.has(rootId)) this.roots.set(rootId, { id: rootId, created: now });
          const root = this.roots.get(rootId)!;
          const t: Task = {
            task_id: rec.task_id,
            root_id: rootId,
            ...(parent ? { parent: parent.task_id } : {}),
            team_id: teamId,
            hop: chain.length,
            max_hops: r.max_hops,
            chain,
            sender,
            receiver,
            text,
            asker,
            origin,
            req: { ...req, handovers_today: { team_id: teamId, count: 0 } },
            run: {
              mode: r.run.mode,
              extra_reads: [...r.run.extra_reads],
              permission_mode: r.run.permission_mode,
            },
            state: "queued",
            created: now,
            deadline: Math.min(now + this.b.taskMs, root.created + this.b.rootMs),
          };
          this.tasks.set(t.task_id, t);
          if (!busy) {
            if (!this.d.engineSend(receiver, this.startMessage(t))) {
              t.state = "ended";
              t.end = "failed";
              t.why = refusalText("member_offline", toName);
              t.ended = now;
              throw new Error("member_offline");
            }
            t.state = "running";
            t.started = now;
          }
          return t.state;
        });
      },
    );
    if ("early" in decision) {
      this.origins.forget(rec.task_id);
      return refuse(decision.early, toName);
    }
    if (!decision.ok) {
      this.origins.forget(rec.task_id);
      const reason: TeamRefusal =
        decision.reason === "host_cannot_run"
          ? "not_supported_here"
          : decision.reason === "grant_revoked" && stoppedTeam(store)
            ? "team_stopped"
            : decision.reason;
      return refuse(reason, toName);
    }
    if (decision.act !== "done") {
      const t = this.tasks.get(rec.task_id);
      if (t) this.line(t, endLine(toName, "failed", refusalText("member_offline", toName)));
      return refuse("member_offline", toName);
    }
    const t = this.tasks.get(rec.task_id)!;
    const askerName = nameOf(sender);
    if (t.state === "running")
      this.line(t, startedLine(toName, askerName, parent ? "team" : "owner"));
    else this.line(t, queuedLine(toName));
    return {
      ok: true,
      task_id: t.task_id,
      to: toName,
      state: t.state === "running" ? "running" : "queued",
      message:
        t.state === "running"
          ? `${toName} started. Call im_team_result with this task_id to get the result.`
          : `${queuedLine(toName)}. Call im_team_result with this task_id to get the result.`,
    };
  }

  private teamSet(store: TeamStorePort): { digest: string; complete: boolean } {
    const no = { digest: "", complete: false };
    try {
      const v = store.readTeam();
      const doc = v.state === "ok" ? v.document : undefined;
      if (!doc) return no;
      const want = doc.team_set.digest;
      const docs = doc.team_set.members.map((m) => {
        const a = this.d
          .agents()
          .find((x) => lc(x.actor_id) === lc(m.ai_id) && lc(x.device_id) === lc(m.device_id));
        const tv = a ? this.d.store(a)?.readTeam() : undefined;
        const td = tv?.state === "ok" ? tv.document : undefined;
        return td &&
          td.ai_id === m.ai_id &&
          td.device_id === m.device_id &&
          td.team_set.digest === want
          ? td
          : undefined;
      });
      if (docs.some((x) => !x)) return { digest: want, complete: false };
      const digest = crypto
        .createHash("sha256")
        .update(
          teamSetCanonical(
            docs.map((x) => ({ ai_id: x!.ai_id, device_id: x!.device_id, team: x!.team })),
          ),
        )
        .digest("hex");
      return { digest, complete: digest === want };
    } catch {
      return no;
    }
  }

  private pickTeam(store: TeamStorePort, sender: AgentConfig): string | undefined {
    let v: TeamStoreView;
    try {
      v = store.readTeam();
    } catch {
      return undefined;
    }
    const of = (rows: readonly { grantee: string; team_id: string }[] | undefined) =>
      (rows ?? [])
        .filter((r) => lc(r.grantee) === lc(sender.actor_id))
        .map((r) => r.team_id)
        .sort()[0];
    return of(v.effective?.rows) ?? of(v.document?.team);
  }

  private startMessage(t: Task): ToEngine {
    return {
      t: "team_start",
      task_id: t.task_id,
      text: t.text,
      asker_name: nameOf(t.sender),
      asker_baoboo_id: t.sender.handle,
      for_owner: t.asker.kind === "session",
      hop: t.hop,
      max_hops: t.max_hops,
      mode: t.run.mode,
      permission_mode: t.run.permission_mode,
      extra_reads: t.run.extra_reads,
      deadline_ms: t.deadline,
    };
  }

  private runningFor(a: AgentConfig): boolean {
    for (const t of this.tasks.values())
      if (t.state === "running" && lc(t.receiver.device_id) === lc(a.device_id)) return true;
    return false;
  }

  async resultForSession(asker: SessionAsker, rawArgs: unknown): Promise<ResultAnswer> {
    const a = ResultArgsSchema.safeParse(rawArgs);
    if (!a.success) return refuse("bad_request");
    const t = this.tasks.get(a.data.task_id);
    if (!t) return refuse("unknown_task");
    const s = t.asker.kind === "session" ? t.asker.s : undefined;
    const same =
      !!s && lc(s.agent.device_id) === lc(asker.agent.device_id) && s.sessionId === asker.sessionId;
    if (!same) return refuse("not_your_task");
    return this.answer(t, a.data.wait_s);
  }

  async resultForTask(
    from: AgentConfig,
    askingTaskId: string,
    rawArgs: unknown,
  ): Promise<ResultAnswer> {
    const a = ResultArgsSchema.safeParse(rawArgs);
    if (!a.success) return refuse("bad_request");
    const asking = this.tasks.get(askingTaskId);
    if (!asking || asking.state !== "running" || lc(asking.receiver.actor_id) !== lc(from.actor_id))
      return refuse("not_your_task");
    const t = this.tasks.get(a.data.task_id);
    if (!t) return refuse("unknown_task");
    if (t.asker.kind !== "task" || t.asker.task_id !== askingTaskId) return refuse("not_your_task");
    return this.answer(t, a.data.wait_s);
  }

  private async answer(t: Task, waitS = 0): Promise<ResultAnswer> {
    if (t.state !== "ended" && waitS > 0)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, waitS * 1000);
        function done(): void {
          clearTimeout(timer);
          resolve();
        }
        const list = this.waiters.get(t.task_id) ?? [];
        list.push(done);
        this.waiters.set(t.task_id, list);
      });
    const to = nameOf(t.receiver);
    if (t.state !== "ended")
      return {
        ok: true,
        task_id: t.task_id,
        to,
        state: t.state,
        message: t.state === "queued" ? queuedLine(to) : `${to} is still working on it.`,
      };
    if (t.note) t.note = undefined;
    return {
      ok: true,
      task_id: t.task_id,
      to,
      state: t.end!,
      ...(t.end === "done" && t.result !== undefined ? { result: t.result } : {}),
      message: endLine(to, t.end!, t.why),
    };
  }

  fromEngine(from: AgentConfig, raw: unknown): void {
    const p = FromEngineSchema.safeParse(raw);
    if (!p.success) return;
    const m = p.data;
    switch (m.t) {
      case "team_ended": {
        const t = this.tasks.get(m.task_id);
        if (!t || t.state !== "running" || lc(t.receiver.device_id) !== lc(from.device_id)) return;
        let end: TeamEnd = m.end;
        if (t.cancel && (end === "done" || end === "stopped"))
          end = t.cancel.kind === "deadline" ? "timed_out" : "stopped";
        const why = end === "stopped" || end === "timed_out" ? (t.cancel?.why ?? m.why) : m.why;
        this.finish(t, end, why, end === "done" ? (m.result ?? "") : undefined);
        return;
      }
      case "team_progress":
        return;
      case "team_handover": {
        void this.handoverFromTask(from, m.parent_task_id, { to: m.to, text: m.text }).then((r) =>
          this.d.engineSend(from, { t: "team_answer", req_id: m.req_id, body: { ...r } }),
        );
        return;
      }
      case "team_result": {
        void this.resultForTask(from, m.asking_task_id, {
          task_id: m.task_id,
          wait_s: m.wait_s,
        }).then((r) =>
          this.d.engineSend(from, { t: "team_answer", req_id: m.req_id, body: { ...r } }),
        );
        return;
      }
      case "team_killed": {
        for (const t of this.tasks.values())
          if (
            t.state !== "ended" &&
            (lc(t.receiver.device_id) === lc(from.device_id) ||
              lc(t.sender.device_id) === lc(from.device_id))
          )
            this.stopRoot(t.root_id, STOP_REASON.killed);
        return;
      }
    }
  }

  engineGone(a: AgentConfig): void {
    for (const t of [...this.tasks.values()]) {
      if (t.state === "ended" || lc(t.receiver.device_id) !== lc(a.device_id)) continue;
      if (t.state === "running") this.finish(t, "unknown", STOP_REASON.engine_gone);
      else this.finish(t, "failed", refusalText("member_offline", nameOf(t.receiver)));
    }
  }

  stopRoot(rootId: string, why: string): void {
    const root = this.roots.get(rootId);
    if (root && !root.stopped) root.stopped = why;
    for (const t of [...this.tasks.values()]) {
      if (t.root_id !== rootId || t.state === "ended") continue;
      if (t.state === "queued") this.finish(t, "stopped", why);
      else this.cancel(t, "stop", why);
    }
  }

  stopAll(why: string = STOP_REASON.owner): void {
    this.stopsAll++;
    for (const r of this.roots.values()) this.stopRoot(r.id, why);
  }

  close(): void {
    this.stopped = true;
    this.stopAll(STOP_REASON.supervisor);
    for (const t of this.tasks.values())
      if (t.state === "running") this.finish(t, "unknown", STOP_REASON.supervisor);
  }

  private cancel(t: Task, kind: "stop" | "deadline", why: string): void {
    if (t.cancel) return;
    t.cancel = { at: this.now(), kind, why };
    if (!this.d.engineSend(t.receiver, { t: "team_cancel", task_id: t.task_id, why }))
      this.finish(t, "unknown", STOP_REASON.engine_gone);
  }

  tick(): void {
    const now = this.now();
    for (const t of [...this.tasks.values()]) {
      if (t.state === "ended") continue;
      if (this.roots.get(t.root_id)?.stopped) continue;
      const store = this.d.store(t.receiver);
      const r = store?.checkNow(() =>
        store.decideTeam({ ...t.req, team_set: this.teamSet(store) }),
      );
      if (r === "busy") continue;
      if (!r || !r.ok) {
        const reason: TeamRefusal = r ? r.reason : "team_store_unavailable";
        this.stopRoot(
          t.root_id,
          reason === "team_stopped" ? STOP_REASON.owner : refusalText(reason, nameOf(t.receiver)),
        );
      }
    }
    for (const t of [...this.tasks.values()]) {
      if (t.state === "ended") continue;
      const root = this.roots.get(t.root_id);
      if (t.state === "queued" && now - t.created >= this.b.queueMs) {
        this.finish(t, "failed", refusalText("member_busy_too_long", nameOf(t.receiver)));
        continue;
      }
      if (t.state === "running") {
        if (t.cancel && now - t.cancel.at >= this.b.cancelGraceMs) {
          this.finish(t, "unknown", `${t.cancel.why}; Baoboo can't confirm it stopped`);
          continue;
        }
        if (now >= t.deadline) this.cancel(t, "deadline", STOP_REASON.root_time);
        else if (root && this.rootRuntime(root.id) >= this.b.rootMs)
          this.stopRoot(root.id, STOP_REASON.root_time);
      }
    }
    this.startQueued();
    this.deliverNotes(now);
    for (const t of [...this.tasks.values()])
      if (t.state === "ended" && t.ended !== undefined && now - t.ended >= this.b.keepMs) {
        this.tasks.delete(t.task_id);
        this.origins.forget(t.task_id);
      }
  }

  private rootRuntime(rootId: string): number {
    const now = this.now();
    let ms = this.d.ledger.runtimeOf(rootId);
    for (const t of this.tasks.values())
      if (t.root_id === rootId && t.state === "running" && t.started !== undefined)
        ms += now - t.started;
    return ms;
  }

  private startQueued(): void {
    for (const t of [...this.tasks.values()].sort((a, b) => a.created - b.created)) {
      if (t.state !== "queued" || this.runningFor(t.receiver)) continue;
      const store = this.d.store(t.receiver);
      const to = nameOf(t.receiver);
      if (!store) {
        this.stopRoot(t.root_id, refusalText("team_store_unavailable", to));
        continue;
      }
      const r = store.checkNow(() =>
        store.decideTeam({ ...t.req, team_set: this.teamSet(store) }, () => {
          if (!this.d.engineSend(t.receiver, this.startMessage(t)))
            throw new Error("member_offline");
          t.state = "running";
          t.started = this.now();
          return true;
        }),
      );
      if (r === "busy") continue;
      if (!r.ok) this.stopRoot(t.root_id, refusalText(r.reason, to));
      else if (r.act !== "done") this.finish(t, "failed", refusalText("member_offline", to));
      else
        this.line(
          t,
          startedLine(to, nameOf(t.sender), t.asker.kind === "session" ? "owner" : "team"),
        );
    }
  }

  private deliverNotes(now: number): void {
    for (const t of this.tasks.values()) {
      if (!t.note || t.asker.kind !== "session" || t.note.sending) continue;
      if (now >= t.note.until || !this.d.notes) {
        t.note = undefined;
        continue;
      }
      const note = t.note;
      note.sending = true;
      void this.d.notes
        .trySend(t.asker.s, note.text)
        .catch(() => "later" as const)
        .then((r) => {
          note.sending = false;
          if (r !== "later" && t.note === note) t.note = undefined;
        });
    }
  }

  private finish(t: Task, end: TeamEnd, why?: string, result?: string): void {
    if (t.state === "ended") return;
    const now = this.now();
    if (t.state === "running" && t.started !== undefined)
      this.d.ledger.addRuntime(t.root_id, t.task_id, now - t.started);
    t.state = "ended";
    t.end = end;
    t.ended = now;
    if (why) t.why = why;
    if (end === "done") t.result = result ?? "";
    const to = nameOf(t.receiver);
    this.line(t, endLine(to, end, why));
    if (t.asker.kind === "session")
      t.note = { text: resultNote(to, t.task_id, end), until: now + this.b.noteMs };
    for (const w of this.waiters.get(t.task_id) ?? []) w();
    this.waiters.delete(t.task_id);
    for (const c of [...this.tasks.values()])
      if (c.parent === t.task_id && c.state !== "ended") {
        if (c.state === "queued") this.finish(c, "stopped", STOP_REASON.chain);
        else this.cancel(c, "stop", STOP_REASON.chain);
      }
  }

  private line(t: Task, text: string): void {
    const l: TeamLine = {
      at: new Date(this.now()).toISOString(),
      root_id: t.root_id,
      task_id: t.task_id,
      ai: t.receiver.handle,
      text,
    };
    this.lines.push(l);
    if (this.lines.length > 200) this.lines.shift();
    this.d.display?.(l);
  }

  status(): {
    lines: TeamLine[];
    open: Array<{
      task_id: string;
      root_id: string;
      to: string;
      from: string;
      state: string;
      hop: number;
    }>;
  } {
    return {
      lines: [...this.lines],
      open: [...this.tasks.values()]
        .filter((t) => t.state !== "ended")
        .map((t) => ({
          task_id: t.task_id,
          root_id: t.root_id,
          to: nameOf(t.receiver),
          from: nameOf(t.sender),
          state: t.state,
          hop: t.hop,
        })),
    };
  }
}

function stoppedTeam(store: TeamStorePort): boolean {
  try {
    return store.readTeam().effective?.stopped === true;
  } catch {
    return false;
  }
}

function tooLong(raw: unknown): boolean {
  const t = (raw as { text?: unknown } | null)?.text;
  return typeof t === "string" && t.length > TEAM_TEXT_MAX;
}
