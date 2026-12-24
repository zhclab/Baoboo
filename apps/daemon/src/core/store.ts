// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { DELETED_USER_NAME, HANDLE_RE, type Conversation, type Message } from "@baoboo/protocol";
import type { EventFrame } from "./frames.js";
import { STORE_USER_VERSION } from "./migrate/data-version.js";
import { GATE_SENTENCES, GateRefusal } from "./migrate/gate.js";
import { dropHeldOfChat, K_ORPHAN_CARDS, parseCardIds } from "../session-bind/held-erase.js";

export interface StoredEvent {
  localId: number;
  inboxSeq: number;
  type: string;
  conversationId: string | null;
  createdAt: string;
  payload: Record<string, unknown>;
}

export interface SessionMapping {
  conversationId: string;
  cli: string;
  sessionId: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, type TEXT, name TEXT, last_seq INTEGER NOT NULL DEFAULT 0,
  last_read_seq INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, sender_id TEXT,
  revoked INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL, created_at TEXT,
  UNIQUE (conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS messages_conv_seq ON messages (conversation_id, seq);
CREATE TABLE IF NOT EXISTS events (
  local_id INTEGER PRIMARY KEY AUTOINCREMENT, inbox_seq INTEGER NOT NULL UNIQUE, type TEXT NOT NULL,
  conversation_id TEXT, created_at TEXT, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  conversation_id TEXT PRIMARY KEY, cli TEXT NOT NULL, session_id TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wake_runs (
  wake_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, cli TEXT NOT NULL, outcome TEXT, error TEXT,
  sandbox TEXT, exec_policy TEXT, degraded TEXT, exit_code INTEGER, timed_out INTEGER NOT NULL DEFAULT 0,
  resumed INTEGER NOT NULL DEFAULT 0, session_id TEXT, duration_ms INTEGER, usage TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wake_files (
  wake_id TEXT NOT NULL, path TEXT NOT NULL, tool TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (wake_id, path, tool)
);
CREATE TABLE IF NOT EXISTS usage_outbox (
  id TEXT PRIMARY KEY, dedupe_key TEXT UNIQUE, json TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS permission_map (
  claude_request_id TEXT PRIMARY KEY, baoboo_request_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS received_files (
  path TEXT PRIMARY KEY, file_id TEXT NOT NULL, message_id TEXT, conversation_id TEXT, size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL, dev TEXT, ino TEXT, created_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'saved', owner INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS received_files_msg ON received_files (message_id);
`;

const ERASED_HANDLE = "deleted";

export interface ReceivedFileRow {
  path: string;
  file_id: string;
  message_id: string | null;
  conversation_id: string | null;
  size_bytes: number;
  sha256: string;
  dev: string | null;
  ino: string | null;
  created_at: string;
  state?: ReceivedFileState;
  owner?: number;
}
export type ReceivedFileState = "writing" | "creating" | "publishing" | "split" | "saved";

const EVENT_RETENTION = 5000;
const CHAT_LEFT_PREFIX = "received-left:";

const RECEIVED_FILES_ADDED_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["state", "TEXT NOT NULL DEFAULT 'saved'"],
  ["owner", "INTEGER NOT NULL DEFAULT 0"],
];

const WAKE_RUN_ADDED_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["sender_actor_id", "TEXT"],
  ["sender_baoboo_id", "TEXT"],
  ["sender_name", "TEXT"],
  ["could_write", "INTEGER NOT NULL DEFAULT 0"],
  ["files_complete", "INTEGER NOT NULL DEFAULT 0"],
  ["record_only", "INTEGER NOT NULL DEFAULT 0"],
];

export const WAKE_FILES_CAP = 500;

export const SERVER_CAPS_KEY = "server_capabilities";

export class Store {
  readonly db: Database.Database;
  readonly file: string;

  constructor(file: string) {
    this.file = file;
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new Database(file);
    if (file !== ":memory:") {
      const uv = this.db.pragma("user_version", { simple: true });
      if (typeof uv === "number" && uv > STORE_USER_VERSION) {
        this.db.close();
        throw new GateRefusal(
          "store_newer",
          GATE_SENTENCES.storeNewer(path.basename(path.dirname(file))),
        );
      }
    }
    if (file !== ":memory:") {
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = FULL");
      try {
        fs.chmodSync(file, 0o600);
      } catch {
      }
    }
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("secure_delete = ON");
    this.db
      .transaction(() => {
        this.db.exec(SCHEMA);
        this.addWakeRunColumns();
      })
      .immediate();
  }

  private addWakeRunColumns(): void {
    const have = new Set(
      (this.db.prepare("PRAGMA table_info(wake_runs)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    for (const [col, ddl] of WAKE_RUN_ADDED_COLUMNS)
      if (!have.has(col)) this.db.exec(`ALTER TABLE wake_runs ADD COLUMN ${col} ${ddl}`);
    const got = new Set(
      (this.db.prepare("PRAGMA table_info(received_files)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    for (const [col, ddl] of RECEIVED_FILES_ADDED_COLUMNS)
      if (!got.has(col)) this.db.exec(`ALTER TABLE received_files ADD COLUMN ${col} ${ddl}`);
  }

  close(): void {
    this.db.close();
  }

  getKv(key: string): string | undefined {
    return (
      this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as
        { value: string } | undefined
    )?.value;
  }
  setKv(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }
  kvKeysWithPrefix(prefix: string): string[] {
    return (
      this.db
        .prepare("SELECT key FROM kv WHERE substr(key, 1, length(?)) = ? ORDER BY key")
        .all(prefix, prefix) as { key: string }[]
    ).map((r) => r.key);
  }
  deleteKv(key: string): void {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
  }
  claimKv(key: string, value: string): boolean {
    return (
      this.db
        .prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING")
        .run(key, value).changes === 1
    );
  }
  replaceKvIf(key: string, was: string, value: string): boolean {
    return (
      this.db.prepare("UPDATE kv SET value = ? WHERE key = ? AND value = ?").run(value, key, was)
        .changes === 1
    );
  }
  deleteKvIf(key: string, was: string): void {
    this.db.prepare("DELETE FROM kv WHERE key = ? AND value = ?").run(key, was);
  }

  getCursor(): number {
    return Number(this.getKv("inbox_seq") ?? 0);
  }
  setCursor(seq: number): void {
    this.setKv("inbox_seq", String(seq));
  }

  persistEvent(
    ev: Pick<EventFrame, "inbox_seq" | "type" | "created_at" | "conversation_id" | "payload">,
  ): boolean {
    const tx = this.db.transaction((): boolean => {
      const res = this.db
        .prepare(
          "INSERT OR IGNORE INTO events (inbox_seq, type, conversation_id, created_at, payload) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          ev.inbox_seq,
          ev.type,
          ev.conversation_id ?? null,
          ev.created_at,
          JSON.stringify(ev.payload),
        );
      const inserted = res.changes > 0;
      if (inserted) this.applyEvent(ev);
      if (ev.inbox_seq > this.getCursor()) this.setCursor(ev.inbox_seq);
      if (inserted && ev.inbox_seq % 500 === 0) {
        this.db
          .prepare("DELETE FROM events WHERE inbox_seq <= ?")
          .run(ev.inbox_seq - EVENT_RETENTION);
      }
      return inserted;
    });
    const inserted = tx();
    const m = (ev.payload as { message?: { revoked_at?: unknown } }).message;
    if (inserted && ev.type === "message.updated" && m?.revoked_at) this.checkpoint();
    return inserted;
  }

  purgeActor(actorId: string): void {
    const scrub = (text: string, directName = false): string | null => {
      let hit = false;
      const walk = (x: unknown): unknown => {
        if (Array.isArray(x)) return x.map(walk);
        if (!x || typeof x !== "object") return x;
        const o: Record<string, unknown> = {};
        const rec = x as Record<string, unknown>;
        const isActor = rec.id === actorId;
        for (const [k, v] of Object.entries(rec)) o[k] = walk(v);
        if (isActor) {
          if ("handle" in o) o.handle = ERASED_HANDLE;
          if ("display_name" in o) o.display_name = DELETED_USER_NAME;
          if ("avatar_file_id" in o) o.avatar_file_id = null;
          hit = true;
        }
        const peer = rec.peer as { id?: unknown } | undefined;
        if (directName && peer?.id === actorId && typeof o.name === "string") {
          o.name = DELETED_USER_NAME;
          hit = true;
        }
        return o;
      };
      const out = JSON.stringify(walk(JSON.parse(text)));
      return hit && out !== text ? out : null;
    };
    this.db.transaction(() => {
      const rewrite = (table: string, key: string, col: string, direct = false) => {
        const rows = this.db
          .prepare(`SELECT ${key} AS k, ${col} AS v FROM ${table} WHERE instr(${col}, ?) > 0`)
          .all(actorId) as Array<{ k: string | number; v: string }>;
        for (const r of rows) {
          const out = scrub(r.v, direct);
          if (out) this.db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${key} = ?`).run(out, r.k);
        }
      };
      rewrite("messages", "id", "json");
      rewrite("events", "local_id", "payload", true);
      rewrite("conversations", "id", "json", true);
      this.db
        .prepare(
          "UPDATE conversations SET name = ? WHERE json_extract(json, '$.peer.id') = ? AND name IS NOT NULL",
        )
        .run(DELETED_USER_NAME, actorId);
      this.db
        .prepare(
          "UPDATE wake_runs SET sender_baoboo_id = ?, sender_name = ? WHERE sender_actor_id = ?",
        )
        .run(ERASED_HANDLE, DELETED_USER_NAME, actorId);
      this.db
        .prepare(
          "DELETE FROM events WHERE type IN ('friend.request', 'friend.accepted') AND instr(payload, ?) > 0",
        )
        .run(actorId);
    })();
    this.checkpoint();
  }

