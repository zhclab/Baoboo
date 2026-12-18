// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";

export const DAY_MS = 24 * 60 * 60_000;

const MarkSchema = z.strictObject({
  v: z.literal(1),
  count: z.int().min(0),
  rolled_back_at: z.int().min(0).optional(),
});
type Mark = z.infer<typeof MarkSchema>;

export interface HandoverRow {
  team_id: string;
  root_id: string;
  task_id: string;
  sender: string;
  receiver: string;
  hop: number;
}

export class TeamLedger {
  private readonly db: Database.Database;
  private readonly now: () => number;

  private readonly witnesses: () => Database.Database[];

  constructor(
    readonly file: string,
    private readonly markFile: string | undefined,
    o: { now?: () => number; witnesses?: () => Database.Database[] } = {},
  ) {
    this.now = o.now ?? Date.now;
    this.witnesses = o.witnesses ?? (() => []);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS handover (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, team_id TEXT NOT NULL, root_id TEXT NOT NULL,
        task_id TEXT NOT NULL, sender TEXT NOT NULL, receiver TEXT NOT NULL, hop INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS handover_team_at ON handover (team_id, at);
      CREATE TABLE IF NOT EXISTS runtime (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, root_id TEXT NOT NULL, task_id TEXT NOT NULL, ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runtime_root ON runtime (root_id);
      CREATE TRIGGER IF NOT EXISTS handover_no_update BEFORE UPDATE ON handover BEGIN SELECT RAISE(ABORT, 'append-only'); END;
      CREATE TRIGGER IF NOT EXISTS handover_no_delete BEFORE DELETE ON handover BEGIN SELECT RAISE(ABORT, 'append-only'); END;
      CREATE TRIGGER IF NOT EXISTS runtime_no_update BEFORE UPDATE ON runtime BEGIN SELECT RAISE(ABORT, 'append-only'); END;
      CREATE TRIGGER IF NOT EXISTS runtime_no_delete BEFORE DELETE ON runtime BEGIN SELECT RAISE(ABORT, 'append-only'); END;
    `);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
    }
  }

  close(): void {
    this.db.close();
  }

  private total(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM handover").get() as { n: number }).n;
  }

  private readMark(): Mark | "bad" | undefined {
    if (!this.markFile) return undefined;
    let text: string;
    try {
      text = fs.readFileSync(this.markFile, "utf8");
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "bad";
    }
    try {
      const m = MarkSchema.safeParse(JSON.parse(text));
      return m.success ? m.data : "bad";
    } catch {
      return "bad";
    }
  }

  private writeMark(m: Mark): void {
    if (!this.markFile) return;
    fs.mkdirSync(path.dirname(this.markFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.markFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(m) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.markFile);
  }

  private check(): { rolledBackAt?: number } {
    const rows = this.total();
    const m = this.readMark();
    const now = this.now();
    if (m === "bad") {
      this.writeMark({ v: 1, count: rows, rolled_back_at: now });
      return { rolledBackAt: now };
    }
    if (!m) {
      if (this.markFile) this.writeMark({ v: 1, count: rows });
      return {};
    }
    if (rows < m.count) {
      const ins = this.db.prepare(
        "INSERT INTO handover (at, team_id, root_id, task_id, sender, receiver, hop) VALUES (?, '*rollback*', '', '', '', '', 0)",
      );
      this.db.transaction(() => {
        for (let i = rows; i < m.count; i++) ins.run(now);
      })();
      this.writeMark({ v: 1, count: m.count, rolled_back_at: now });
      return { rolledBackAt: now };
    }
    if (rows > m.count) this.writeMark({ ...m, count: rows });
    return m.rolled_back_at !== undefined ? { rolledBackAt: m.rolled_back_at } : {};
  }

  countToday(teamId: string, ceiling: number): number {
    try {
      const c = this.check();
      const now = this.now();
      let n = (
        this.db
          .prepare("SELECT COUNT(*) AS n FROM handover WHERE team_id = ? AND at > ?")
          .get(teamId, now - DAY_MS) as { n: number }
      ).n;
      for (const w of this.witnesses()) {
        ensureWitness(w);
        const k = (
          w
            .prepare("SELECT COUNT(*) AS n FROM team_handover_witness WHERE team_id = ? AND at > ?")
            .get(teamId, now - DAY_MS) as { n: number }
        ).n;
        n = Math.max(n, k);
      }
      if (c.rolledBackAt !== undefined && now - c.rolledBackAt < DAY_MS)
        return Math.max(n, ceiling);
      return n;
    } catch {
      return ceiling;
    }
  }

  record(r: HandoverRow): void {
    this.db
      .prepare(
        "INSERT INTO handover (at, team_id, root_id, task_id, sender, receiver, hop) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(this.now(), r.team_id, r.root_id, r.task_id, r.sender, r.receiver, r.hop);
    for (const w of this.witnesses()) {
      ensureWitness(w);
      w.prepare("INSERT INTO team_handover_witness (at, team_id, task_id) VALUES (?, ?, ?)").run(
        this.now(),
        r.team_id,
        r.task_id,
      );
    }
    const m = this.readMark();
    const rows = this.total();
    this.writeMark({
      v: 1,
      count: rows,
      ...(m && m !== "bad" && m.rolled_back_at !== undefined
        ? { rolled_back_at: m.rolled_back_at }
        : {}),
    });
  }

  addRuntime(rootId: string, taskId: string, ms: number): void {
    if (ms <= 0) return;
    this.db
      .prepare("INSERT INTO runtime (at, root_id, task_id, ms) VALUES (?, ?, ?, ?)")
      .run(this.now(), rootId, taskId, Math.round(ms));
  }

  runtimeOf(rootId: string): number {
    return (
      this.db
        .prepare("SELECT COALESCE(SUM(ms), 0) AS ms FROM runtime WHERE root_id = ?")
        .get(rootId) as {
        ms: number;
      }
    ).ms;
  }
}

export function ensureWitness(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_handover_witness (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, team_id TEXT NOT NULL, task_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS team_handover_witness_team_at ON team_handover_witness (team_id, at);
    CREATE TRIGGER IF NOT EXISTS team_handover_witness_no_update BEFORE UPDATE ON team_handover_witness BEGIN SELECT RAISE(ABORT, 'append-only'); END;
    CREATE TRIGGER IF NOT EXISTS team_handover_witness_no_delete BEFORE DELETE ON team_handover_witness BEGIN SELECT RAISE(ABORT, 'append-only'); END;
  `);
}
