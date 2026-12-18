// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { TeamEnd } from "./text.js";
import { TeamAnswerSchema, TeamCancelSchema, TeamStartSchema, type TeamStart } from "./ipc.js";
import { teamRunTools, type TaskTool } from "./task-tools.js";

export interface TeamOutcome {
  end: TeamEnd;
  why?: string;
  result?: string;
}

export interface TeamLaunch {
  cancel(why: string): void;
  done: Promise<TeamOutcome>;
}

export type TeamLauncher = (
  spec: TeamStart,
  mcpConfig: string,
  progress: (phase: "waiting_checkpoint" | "working") => void,
) => TeamLaunch;

export interface TaskToolHost {
  registerTask(tools: TaskTool[]): { token: string; unregister(): void };
  taskConfigFor(token: string): string;
  start(): Promise<void>;
}

interface Running {
  spec: TeamStart;
  launch?: TeamLaunch;
  cancelled?: { why: string; deadline: boolean };
  timer?: NodeJS.Timeout;
  unregister?: () => void;
  reported?: boolean;
}

export class TeamRunner {
  private readonly runs = new Map<string, Running>();
  private readonly pending = new Map<number, (b: Record<string, unknown>) => void>();
  private nextReq = 1;
  private readonly now: () => number;

  constructor(
    private readonly o: {
      send: (m: Record<string, unknown>) => void;
      launcher: TeamLauncher;
      tools: TaskToolHost;
      askTimeoutMs?: number;
      now?: () => number;
      log?: (msg: string, data?: Record<string, unknown>) => void;
    },
  ) {
    this.now = o.now ?? Date.now;
  }

  onMessage(raw: unknown): void {
    const t = (raw as { t?: unknown } | null)?.t;
    if (t === "team_start") {
      const p = TeamStartSchema.safeParse(raw);
      if (p.success) void this.start(p.data);
      return;
    }
    if (t === "team_cancel") {
      const p = TeamCancelSchema.safeParse(raw);
      if (p.success) this.cancel(p.data.task_id, p.data.why, false);
      return;
    }
    if (t === "team_answer") {
      const p = TeamAnswerSchema.safeParse(raw);
      if (!p.success) return;
      const f = this.pending.get(p.data.req_id);
      this.pending.delete(p.data.req_id);
      f?.(p.data.body);
    }
  }

  killed(): void {
    for (const id of [...this.runs.keys()]) this.cancel(id, "you stopped this AI", false);
    this.o.send({ t: "team_killed" });
  }

  stopAll(why: string): void {
    for (const id of [...this.runs.keys()]) this.cancel(id, why, false);
    for (const f of this.pending.values()) f({ ok: false, reason: "member_offline", message: why });
    this.pending.clear();
  }

  busy(): number {
    return this.runs.size;
  }

  private ask(m: Record<string, unknown>): Promise<Record<string, unknown>> {
    const req_id = this.nextReq++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(req_id);
        resolve({
          ok: false,
          reason: "cannot_tell_session",
          message:
            "The background program did not answer in time. Nothing was changed by this call.",
        });
      }, this.o.askTimeoutMs ?? 75_000);
      this.pending.set(req_id, (b) => {
        clearTimeout(timer);
        resolve(b);
      });
      this.o.send({ ...m, req_id });
    });
  }

  private async start(spec: TeamStart): Promise<void> {
    if (this.runs.has(spec.task_id)) return;
    const r: Running = { spec };
    this.runs.set(spec.task_id, r);
    const cancelled = (): Running["cancelled"] => r.cancelled;
    const left = spec.deadline_ms - this.now();
    if (left <= 0) return this.report(r, { end: "timed_out" });
    r.timer = setTimeout(() => this.cancel(spec.task_id, "time is up", true), left);
    try {
      await this.o.tools.start();
      const reg = this.o.tools.registerTask(teamRunTools(spec.task_id, (m) => this.ask(m)));
      r.unregister = reg.unregister;
      const c0 = cancelled();
      if (c0) return this.report(r, { end: c0.deadline ? "timed_out" : "stopped", why: c0.why });
      r.launch = this.o.launcher(spec, this.o.tools.taskConfigFor(reg.token), (phase) =>
        this.o.send({ t: "team_progress", task_id: spec.task_id, phase }),
      );
      const c1 = cancelled();
      if (c1) r.launch.cancel(c1.why);
      const out = await r.launch.done;
      const c2 = cancelled();
      if (c2) return this.report(r, { end: c2.deadline ? "timed_out" : "stopped", why: c2.why });
      this.report(r, out);
    } catch (e) {
      this.o.log?.("team run failed to start", { error: String(e) });
      this.report(r, { end: "failed", why: "it could not start" });
    }
  }

  private cancel(taskId: string, why: string, deadline: boolean): void {
    const r = this.runs.get(taskId);
    if (!r || r.cancelled) return;
    r.cancelled = { why, deadline };
    r.launch?.cancel(why);
  }

  private report(r: Running, out: TeamOutcome): void {
    if (r.reported) return;
    r.reported = true;
    clearTimeout(r.timer);
    r.unregister?.();
    this.runs.delete(r.spec.task_id);
    this.o.send({
      t: "team_ended",
      task_id: r.spec.task_id,
      end: out.end,
      ...(out.why ? { why: out.why.slice(0, 500) } : {}),
      ...(out.end === "done" ? { result: (out.result ?? "").slice(0, 64 * 1024) } : {}),
    });
  }
}