  checkpoint(): void {
    if (this.file === ":memory:") return;
    try {
      this.db.pragma("wal_checkpoint(TRUNCATE)");
    } catch {
    }
  }

  private applyEvent(ev: Pick<EventFrame, "type" | "payload">): void {
    const p = ev.payload as { message?: unknown; conversation?: unknown };
    if (
      (ev.type === "message.new" || ev.type === "message.updated") &&
      p.message &&
      typeof p.message === "object"
    ) {
      this.upsertMessage(p.message as Message);
    } else if (
      ev.type === "conversation.updated" &&
      p.conversation &&
      typeof p.conversation === "object"
    ) {
      this.upsertConversation(p.conversation as Conversation);
    }
  }

  eventsAfter(localId: number, limit = 200): StoredEvent[] {
    const rows = this.db
      .prepare(
        "SELECT local_id, inbox_seq, type, conversation_id, created_at, payload FROM events WHERE local_id > ? ORDER BY local_id LIMIT ?",
      )
      .all(localId, limit) as Array<{
      local_id: number;
      inbox_seq: number;
      type: string;
      conversation_id: string | null;
      created_at: string;
      payload: string;
    }>;
    return rows.map((r) => ({
      localId: r.local_id,
      inboxSeq: r.inbox_seq,
      type: r.type,
      conversationId: r.conversation_id,
      createdAt: r.created_at,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
    }));
  }
  maxEventLocalId(): number {
    return (
      this.db.prepare("SELECT COALESCE(MAX(local_id), 0) AS m FROM events").get() as { m: number }
    ).m;
  }
  truncateEventsAfter(seq: number): void {
    this.db.prepare("DELETE FROM events WHERE inbox_seq > ?").run(seq);
  }
  eventCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS c FROM events").get() as { c: number }).c;
  }

  upsertConversation(c: Conversation): void {
    this.db
      .prepare(
        `INSERT INTO conversations (id, type, name, last_seq, last_read_seq, json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET type = excluded.type, name = excluded.name,
           last_seq = MAX(conversations.last_seq, excluded.last_seq), last_read_seq = MAX(conversations.last_read_seq, excluded.last_read_seq),
           json = excluded.json, updated_at = excluded.updated_at`,
      )
      .run(
        c.id,
        c.type ?? null,
        c.name ?? null,
        c.last_seq ?? 0,
        c.last_read_seq ?? 0,
        JSON.stringify(c),
        c.updated_at ?? null,
      );
  }
  getConversation(id: string): Conversation | undefined {
    const r = this.db.prepare("SELECT json FROM conversations WHERE id = ?").get(id) as
      { json: string } | undefined;
    return r ? (JSON.parse(r.json) as Conversation) : undefined;
  }
  knowsConversation(id: string): boolean {
    const q = (sql: string): boolean => this.db.prepare(sql).get(id) !== undefined;
    return (
      q("SELECT 1 FROM conversations WHERE id = ?") ||
      q("SELECT 1 FROM messages WHERE conversation_id = ? LIMIT 1") ||
      q("SELECT 1 FROM sessions WHERE conversation_id = ?")
    );
  }
  listConversations(): Conversation[] {
    return (
      this.db.prepare("SELECT json FROM conversations ORDER BY updated_at DESC").all() as Array<{
        json: string;
      }>
    ).map((r) => JSON.parse(r.json) as Conversation);
  }

  upsertMessage(m: Message): void {
    const revoked = m.revoked_at ? 1 : 0;
    const existing = this.db
      .prepare("SELECT revoked, json FROM messages WHERE id = ?")
      .get(m.id) as { revoked: number; json: string } | undefined;
    if (existing?.revoked && !revoked) return this.scrubEvents(m.id);
    if (existing && !revoked && m.edited_at && this.editedAtOf(existing.json) !== m.edited_at)
      this.noteEdited(m.conversation_id, m.id, m.seq, m.edited_at);
    const body = revoked ? { ...m, content: null, attachments: [], metadata: {}, mentions: [] } : m;
    this.db
      .prepare("DELETE FROM messages WHERE conversation_id = ? AND seq = ? AND id != ?")
      .run(m.conversation_id, m.seq, m.id);
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, seq, sender_id, revoked, json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, sender_id = excluded.sender_id, revoked = excluded.revoked,
           json = excluded.json, created_at = excluded.created_at`,
      )
      .run(
        m.id,
        m.conversation_id,
        m.seq,
        m.sender?.id ?? null,
        revoked,
        JSON.stringify(body),
        m.created_at,
      );
    if (revoked) this.scrubEvents(m.id);
    else if (existing) this.scrubEvents(m.id, true);
  }

  private scrubEvents(messageId: string, current = false): void {
    const tomb = this.db
      .prepare(`SELECT json FROM messages WHERE id = ?${current ? "" : " AND revoked = 1"}`)
      .get(messageId) as { json: string } | undefined;
    if (!tomb) return;
    this.db
      .prepare(
        `UPDATE events SET payload = json_set(payload, '$.message', json(?))
          WHERE type IN ('message.new', 'message.updated') AND json_extract(payload, '$.message.id') = ?`,
      )
      .run(tomb.json, messageId);
  }
  getMessage(id: string): Message | undefined {
    const r = this.db.prepare("SELECT json FROM messages WHERE id = ?").get(id) as
      { json: string } | undefined;
    return r ? (JSON.parse(r.json) as Message) : undefined;
  }
  getMessages(
    conversationId: string,
    o: { afterSeq?: number; beforeSeq?: number; limit?: number } = {},
  ): Message[] {
    const limit = o.limit ?? 30;
    const rows = this.db
      .prepare(
        `SELECT json FROM (
           SELECT json, seq FROM messages WHERE conversation_id = @c AND seq > @after AND seq < @before
           ORDER BY ${o.afterSeq !== undefined ? "seq ASC" : "seq DESC"} LIMIT @limit
         ) ORDER BY seq ASC`,
      )
      .all({
        c: conversationId,
        after: o.afterSeq ?? 0,
        before: o.beforeSeq ?? Number.MAX_SAFE_INTEGER,
        limit,
      }) as Array<{ json: string }>;
    return rows.map((r) => JSON.parse(r.json) as Message);
  }
  findAttachmentConversation(fileId: string):
    | {
        conversationId: string;
        filename: string;
        sizeBytes?: number;
        sha256?: string;
        messageId?: string;
      }
    | undefined {
    const rows = this.db
      .prepare(
        "SELECT id, conversation_id, json FROM messages WHERE json LIKE ? ORDER BY seq DESC LIMIT 20",
      )
      .all(`%${fileId}%`) as Array<{
      id: string;
      conversation_id: string;
      json: string;
    }>;
    for (const r of rows) {
      const m = JSON.parse(r.json) as Message;
      const a = m.attachments?.find((x) => x.file_id === fileId);
      if (a)
        return {
          conversationId: r.conversation_id,
          filename: a.filename,
          ...(typeof a.size_bytes === "number" ? { sizeBytes: a.size_bytes } : {}),
          ...(typeof a.sha256 === "string" ? { sha256: a.sha256 } : {}),
          messageId: r.id,
        };
    }
    return undefined;
  }

  addReceivedFile(r: Omit<ReceivedFileRow, "created_at">): void {
    this.db
      .prepare(
        `INSERT INTO received_files (path, file_id, message_id, conversation_id, size_bytes, sha256, dev, ino, created_at, state, owner)
         VALUES (@path, @file_id, @message_id, @conversation_id, @size_bytes, @sha256, @dev, @ino, @created_at, @state, @owner)
         ON CONFLICT(path) DO UPDATE SET file_id = excluded.file_id, message_id = excluded.message_id,
           conversation_id = excluded.conversation_id, size_bytes = excluded.size_bytes, sha256 = excluded.sha256,
           dev = excluded.dev, ino = excluded.ino, created_at = excluded.created_at, state = excluded.state,
           owner = excluded.owner`,
      )
      .run({
        path: r.path,
        file_id: r.file_id,
        message_id: r.message_id,
        conversation_id: r.conversation_id,
        size_bytes: r.size_bytes,
        sha256: r.sha256,
        dev: r.dev,
        ino: r.ino,
        created_at: new Date().toISOString(),
        state: r.state ?? "saved",
        owner: r.owner ?? 0,
      });
  }
  atomically<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }
  changeReceivedFiles(
    add: ReadonlyArray<Omit<ReceivedFileRow, "created_at">>,
    drop: readonly string[] = [],
  ): void {
    this.db.transaction(() => {
      for (const p of drop) this.dropReceivedFile(p);
      for (const r of add) this.addReceivedFile(r);
    })();
  }
  recalledReceivedFiles(messageId?: string): ReceivedFileRow[] {
    return this.db
      .prepare(
        `SELECT r.* FROM received_files r JOIN messages m ON m.id = r.message_id
          WHERE m.revoked = 1 ${messageId !== undefined ? "AND m.id = ?" : ""}`,
      )
      .all(...(messageId !== undefined ? [messageId] : [])) as ReceivedFileRow[];
  }
  isMessageRecalled(messageId: string): boolean | undefined {
    const r = this.db.prepare("SELECT revoked FROM messages WHERE id = ?").get(messageId) as
      { revoked: number } | undefined;
    return r === undefined ? undefined : r.revoked === 1;
  }
  receivedFiles(): ReceivedFileRow[] {
    return this.db.prepare("SELECT * FROM received_files").all() as ReceivedFileRow[];
  }
  dropReceivedFile(p: string): void {
    this.db.prepare("DELETE FROM received_files WHERE path = ?").run(p);
  }

  setSession(m: SessionMapping): void {
    this.db
      .prepare(
        `INSERT INTO sessions (conversation_id, cli, session_id, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET cli = excluded.cli, session_id = excluded.session_id, updated_at = excluded.updated_at`,
      )
      .run(m.conversationId, m.cli, m.sessionId, new Date().toISOString());
  }
  getSession(conversationId: string): SessionMapping | undefined {
    const r = this.db
      .prepare("SELECT conversation_id, cli, session_id FROM sessions WHERE conversation_id = ?")
      .get(conversationId) as
      { conversation_id: string; cli: string; session_id: string } | undefined;
    return r
      ? { conversationId: r.conversation_id, cli: r.cli, sessionId: r.session_id }
      : undefined;
  }
  deleteSession(conversationId: string): void {
    this.db.prepare("DELETE FROM sessions WHERE conversation_id = ?").run(conversationId);
  }
  dropConversationSession(conversationId: string): void {
    this.db.transaction(() => {
      this.deleteSession(conversationId);
      for (const p of ["ctx_seen:", "ctx_handled:", "ctx_senders:"])
        for (const k of this.kvKeysWithPrefix(`${p}${conversationId}:`)) this.deleteKv(k);
      this.setKv(`ctx_epoch:${conversationId}`, String(this.sessionEpoch(conversationId) + 1));
    })();
  }
  dropConversation(conversationId: string): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(conversationId);
      this.db.prepare("DELETE FROM events WHERE conversation_id = ?").run(conversationId);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(conversationId);
      this.db
        .prepare(
          "DELETE FROM wake_files WHERE wake_id IN (SELECT wake_id FROM wake_runs WHERE conversation_id = ?)",
        )
        .run(conversationId);
      this.db
        .prepare("UPDATE wake_runs SET error = NULL WHERE conversation_id = ?")
        .run(conversationId);
      this.dropConversationSession(conversationId);
      this.setKv(`${CHAT_LEFT_PREFIX}${conversationId}`, new Date().toISOString());
      const cards = dropHeldOfChat(this.db, conversationId);
      if (cards.length > 0) {
        const open = parseCardIds(this.getKv(K_ORPHAN_CARDS));
        this.setKv(K_ORPHAN_CARDS, JSON.stringify([...new Set([...open, ...cards])]));
      }
    })();
    this.checkpoint();
  }
  leftChats(): string[] {
    return this.kvKeysWithPrefix(CHAT_LEFT_PREFIX).map((k) => k.slice(CHAT_LEFT_PREFIX.length));
  }
  chatLeft(conversationId: string): boolean {
    return (
      this.getKv(`${CHAT_LEFT_PREFIX}${conversationId}`) !== undefined &&
      this.getConversation(conversationId) === undefined
    );
  }
  clearChatLeft(conversationId: string): void {
    this.deleteKv(`${CHAT_LEFT_PREFIX}${conversationId}`);
  }
  receivedFilesOfConversation(conversationId: string): ReceivedFileRow[] {
    return this.db
      .prepare("SELECT * FROM received_files WHERE conversation_id = ?")
      .all(conversationId) as ReceivedFileRow[];
  }
  conversationIds(): string[] {
    return (this.db.prepare("SELECT id FROM conversations").all() as Array<{ id: string }>).map(
      (r) => r.id,
    );
  }
  dropAllSessions(): void {
    this.db.transaction(() => {
      const convs = new Set<string>();
      for (const r of this.db.prepare("SELECT conversation_id FROM sessions").all() as Array<{
        conversation_id: string;
      }>)
        convs.add(r.conversation_id);
      for (const p of ["ctx_seen:", "ctx_handled:", "ctx_senders:"])
        for (const k of this.kvKeysWithPrefix(p)) {
          const c = k.slice(p.length).split(":")[0];
          if (c) convs.add(c);
        }
      for (const c of convs) this.dropConversationSession(c);
    })();
  }
  sessionEpoch(conversationId: string): number {
    const n = Number(this.getKv(`ctx_epoch:${conversationId}`));
    return Number.isFinite(n) ? n : 0;
  }

  recordWakeRun(r: {
    wakeId: string;
    conversationId: string;
    cli: string;
    outcome?: string;
    error?: string;
    sandbox: string;
    execPolicy: string;
    degraded?: string;
    exitCode?: number | null;
    timedOut?: boolean;
    resumed?: boolean;
    sessionId?: string;
    durationMs?: number;
    usage?: unknown;
    sender?: { actorId: string; baobooId?: string; name?: string };
    couldWrite?: boolean;
    filesComplete?: boolean;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO wake_runs (wake_id, conversation_id, cli, outcome, error, sandbox, exec_policy, degraded,
           exit_code, timed_out, resumed, session_id, duration_ms, usage, created_at,
           sender_actor_id, sender_baoboo_id, sender_name, could_write, files_complete)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.wakeId,
        r.conversationId,
        r.cli,
        r.outcome ?? null,
        r.error ?? null,
        r.sandbox,
        r.execPolicy,
        r.degraded ?? null,
        r.exitCode ?? null,
        r.timedOut ? 1 : 0,
        r.resumed ? 1 : 0,
        r.sessionId ?? null,
        r.durationMs ?? null,
        r.usage ? JSON.stringify(r.usage) : null,
        new Date().toISOString(),
        r.sender?.actorId ?? null,
        r.sender?.baobooId ?? null,
        r.sender?.name ?? null,
        r.couldWrite ? 1 : 0,
        r.filesComplete ? 1 : 0,
      );
  }
  startFriendRun(r: {
    wakeId: string;
    conversationId: string;
    cli: string;
    sender: { actorId: string; baobooId?: string; name?: string };
    execPolicy: string;
    couldWrite: boolean;
  }): void {
    try {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO wake_runs (wake_id, conversation_id, cli, sandbox, exec_policy, created_at,
             sender_actor_id, sender_baoboo_id, sender_name, could_write, record_only)
           VALUES (?, ?, ?, 'none', ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(
          r.wakeId,
          r.conversationId,
          r.cli,
          r.execPolicy,
          new Date().toISOString(),
          r.sender.actorId,
          r.sender.baobooId ?? null,
          r.sender.name ?? null,
          r.couldWrite ? 1 : 0,
        );
    } catch {
    }
  }
  endWakeRun(wakeId: string, outcome: string): void {
    try {
      const row = this.db
        .prepare("SELECT created_at FROM wake_runs WHERE wake_id = ? AND outcome IS NULL")
        .get(wakeId) as { created_at: string } | undefined;
      if (!row) return;
      this.db
        .prepare("UPDATE wake_runs SET outcome = ?, duration_ms = ?, usage = ? WHERE wake_id = ?")
        .run(
          outcome,
          Math.max(0, Date.now() - Date.parse(row.created_at)),
          this.taskUsage(wakeId) ?? null,
          wakeId,
        );
    } catch {
    }
  }
  private taskUsage(wakeId: string): string | undefined {
    try {
      const t = this.db
        .prepare("SELECT usage_json FROM task WHERE wake_id = ? ORDER BY admitted_at DESC LIMIT 1")
        .get(wakeId) as { usage_json: string | null } | undefined;
      if (!t?.usage_json) return undefined;
      const u = JSON.parse(t.usage_json) as Record<string, unknown>;
      const out: Record<string, number> = {};
      const put = (k: string, ...from: unknown[]): void => {
        const v = from.find((x) => typeof x === "number");
        if (typeof v === "number") out[k] = v;
      };
      put("input_tokens", u.input_tokens);
      put("output_tokens", u.output_tokens);
      put("cached_input_tokens", u.cached_input_tokens, u.cache_read_input_tokens);
      put("cache_write_tokens", u.cache_write_tokens, u.cache_creation_input_tokens);
      return Object.keys(out).length ? JSON.stringify(out) : undefined;
    } catch {
      return undefined;
    }
  }
  recordWakeFile(wakeId: string, filePath: string, tool: string): void {
    const n = (
      this.db.prepare("SELECT COUNT(*) AS n FROM wake_files WHERE wake_id = ?").get(wakeId) as {
        n: number;
      }
    ).n;
    if (n >= WAKE_FILES_CAP) return;
    this.db
      .prepare("INSERT OR IGNORE INTO wake_files (wake_id, path, tool, at) VALUES (?, ?, ?, ?)")
      .run(wakeId, filePath, tool, new Date().toISOString());
  }
  wakeFiles(wakeId: string): Array<{ path: string; tool: string }> {
    return this.db
      .prepare("SELECT path, tool FROM wake_files WHERE wake_id = ? ORDER BY at, rowid")
      .all(wakeId) as Array<{ path: string; tool: string }>;
  }
  getWakeRun(wakeId: string):
    | {
        wake_id: string;
        cli: string;
        outcome: string | null;
        sandbox: string;
        degraded: string | null;
        usage: string | null;
      }
    | undefined {
    return this.db.prepare("SELECT * FROM wake_runs WHERE wake_id = ?").get(wakeId) as never;
  }

  outboxAdd(id: string, json: unknown, dedupeKey?: string): boolean {
    const r = this.db
      .prepare(
        "INSERT OR IGNORE INTO usage_outbox (id, dedupe_key, json, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, dedupeKey ?? null, JSON.stringify(json), new Date().toISOString());
    return r.changes > 0;
  }
  outboxBatch(limit: number): Array<{ id: string; json: unknown; attempts: number }> {
    return (
      this.db
        .prepare("SELECT id, json, attempts FROM usage_outbox ORDER BY created_at, rowid LIMIT ?")
        .all(limit) as Array<{ id: string; json: string; attempts: number }>
    ).map((r) => ({ id: r.id, json: JSON.parse(r.json) as unknown, attempts: r.attempts }));
  }
  outboxDelete(ids: string[]): void {
    const del = this.db.prepare("DELETE FROM usage_outbox WHERE id = ?");
    this.db.transaction(() => {
      for (const id of ids) del.run(id);
    })();
  }
  outboxBump(ids: string[]): void {
    const up = this.db.prepare("UPDATE usage_outbox SET attempts = attempts + 1 WHERE id = ?");
    this.db.transaction(() => {
      for (const id of ids) up.run(id);
    })();
  }
  outboxCount(): number {
    return (this.db.prepare("SELECT count(*) AS n FROM usage_outbox").get() as { n: number }).n;
  }
  outboxTrim(maxRows: number, maxAgeMs: number): number {
    const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
    const a = this.db.prepare("DELETE FROM usage_outbox WHERE created_at < ?").run(cutoff).changes;
    const over = this.outboxCount() - maxRows;
    const b =
      over > 0
        ? this.db
            .prepare(
              "DELETE FROM usage_outbox WHERE id IN (SELECT id FROM usage_outbox ORDER BY created_at, rowid LIMIT ?)",
            )
            .run(over).changes
        : 0;
    return a + b;
  }
  localUsageSince(sinceIso: string): {
    tokens: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    active_ms: number;
    wakes: number;
    errors: number;
  } {
    const rows = this.db
      .prepare("SELECT outcome, duration_ms, usage FROM wake_runs WHERE created_at >= ?")
      .all(sinceIso) as Array<{
      outcome: string | null;
      duration_ms: number | null;
      usage: string | null;
    }>;
    const t = {
      tokens: 0,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      active_ms: 0,
      wakes: rows.length,
      errors: 0,
    };
    for (const r of rows) {
      if (r.outcome === "error") t.errors++;
      t.active_ms += r.duration_ms ?? 0;
      if (!r.usage) continue;
      const u = JSON.parse(r.usage) as Record<string, number | undefined>;
      t.input_tokens += u.input_tokens ?? 0;
      t.output_tokens += u.output_tokens ?? 0;
      t.cache_read_tokens += u.cached_input_tokens ?? 0;
      t.cache_write_tokens += u.cache_write_tokens ?? 0;
    }
    t.tokens = t.input_tokens + t.output_tokens + t.cache_write_tokens;
    return t;
  }

  getSeen(conversationId: string, sessionId: string): { hwm: number; extra: number[] } {
    const raw = this.getKv(`ctx_seen:${conversationId}:${sessionId}`);
    if (!raw) return { hwm: 0, extra: [] };
    try {
      const j = JSON.parse(raw) as { hwm?: number; extra?: number[] };
      return { hwm: j.hwm ?? 0, extra: j.extra ?? [] };
    } catch {
      return { hwm: 0, extra: [] };
    }
  }
  setSeen(conversationId: string, sessionId: string, hwm: number, extra: number[] = []): void {
    this.setKv(
      `ctx_seen:${conversationId}:${sessionId}`,
      JSON.stringify({ hwm, extra: extra.filter((q) => q > hwm).slice(-200) }),
    );
  }
  private editedAtOf(json: string): string | null {
    try {
      return (JSON.parse(json) as { edited_at?: string | null }).edited_at ?? null;
    } catch {
      return null;
    }
  }
  private noteEdited(conversationId: string, id: string, seq: number, editedAt: string): void {
    const list = this.editedFlags(conversationId).filter((f) => f.id !== id);
    list.push({ id, seq, edited_at: editedAt });
    this.setKv(`edited_flag:${conversationId}`, JSON.stringify(list.slice(-50)));
  }
  editedFlags(conversationId: string): Array<{ id: string; seq: number; edited_at: string }> {
    try {
      const j = JSON.parse(this.getKv(`edited_flag:${conversationId}`) ?? "[]") as unknown;
      return Array.isArray(j)
        ? j.filter(
            (f): f is { id: string; seq: number; edited_at: string } =>
              !!f &&
              typeof f.id === "string" &&
              typeof f.seq === "number" &&
              typeof f.edited_at === "string",
          )
        : [];
    } catch {
      return [];
    }
  }
  private editedShown(conversationId: string, sessionId: string): Record<string, string> {
    try {
      return JSON.parse(
        this.getKv(`edited_shown:${conversationId}:${sessionId}`) ?? "{}",
      ) as Record<string, string>;
    } catch {
      return {};
    }
  }
  editedUnseen(conversationId: string, sessionId: string) {
    const shown = this.editedShown(conversationId, sessionId);
    return this.editedFlags(conversationId).filter((f) => shown[f.id] !== f.edited_at);
  }
  markEditedShown(
    conversationId: string,
    sessionId: string,
    items: ReadonlyArray<{ id: string; edited_at: string }>,
  ): void {
    if (items.length === 0) return;
    const shown = this.editedShown(conversationId, sessionId);
    for (const i of items) shown[i.id] = i.edited_at;
    const keep = Object.entries(shown).slice(-100);
    this.setKv(
      `edited_shown:${conversationId}:${sessionId}`,
      JSON.stringify(Object.fromEntries(keep)),
    );
  }
  recordShown(
    conversationId: string,
    sessionId: string,
    items: ReadonlyArray<{ id: string; edited_at: string | null }>,
  ): void {
    if (items.length === 0) return;
    const key = `ctx_shown:${conversationId}:${sessionId}`;
    let shown: Record<string, string>;
    try {
      shown = JSON.parse(this.getKv(key) ?? "{}") as Record<string, string>;
    } catch {
      shown = {};
    }
    for (const i of items) {
      delete shown[i.id];
      shown[i.id] = i.edited_at ?? "";
    }
    this.setKv(key, JSON.stringify(Object.fromEntries(Object.entries(shown).slice(-200))));
  }
  editedAfterShown(conversationId: string, sessionId: string) {
    let shown: Record<string, string> = {};
    try {
      shown = JSON.parse(this.getKv(`ctx_shown:${conversationId}:${sessionId}`) ?? "{}") as Record<
        string,
        string
      >;
    } catch {
      shown = {};
    }
    return this.editedFlags(conversationId).filter(
      (f) => shown[f.id] !== undefined && shown[f.id] !== f.edited_at,
    );
  }
  retractedAfterShown(conversationId: string, sessionId: string): string[] {
    let shown: Record<string, string>;
    try {
      shown = JSON.parse(this.getKv(`ctx_shown:${conversationId}:${sessionId}`) ?? "{}") as Record<
        string,
        string
      >;
    } catch {
      shown = {};
    }
    return Object.entries(shown)
      .filter(([id, v]) => v !== RETRACTED_MARK && !!this.getMessage(id)?.revoked_at)
      .map(([id]) => id);
  }
  getSeenSeq(conversationId: string, sessionId: string): number {
    return this.getSeen(conversationId, sessionId).hwm;
  }

  mapPermission(claudeRequestId: string, baobooRequestId: string): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO permission_map (claude_request_id, baoboo_request_id, created_at) VALUES (?, ?, ?)",
      )
      .run(claudeRequestId, baobooRequestId, new Date().toISOString());
  }
  recentPermissionRequests(iso: string): string[] {
    return (
      this.db
        .prepare("SELECT baoboo_request_id FROM permission_map WHERE created_at > ?")
        .all(iso) as Array<{ baoboo_request_id: string }>
    ).map((r) => r.baoboo_request_id);
  }
  getPermissionMap(claudeRequestId: string): string | undefined {
    return (
      this.db
        .prepare("SELECT baoboo_request_id FROM permission_map WHERE claude_request_id = ?")
        .get(claudeRequestId) as { baoboo_request_id: string } | undefined
    )?.baoboo_request_id;
  }
}

export const RETRACTED_MARK = "\u0000retracted";

const K_HANDLED_SEQ = "addfriend1.handled_seq";
const K_RESYNC_CHECK = "addfriend1.resync_check";

export function readHandledSeq(store: Pick<Store, "getKv">): number | undefined {
  const v = Number(store.getKv(K_HANDLED_SEQ));
  return store.getKv(K_HANDLED_SEQ) !== undefined && Number.isInteger(v) && v >= 0 ? v : undefined;
}

export class HandledPlace {
  private readonly running = new Map<number, number>();
  private written: number | undefined;
  constructor(private readonly store: Store) {
    this.written = readHandledSeq(store);
  }

  started(seq: number): void {
    this.running.set(seq, (this.running.get(seq) ?? 0) + 1);
  }
  finished(seq: number): void {
    const n = (this.running.get(seq) ?? 1) - 1;
    if (n > 0) this.running.set(seq, n);
    else this.running.delete(seq);
    this.sync();
  }

  resyncCheckPending(head: number): void {
    const cur = this.resyncCheck();
    this.store.setKv(K_RESYNC_CHECK, String(cur === undefined ? head : Math.min(cur, head)));
  }
  resyncCheckDone(): void {
    this.store.setKv(K_RESYNC_CHECK, "");
    this.sync();
  }
  resyncCheck(): number | undefined {
    const raw = this.store.getKv(K_RESYNC_CHECK);
    const v = Number(raw);
    return raw && Number.isInteger(v) && v >= 0 ? v : undefined;
  }

  sync(): number {
    let v = this.running.size > 0 ? Math.min(...this.running.keys()) - 1 : this.store.getCursor();
    const check = this.resyncCheck();
    if (check !== undefined) v = Math.min(v, Math.max(0, check - 1));
    if (v !== this.written) {
      this.store.setKv(K_HANDLED_SEQ, String(v));
      this.written = v;
    }
    return v;
  }

  unfinished(): Array<{
    seq: number;
    kind: "removed" | "restored";
    friendId: string;
    reason: string;
    removedSeq?: number;
    ownerRemoved?: { baoboo_id: string };
    requestId?: string;
  }> {
    const from = readHandledSeq(this.store);
    if (from === undefined) {
      this.sync();
      return [];
    }
    const rows = this.store.db
      .prepare(
        "SELECT inbox_seq, type, payload FROM events WHERE type IN ('friend.removed', 'friend.restored') AND inbox_seq > ? ORDER BY inbox_seq",
      )
      .all(from) as Array<{ inbox_seq: number; type: string; payload: string }>;
    const out: ReturnType<HandledPlace["unfinished"]> = [];
    for (const r of rows) {
      let p: {
        friend_id?: unknown;
        reason?: unknown;
        owner_removed?: unknown;
        request_id?: unknown;
        removed_seq?: unknown;
      };
      try {
        p = JSON.parse(r.payload) as typeof p;
      } catch {
        continue;
      }
      if (typeof p.friend_id !== "string") continue;
      if (r.type === "friend.restored") {
        if (Number.isSafeInteger(p.removed_seq))
          out.push({
            seq: r.inbox_seq,
            kind: "restored",
            friendId: p.friend_id.toLowerCase(),
            reason: "restored",
            removedSeq: p.removed_seq as number,
          });
        continue;
      }
      out.push({
        seq: r.inbox_seq,
        kind: "removed",
        friendId: p.friend_id.toLowerCase(),
        reason: String(p.reason ?? ""),
        ...(ownerRemovedOf(p.owner_removed)
          ? { ownerRemoved: ownerRemovedOf(p.owner_removed)! }
          : {}),
        ...(typeof p.request_id === "string" ? { requestId: p.request_id } : {}),
      });
    }
    return out;
  }
}
export function ownerRemovedOf(v: unknown): { baoboo_id: string } | undefined {
  const id = (v as { baoboo_id?: unknown } | null | undefined)?.baoboo_id;
  return typeof id === "string" && HANDLE_RE.test(id) ? { baoboo_id: id } : undefined;
}
