// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  BUDGET_LIMITS,
  BUDGET_WINDOW_MS,
  type BudgetLimits,
  type BudgetPreset,
  type GrantLevel,
  type TaskState,
} from "@baoboo/protocol";
import type { Store } from "../core/store.js";
import type { BudgetVerdict } from "./admission.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS task (
  task_id TEXT PRIMARY KEY, wake_id TEXT NOT NULL, message_id TEXT, conversation_id TEXT NOT NULL, grantee TEXT NOT NULL,
  origin_human TEXT, level TEXT NOT NULL, lane TEXT NOT NULL, budget TEXT NOT NULL, grants_json TEXT NOT NULL DEFAULT '[]',
  host TEXT NOT NULL, host_version TEXT, source_session TEXT, fork_key TEXT, native_child_id TEXT, fork_reused INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL, pid INTEGER, admitted_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER,
  usage_json TEXT, usage_known INTEGER NOT NULL DEFAULT 0, fresh_tokens INTEGER, reply_message_ids TEXT, error TEXT,
  proc_start INTEGER, exe TEXT, notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS task_wake ON task (wake_id);
CREATE INDEX IF NOT EXISTS task_state ON task (state);
CREATE TABLE IF NOT EXISTS task_fork (
  fork_key TEXT PRIMARY KEY, source_session TEXT NOT NULL, conversation_id TEXT NOT NULL, level TEXT NOT NULL,
  native_child_id TEXT NOT NULL, checkpoint_bytes INTEGER NOT NULL, grants_json TEXT NOT NULL, policy_epoch INTEGER NOT NULL,
  created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, state TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_fork_child ON task_fork (native_child_id);
CREATE TABLE IF NOT EXISTS task_admission (
  task_id TEXT NOT NULL, actor TEXT NOT NULL, admitted_at INTEGER NOT NULL, level TEXT NOT NULL,
  fresh_tokens INTEGER, usage_known INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (task_id, actor)
);
CREATE INDEX IF NOT EXISTS task_admission_actor ON task_admission (actor, admitted_at);
CREATE INDEX IF NOT EXISTS task_admission_at ON task_admission (admitted_at);
`;

export const UNKNOWN_USAGE_FALLBACK = 150_000;

export interface TaskRow {
  task_id: string;
  wake_id: string;
  message_id: string | null;
  conversation_id: string;
  grantee: string;
  origin_human: string | null;
  level: GrantLevel;
  lane: string;
  budget: BudgetPreset;
  grants_json: string;
  host: string;
  host_version: string | null;
  source_session: string | null;
  fork_key: string | null;
  native_child_id: string | null;
  fork_reused: number;
  state: TaskState;
  pid: number | null;
  admitted_at: number;
  started_at: number | null;
  ended_at: number | null;
  usage_json: string | null;
  usage_known: number;
  fresh_tokens: number | null;
  reply_message_ids: string | null;
  error: string | null;
  proc_start: number | null;
  exe: string | null;
  notified: number;
}

export interface ForkRow {
  fork_key: string;
  source_session: string;
  conversation_id: string;
  level: string;
  native_child_id: string;
  checkpoint_bytes: number;
  grants_json: string;
  policy_epoch: number;
  created_at: number;
  last_used_at: number;
  state: string;
}

export interface AdmitInput {
  task_id: string;
  wake_id: string;
  message_id: string | null;
  conversation_id: string;
  grantee: string;
  origin_human: string | null;
  level: GrantLevel;
  lane: string;
  budget: BudgetPreset;
  grants: Array<{ grant_id: string; rev: number }>;
  charged: string[];
  host: string;
  host_version: string | null;
  source_session: string | null;
  hop_count: number;
  now: number;
}

export interface AskUsage {
  questions: number;
  unknown: number;
  fresh: number;
  cacheRead: number;
  costUsd: number;
}

export class TaskStore {
  constructor(private readonly store: Store) {
    store.db.exec(SCHEMA);
    const cols = (store.db.prepare("PRAGMA table_info(task)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    for (const [n, ddl] of [
      ["proc_start", "proc_start INTEGER"],
      ["exe", "exe TEXT"],
      ["notified", "notified INTEGER NOT NULL DEFAULT 0"],
    ] as const)
      if (!cols.includes(n)) store.db.exec(`ALTER TABLE task ADD COLUMN ${ddl}`);
  }

  private get db() {
    return this.store.db;
  }

  private freshTokens(actor: string, since: number): number {
    const rows = this.db
      .prepare(
        "SELECT fresh_tokens, usage_known FROM task_admission WHERE actor = ? AND admitted_at > ? AND level <> 'codrive'",
      )
      .all(actor, since) as Array<{ fresh_tokens: number | null; usage_known: number }>;
    const known = rows.filter((r) => r.usage_known === 1 && r.fresh_tokens !== null);
    const avg =
      known.length > 0
        ? known.reduce((s, r) => s + (r.fresh_tokens ?? 0), 0) / known.length
        : UNKNOWN_USAGE_FALLBACK;
    return rows.reduce(
      (s, r) => s + (r.usage_known === 1 && r.fresh_tokens !== null ? r.fresh_tokens : avg),
      0,
    );
  }

  check(o: {
    charged: string[];
    budget: BudgetPreset;
    hop_count: number;
    now: number;
    level?: GrantLevel;
  }): BudgetVerdict {
    const lim: BudgetLimits = BUDGET_LIMITS[o.budget];
    if (o.hop_count > lim.relay_steps) return { ok: false, reason: "relay_steps" };
    if (o.level === "codrive") return { ok: true };
    const day = o.now - BUDGET_WINDOW_MS;
    const count = (sql: string, ...a: unknown[]): number =>
      (this.db.prepare(sql).get(...a) as { n: number }).n;
    for (const actor of o.charged) {
      const a = actor.toLowerCase();
      if (
        lim.requests_per_person_per_day !== null &&
        count(
          "SELECT COUNT(*) AS n FROM task_admission WHERE actor = ? AND admitted_at > ? AND level <> 'codrive'",
          a,
          day,
        ) >= lim.requests_per_person_per_day
      )
        return { ok: false, reason: "budget_tasks" };
      if (
        lim.fresh_tokens_per_person_per_day !== null &&
        this.freshTokens(a, day) >= lim.fresh_tokens_per_person_per_day
      )
        return { ok: false, reason: "budget_usage" };
    }
    return { ok: true };
  }

  admit(x: AdmitInput): BudgetVerdict {
    const tx = this.db.transaction((): BudgetVerdict => {
      const v = this.check({
        charged: x.charged,
        budget: x.budget,
        hop_count: x.hop_count,
        now: x.now,
        level: x.level,
      });
      if (!v.ok) return v;
      this.db
        .prepare(
          `INSERT INTO task (task_id, wake_id, message_id, conversation_id, grantee, origin_human, level, lane, budget, grants_json,
             host, host_version, source_session, state, admitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admitted', ?)`,
        )
        .run(
          x.task_id,
          x.wake_id,
          x.message_id,
          x.conversation_id,
          x.grantee.toLowerCase(),
          x.origin_human?.toLowerCase() ?? null,
          x.level,
          x.lane,
          x.budget,
          JSON.stringify(x.grants),
          x.host,
          x.host_version,
          x.source_session,
          x.now,
        );
      const ins = this.db.prepare(
        "INSERT OR IGNORE INTO task_admission (task_id, actor, admitted_at, level) VALUES (?, ?, ?, ?)",
      );
      for (const a of new Set(x.charged.map((c) => c.toLowerCase())))
        ins.run(x.task_id, a, x.now, x.level);
      return { ok: true };
    });
    return tx.immediate();
  }

  get(taskId: string): TaskRow | undefined {
    return this.db.prepare("SELECT * FROM task WHERE task_id = ?").get(taskId) as
      TaskRow | undefined;
  }

  forWake(wakeId: string): TaskRow | undefined {
    return this.db
      .prepare("SELECT * FROM task WHERE wake_id = ? ORDER BY admitted_at DESC LIMIT 1")
      .get(wakeId) as TaskRow | undefined;
  }

  update(taskId: string, f: Partial<Omit<TaskRow, "task_id">>): void {
    const keys = Object.keys(f);
    if (keys.length === 0) return;
    const sql = `UPDATE task SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE task_id = ?`;
    this.db.prepare(sql).run(...keys.map((k) => (f as Record<string, unknown>)[k]), taskId);
  }

  recordUsage(taskId: string, fresh: number | undefined, usageJson: string | undefined): void {
    const known = fresh !== undefined && Number.isFinite(fresh);
    this.update(taskId, {
      usage_known: known ? 1 : 0,
      fresh_tokens: known ? Math.round(fresh) : null,
      usage_json: usageJson ?? null,
    });
    this.db
      .prepare("UPDATE task_admission SET fresh_tokens = ?, usage_known = ? WHERE task_id = ?")
      .run(known ? Math.round(fresh) : null, known ? 1 : 0, taskId);
  }

  askUsage(actor: string, since: number): AskUsage {
    const rows = this.db
      .prepare(
        "SELECT t.usage_json AS usage_json FROM task_admission a JOIN task t ON t.task_id = a.task_id WHERE a.actor = ? AND a.admitted_at > ? AND a.level = 'ask'",
      )
      .all(actor.toLowerCase(), since) as Array<{ usage_json: string | null }>;
    const sum: AskUsage = {
      questions: rows.length,
      unknown: 0,
      fresh: 0,
      cacheRead: 0,
      costUsd: 0,
    };
    for (const r of rows) {
      let u: Record<string, unknown> | undefined;
      try {
        const j = r.usage_json ? (JSON.parse(r.usage_json) as unknown) : undefined;
        if (j && typeof j === "object" && !Array.isArray(j)) u = j as Record<string, unknown>;
      } catch {
        u = undefined;
      }
      const n = (k: string): number =>
        u && typeof u[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) >= 0
          ? (u[k] as number)
          : 0;
      if (!u || typeof u.output_tokens !== "number") {
        sum.unknown++;
        continue;
      }
      sum.fresh += n("input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
      sum.cacheRead += n("cache_read_input_tokens");
      sum.costUsd += n("total_cost_usd");
    }
    return sum;
  }

  unfinished(): TaskRow[] {
    return this.db
      .prepare(
        "SELECT * FROM task WHERE state IN ('admitted', 'preparing', 'running', 'collecting')",
      )
      .all() as TaskRow[];
  }

  fork(key: string): ForkRow | undefined {
    return this.db.prepare("SELECT * FROM task_fork WHERE fork_key = ?").get(key) as
      ForkRow | undefined;
  }

  putFork(r: ForkRow): void {
    this.db
      .prepare(
        `INSERT INTO task_fork (fork_key, source_session, conversation_id, level, native_child_id, checkpoint_bytes, grants_json,
           policy_epoch, created_at, last_used_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(fork_key) DO UPDATE SET native_child_id = excluded.native_child_id, checkpoint_bytes = excluded.checkpoint_bytes,
           grants_json = excluded.grants_json, policy_epoch = excluded.policy_epoch, created_at = excluded.created_at,
           last_used_at = excluded.last_used_at, state = excluded.state`,
      )
      .run(
        r.fork_key,
        r.source_session,
        r.conversation_id,
        r.level,
        r.native_child_id,
        r.checkpoint_bytes,
        r.grants_json,
        r.policy_epoch,
        r.created_at,
        r.last_used_at,
        r.state,
      );
  }

  touchFork(key: string, at: number): void {
    this.db.prepare("UPDATE task_fork SET last_used_at = ? WHERE fork_key = ?").run(at, key);
  }

  forks(): ForkRow[] {
    return this.db.prepare("SELECT * FROM task_fork WHERE state != 'purged'").all() as ForkRow[];
  }

  markForkPurged(key: string): void {
    this.db.prepare("UPDATE task_fork SET state = 'purged' WHERE fork_key = ?").run(key);
  }

  strayForks(): TaskRow[] {
    return this.db
      .prepare(
        `SELECT * FROM task t WHERE t.lane IN ('fork', 'owner_copy') AND t.native_child_id IS NOT NULL AND t.fork_reused = 0
           AND t.state NOT IN ('admitted', 'preparing', 'running', 'collecting')
           AND NOT EXISTS (SELECT 1 FROM task_fork f WHERE f.native_child_id = t.native_child_id)`,
      )
      .all() as TaskRow[];
  }

  unnamedCodexForks(): TaskRow[] {
    return this.db
      .prepare(
        `SELECT * FROM task t WHERE t.lane = 'fork' AND t.host = 'codex' AND t.native_child_id IS NULL AND t.fork_reused = 0
           AND t.fork_key IS NOT NULL AND t.started_at IS NOT NULL
           AND t.state NOT IN ('admitted', 'preparing', 'running', 'collecting')
           AND NOT EXISTS (SELECT 1 FROM task_fork f WHERE f.fork_key = 'stray:' || t.task_id)`,
      )
      .all() as TaskRow[];
  }

  knownChildIds(): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT native_child_id AS id FROM task WHERE native_child_id IS NOT NULL
         UNION SELECT native_child_id AS id FROM task_fork`,
      )
      .all() as Array<{ id: string }>;
    return new Set(rows.map((r) => r.id));
  }

  markStrayPurged(t: TaskRow, at: number): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO task_fork (fork_key, source_session, conversation_id, level, native_child_id, checkpoint_bytes,
           grants_json, policy_epoch, created_at, last_used_at, state) VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?, 'purged')`,
      )
      .run(
        `stray:${t.task_id}`,
        t.source_session ?? "",
        t.conversation_id,
        t.level,
        t.native_child_id,
        t.grants_json,
        at,
        at,
      );
  }

  unknownOnFork(key: string): TaskRow[] {
    return this.db
      .prepare("SELECT * FROM task WHERE fork_key = ? AND state = 'unknown'")
      .all(key) as TaskRow[];
  }

  forMessage(messageId: string): TaskRow | undefined {
    return this.db
      .prepare("SELECT * FROM task WHERE message_id = ? ORDER BY admitted_at DESC LIMIT 1")
      .get(messageId) as TaskRow | undefined;
  }

  forMessages(messageId: string, wakeIds: string[] = []): TaskRow[] {
    const byMsg = this.db
      .prepare("SELECT * FROM task WHERE message_id = ?")
      .all(messageId) as TaskRow[];
    const byWake = wakeIds.flatMap(
      (w) => this.db.prepare("SELECT * FROM task WHERE wake_id = ?").all(w) as TaskRow[],
    );
    return [...new Map([...byMsg, ...byWake].map((t) => [t.task_id, t])).values()];
  }

  forksOf(conversationId: string): string[] {
    return (
      this.db
        .prepare("SELECT fork_key FROM task_fork WHERE conversation_id = ? AND state != 'purged'")
        .all(conversationId) as Array<{ fork_key: string }>
    ).map((r) => r.fork_key);
  }

  voidFork(key: string): void {
    this.db.prepare("UPDATE task_fork SET state = 'void' WHERE fork_key = ?").run(key);
  }
}
