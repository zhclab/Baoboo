// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type Cleanliness = { clean: true } | { clean: false; why: TaintWhy };

export type TaintWhy =
  | "others_text"
  | "codrive"
  | "history_unknown"
  | "copied_history"
  | "cannot_read";

export type TranscriptRecordView = { [k: string]: unknown };

const SLACK_MS = 2000;

export class SessionLineage {
  private db: Database.Database | undefined;
  private readonly now: () => number;

  constructor(
    readonly file: string | undefined,
    o: { now?: () => number } = {},
  ) {
    this.now = o.now ?? Date.now;
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const db = new Database(file);
      db.pragma("journal_mode = WAL");
      db.exec(`
        CREATE TABLE IF NOT EXISTS born (session_id TEXT PRIMARY KEY, at INTEGER NOT NULL, parent TEXT);
        CREATE TABLE IF NOT EXISTS taint (session_id TEXT NOT NULL, why TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (session_id, why));
        CREATE TRIGGER IF NOT EXISTS born_no_update BEFORE UPDATE ON born BEGIN SELECT RAISE(ABORT, 'append-only'); END;
        CREATE TRIGGER IF NOT EXISTS born_no_delete BEFORE DELETE ON born BEGIN SELECT RAISE(ABORT, 'append-only'); END;
        CREATE TRIGGER IF NOT EXISTS taint_no_update BEFORE UPDATE ON taint BEGIN SELECT RAISE(ABORT, 'append-only'); END;
        CREATE TRIGGER IF NOT EXISTS taint_no_delete BEFORE DELETE ON taint BEGIN SELECT RAISE(ABORT, 'append-only'); END;
      `);
      try {
        fs.chmodSync(file, 0o600);
      } catch {
      }
      this.db = db;
    } catch {
      this.db = undefined;
    }
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  observe(sessionId: string, o: { transcriptExists: boolean; from?: string | "unknown" }): void {
    const db = this.db;
    if (!db) return;
    try {
      if (db.prepare("SELECT 1 FROM born WHERE session_id = ?").get(sessionId)) return;
      if (db.prepare("SELECT 1 FROM taint WHERE session_id = ?").get(sessionId)) return;
      const at = this.now();
      if (o.transcriptExists || o.from === "unknown")
        return this.taint(sessionId, "history_unknown");
      db.prepare("INSERT OR IGNORE INTO born (session_id, at, parent) VALUES (?, ?, ?)").run(
        sessionId,
        at,
        o.from ?? null,
      );
      if (o.from !== undefined) {
        const p = this.state(o.from, undefined);
        if (!p.clean) this.taint(sessionId, p.why);
      }
    } catch {
    }
  }

  taint(sessionId: string, why: TaintWhy): void {
    try {
      this.db
        ?.prepare("INSERT OR IGNORE INTO taint (session_id, why, at) VALUES (?, ?, ?)")
        .run(sessionId, why, this.now());
    } catch {
    }
  }

  state(sessionId: string, records: TranscriptRecordView[] | null | undefined): Cleanliness {
    const db = this.db;
    if (!db) return { clean: false, why: "cannot_read" };
    let born: { at: number; parent: string | null } | undefined;
    let taint: { why: TaintWhy } | undefined;
    try {
      taint = db
        .prepare("SELECT why FROM taint WHERE session_id = ? ORDER BY at LIMIT 1")
        .get(sessionId) as { why: TaintWhy } | undefined;
      born = db.prepare("SELECT at, parent FROM born WHERE session_id = ?").get(sessionId) as
        { at: number; parent: string | null } | undefined;
    } catch {
      return { clean: false, why: "cannot_read" };
    }
    if (taint) return { clean: false, why: taint.why };
    if (!born) return { clean: false, why: "history_unknown" };
    if (born.parent) {
      const p = this.state(born.parent, undefined);
      if (!p.clean) return p;
    }
    if (records === null) return { clean: false, why: "cannot_read" };
    for (const r of records ?? []) {
      if (typeof r.sessionId === "string" && r.sessionId !== sessionId) {
        if (r.sessionId !== born.parent) return { clean: false, why: "copied_history" };
        continue;
      }
      const t = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
      if (Number.isFinite(t) && t < born.at - SLACK_MS && !born.parent)
        return { clean: false, why: "copied_history" };
    }
    return { clean: true };
  }
}

export function startedFrom(argv: readonly string[] | undefined): string | "unknown" | undefined {
  if (!argv) return "unknown";
  const has = (...f: string[]) =>
    argv.some((a) => f.includes(a) || f.some((x) => a.startsWith(`${x}=`)));
  if (has("--continue", "-c", "--from-pr", "--teleport")) return "unknown";
  if (!has("--fork-session")) return undefined;
  const i = argv.findIndex((a) => a === "--resume" || a === "-r");
  const eq = argv.find((a) => a.startsWith("--resume="));
  const id = eq ? eq.slice("--resume=".length) : i >= 0 ? argv[i + 1] : undefined;
  return id && !id.startsWith("-") ? id : "unknown";
}
