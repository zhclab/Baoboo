// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Store } from "../core/store.js";
import { realpathOrNearest } from "../mcp/files.js";
import {
  loadAreaPins,
  loadPin,
  pinArea,
  pinRoots,
  storeAreaPins,
  storePin,
  type AreaIdentityInput,
  type AreaPins,
  type RootSpec,
  type PinnedRoot,
} from "../core/path-identity.js";
import type { BindingMode } from "@baoboo/protocol";
import type { BoundSession } from "./types.js";
import { HELD_SCRUB, K_ORPHAN_CARDS, parseCardIds, relayTextMark } from "./held-erase.js";

import type { PermissionRestore } from "./effects.js";
import type { OwedRestore } from "./owed-restore.js";

export interface InstructionRestore {
  file: string;
  createdFile: boolean;
  holder?: string;
}

export interface BindingRecord extends BoundSession {
  confirmed: boolean;
  aiName?: string;
  options: { instructions: boolean };
  restore: { instructions?: InstructionRestore; permissions?: PermissionRestore };
  paused?: { reason: string; at: string };
  stopped?: { at: string };
  shareFromSeq?: number;
  requestId?: string;
  requestedAt?: string;
  expiresAt?: string;
}

export type DeliveryState = "queued" | "active" | "injecting" | "injected" | "done";

export interface DeliveryRow {
  wake_id: string;
  conversation_id: string;
  session_id: string;
  nonce: string;
  state: DeliveryState;
  role: string;
  chat_id: string;
  deny_paths: string[];
  workdir: string;
  offset: number;
  injected_at: string | null;
  tool_replied: boolean;
  tool_message_id: string | null;
  client_msg_id: string | null;
  delivery: string | null;
  outcome: string | null;
  created_at: string;
  message_id: string | null;
  mode: string;
  kind: string;
  fence_closed: boolean;
  folded_into?: string | null;
}

export interface HeldRow {
  id: string;
  wake_id: string | null;
  chat_id: string;
  conversation_id: string;
  kind: "secret" | "file" | "notice";
  text: string | null;
  file_path: string | null;
  reply_to: string | null;
  mentions: string[];
  detail: string;
  state: "pending" | "asked" | "allowed" | "denied" | "sent";
  request_id: string | null;
  created_at: string;
  content_sha?: string | null;
}

function heldOf(raw: unknown): HeldRow {
  const r = raw as Omit<HeldRow, "mentions"> & { mentions?: string | null };
  let mentions: string[] = [];
  try {
    const p: unknown = JSON.parse(r.mentions ?? "[]");
    if (Array.isArray(p)) mentions = p.filter((x): x is string => typeof x === "string");
  } catch {
  }
  return { ...r, mentions };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bind_delivery (
  wake_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, session_id TEXT NOT NULL, nonce TEXT NOT NULL,
  state TEXT NOT NULL, role TEXT NOT NULL, chat_id TEXT NOT NULL, deny_paths TEXT NOT NULL DEFAULT '[]',
  workdir TEXT NOT NULL DEFAULT '', offset INTEGER NOT NULL DEFAULT 0, injected_at TEXT,
  tool_replied INTEGER NOT NULL DEFAULT 0, tool_message_id TEXT, client_msg_id TEXT, delivery TEXT, outcome TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bind_delivery_state ON bind_delivery (state);
CREATE TABLE IF NOT EXISTS bind_relay (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bind_held (
  id TEXT PRIMARY KEY, wake_id TEXT, chat_id TEXT NOT NULL, conversation_id TEXT NOT NULL, kind TEXT NOT NULL,
  text TEXT, file_path TEXT, reply_to TEXT, detail TEXT NOT NULL, state TEXT NOT NULL, request_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bind_nonce (
  nonce TEXT PRIMARY KEY, wake_id TEXT NOT NULL, at INTEGER NOT NULL
);
`;

export const NONCE_KEEP = 50_000;

const RELAY_KEEP_MS = 24 * 3_600_000;

const K_BINDING = "bind.binding";
const K_PENDING = "bind.pending";
const K_OWED = "bind.owed_restore";
const K_FOLDED = "bind.folded.";
interface RawDelivery extends Omit<DeliveryRow, "deny_paths" | "tool_replied" | "fence_closed"> {
  deny_paths: string;
  tool_replied: number;
  fence_closed: number;
}

export interface DeliveryPins {
  project: PinnedRoot | undefined;
  area: AreaPins | undefined;
  denyReal: string[];
  fileRoots?: PinnedRoot[];
}

export class BindStore {
  constructor(
    private readonly store: Store,
    private readonly opts: {
      area?: () => AreaIdentityInput | undefined;
      fileRoots?: () => readonly RootSpec[];
    } = {},
  ) {
    store.db.exec(SCHEMA);
    const cols = (
      store.db.prepare("PRAGMA table_info(bind_delivery)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    const add = (name: string, ddl: string): void => {
      if (!cols.includes(name)) store.db.exec(`ALTER TABLE bind_delivery ADD COLUMN ${ddl}`);
    };
    add("message_id", "message_id TEXT");
    add("mode", "mode TEXT NOT NULL DEFAULT 'collaborate'");
    add("kind", "kind TEXT NOT NULL DEFAULT 'live'");
    add("fence_closed", "fence_closed INTEGER NOT NULL DEFAULT 0");
    add("wd_pin", "wd_pin TEXT");
    add("area_pin", "area_pin TEXT");
    add("deny_real", "deny_real TEXT");
    add("roots_pin", "roots_pin TEXT");
    store.db.exec("CREATE INDEX IF NOT EXISTS bind_delivery_msg ON bind_delivery (message_id)");
    const heldCols = (
      store.db.prepare("PRAGMA table_info(bind_held)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!heldCols.includes("content_sha"))
      store.db.exec("ALTER TABLE bind_held ADD COLUMN content_sha TEXT");
    const relayCols = (
      store.db.prepare("PRAGMA table_info(bind_relay)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!heldCols.includes("mentions"))
      store.db.exec("ALTER TABLE bind_held ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]'");
    if (!relayCols.includes("writer_pid"))
      store.db.exec("ALTER TABLE bind_relay ADD COLUMN writer_pid INTEGER");
    this.retireStaleRelay();
  }

  private retireStaleRelay(): void {
    const stale = "state IN ('pending','writing') AND created_at < ?";
    const cutoff = new Date(Date.now() - RELAY_KEEP_MS).toISOString();
    if (!this.store.db.prepare(`SELECT 1 FROM bind_relay WHERE ${stale} LIMIT 1`).get(cutoff))
      return;
    this.store.db
      .prepare(`UPDATE bind_relay SET state = 'abandoned', text = '' WHERE ${stale}`)
      .run(cutoff);
    this.erased();
  }

  getBinding(): BindingRecord | undefined {
    return this.json<BindingRecord>(K_BINDING);
  }
  setBinding(b: BindingRecord): void {
    this.store.setKv(K_BINDING, JSON.stringify(b));
  }
  getOwed(): OwedRestore[] {
    return this.json<OwedRestore[]>(K_OWED) ?? [];
  }
  setOwed(o: OwedRestore[]): void {
    this.store.setKv(K_OWED, JSON.stringify(o));
  }
  damaged(): boolean {
    return [K_BINDING, K_OWED].some((k) => {
      const raw = this.store.getKv(k);
      try {
        if (raw) JSON.parse(raw);
        return false;
      } catch {
        return true;
      }
    });
  }
  clearBinding(): void {
    this.store.db.prepare("DELETE FROM kv WHERE key = ?").run(K_BINDING);
  }
  getPending(): BindingRecord | undefined {
    return this.json<BindingRecord>(K_PENDING);
  }
  setPending(b: BindingRecord): void {
    this.store.setKv(K_PENDING, JSON.stringify(b));
  }
  clearPending(): void {
    this.store.db.prepare("DELETE FROM kv WHERE key = ?").run(K_PENDING);
  }
  private json<T>(key: string): T | undefined {
    const raw = this.store.getKv(key);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  private fromRaw(r: RawDelivery | undefined): DeliveryRow | undefined {
    if (!r) return undefined;
    let deny: string[] = [];
    try {
      deny = JSON.parse(r.deny_paths) as string[];
    } catch {
    }
    return {
      ...r,
      deny_paths: deny,
      tool_replied: r.tool_replied === 1,
      fence_closed: r.fence_closed === 1,
      folded_into: r.kind === "fork" ? (this.store.getKv(K_FOLDED + r.wake_id) ?? null) : null,
    };
  }
  getDelivery(wakeId: string): DeliveryRow | undefined {
    return this.fromRaw(
      this.store.db.prepare("SELECT * FROM bind_delivery WHERE wake_id = ?").get(wakeId) as
        RawDelivery | undefined,
    );
  }
  insertDelivery(
    r: Omit<
      DeliveryRow,
      | "tool_replied"
      | "tool_message_id"
      | "delivery"
      | "outcome"
      | "injected_at"
      | "client_msg_id"
      | "message_id"
      | "mode"
      | "kind"
      | "fence_closed"
      | "folded_into"
    > & {
      client_msg_id?: string;
      message_id?: string | null;
      mode?: string;
      kind?: string;
      folded_into?: string;
    },
  ): boolean {
    const wd = r.workdir ? storePin(pinRoots([r.workdir])[0]!) : undefined;
    const area = this.opts.area?.();
    const pins = {
      wd: wd ? JSON.stringify(wd) : null,
      area: area ? storeAreaPins(pinArea(area)) : null,
      deny: r.deny_paths.map((d) => realpathOrNearest(d)),
      roots: (() => {
        const fr = this.opts.fileRoots?.();
        if (fr === undefined) return null;
        return JSON.stringify(pinRoots(fr).flatMap((p) => storePin(p) ?? []));
      })(),
    };
    const res = this.store.db
      .prepare(
        `INSERT OR IGNORE INTO bind_delivery (wake_id, conversation_id, session_id, nonce, state, role, chat_id, deny_paths, workdir, offset, client_msg_id, created_at, message_id, mode, kind, wd_pin, area_pin, deny_real, roots_pin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.wake_id,
        r.conversation_id,
        r.session_id,
        r.nonce,
        r.state,
        r.role,
        r.chat_id,
        JSON.stringify(r.deny_paths),
        r.workdir,
        r.offset,
        r.client_msg_id ?? null,
        r.created_at,
        r.message_id ?? null,
        r.mode ?? "collaborate",
        r.kind ?? "live",
        pins.wd,
        pins.area,
        JSON.stringify(pins.deny),
        pins.roots,
      );
    if (res.changes > 0 && r.folded_into) this.store.setKv(K_FOLDED + r.wake_id, r.folded_into);
    return res.changes > 0;
  }
  updateDelivery(
    wakeId: string,
    patch: Partial<
      Pick<
        DeliveryRow,
        | "state"
        | "offset"
        | "injected_at"
        | "delivery"
        | "outcome"
        | "tool_message_id"
        | "client_msg_id"
        | "nonce"
      >
    >,
  ): void {
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    if (keys.length === 0) return;
    this.store.db
      .prepare(
        `UPDATE bind_delivery SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE wake_id = ?`,
      )
      .run(...keys.map((k) => patch[k] ?? null), wakeId);
    if (patch.state === "done") this.unfold(wakeId);
    if (patch.state === "done" || patch.outcome !== undefined)
      this.store.endWakeRun(
        wakeId,
        patch.outcome === "disconnected" ? "stopped" : (patch.outcome ?? "no_reply"),
      );
  }
  private unfold(wakeId: string): void {
    this.store.db.prepare("DELETE FROM kv WHERE key = ?").run(K_FOLDED + wakeId);
  }
  deliveryPins(wakeId: string): DeliveryPins | undefined {
    const r = this.store.db
      .prepare("SELECT wd_pin, area_pin, deny_real, roots_pin FROM bind_delivery WHERE wake_id = ?")
      .get(wakeId) as
      | {
          wd_pin: string | null;
          area_pin: string | null;
          deny_real: string | null;
          roots_pin: string | null;
        }
      | undefined;
    if (!r) return undefined;
    const parse = (t: string | null): unknown => {
      if (!t) return undefined;
      try {
        return JSON.parse(t) as unknown;
      } catch {
        return undefined;
      }
    };
    const deny = parse(r.deny_real);
    const roots = parse(r.roots_pin);
    return {
      ...(Array.isArray(roots) ? { fileRoots: roots.flatMap((v) => loadPin(v) ?? []) } : {}),
      project: loadPin(parse(r.wd_pin)),
      area: loadAreaPins(r.area_pin),
      denyReal: Array.isArray(deny) ? deny.filter((d): d is string => typeof d === "string") : [],
    };
  }
  markToolReplied(wakeId: string, messageId: string | null): void {
    this.store.db
      .prepare(
        "UPDATE bind_delivery SET tool_replied = 1, tool_message_id = ? WHERE wake_id = ? AND tool_replied = 0",
      )
      .run(messageId, wakeId);
  }
  inFlightFor(sessionId: string): DeliveryRow | undefined {
    return this.fromRaw(
      this.store.db
        .prepare(
          "SELECT * FROM bind_delivery WHERE session_id = ? AND state IN ('injecting','injected') ORDER BY created_at DESC LIMIT 1",
        )
        .get(sessionId) as RawDelivery | undefined,
    );
  }
  fencedAllFor(sessionId: string): DeliveryRow[] {
    return (
      this.store.db
        .prepare(
          "SELECT * FROM bind_delivery WHERE session_id = ? AND kind = 'live' AND fence_closed = 0 AND (injected_at IS NOT NULL OR state IN ('injecting','injected')) ORDER BY created_at DESC, rowid DESC",
        )
        .all(sessionId) as RawDelivery[]
    ).map((r) => this.fromRaw(r)!);
  }
  fencedAll(): DeliveryRow[] {
    return (
      this.store.db
        .prepare(
          "SELECT * FROM bind_delivery WHERE kind = 'live' AND fence_closed = 0 AND (injected_at IS NOT NULL OR state IN ('injecting','injected')) ORDER BY created_at DESC, rowid DESC",
        )
        .all() as RawDelivery[]
    ).map((r) => this.fromRaw(r)!);
  }
  resumeRow(wakeId: string): DeliveryRow | undefined {
    const r = this.getDelivery(wakeId);
    return r && r.kind === "resume" ? r : undefined;
  }
  restartDelivery(wakeId: string, v: { nonce: string; offset: number }): void {
    this.store.db
      .prepare(
        "UPDATE bind_delivery SET nonce = ?, offset = ?, state = 'injecting', injected_at = NULL, tool_replied = 0, tool_message_id = NULL, fence_closed = 0, outcome = NULL, delivery = NULL WHERE wake_id = ?",
      )
      .run(v.nonce, v.offset, wakeId);
  }
  claimNonce(nonce: string, wakeId: string): boolean {
    const db = this.store.db;
    db.prepare("INSERT OR IGNORE INTO bind_nonce (nonce, wake_id, at) VALUES (?, ?, ?)").run(
      nonce,
      wakeId,
      Date.now(),
    );
    const row = db.prepare("SELECT wake_id FROM bind_nonce WHERE nonce = ?").get(nonce) as
      { wake_id: string } | undefined;
    const n = (db.prepare("SELECT count(*) AS n FROM bind_nonce").get() as { n: number }).n;
    if (n > NONCE_KEEP)
      db.prepare(
        "DELETE FROM bind_nonce WHERE rowid IN (SELECT rowid FROM bind_nonce ORDER BY at, rowid LIMIT ?)",
      ).run(n - NONCE_KEEP + Math.floor(NONCE_KEEP / 10));
    return row?.wake_id === wakeId;
  }
  forgetDelivery(wakeId: string): void {
    this.store.db.prepare("DELETE FROM bind_delivery WHERE wake_id = ?").run(wakeId);
    this.unfold(wakeId);
  }
  closeFence(wakeId: string): void {
    this.store.db
      .prepare("UPDATE bind_delivery SET fence_closed = 1 WHERE wake_id = ?")
      .run(wakeId);
  }
  messageHandled(messageId: string, resend?: { wakeId: string }): boolean {
    if (resend)
      return !!this.store.db
        .prepare(
          "SELECT 1 FROM bind_delivery WHERE message_id = ? AND (wake_id = ? OR state IN ('injecting','injected','active')) AND (injected_at IS NOT NULL OR kind IN ('resume','fork') OR state IN ('injecting','injected','active'))",
        )
        .get(messageId, resend.wakeId);
    return !!this.store.db
      .prepare(
        "SELECT 1 FROM bind_delivery WHERE message_id = ? AND (injected_at IS NOT NULL OR kind IN ('resume','fork') OR state IN ('injecting','injected','active'))",
      )
      .get(messageId);
  }
  openFor(sessionId: string): DeliveryRow | undefined {
    return this.fromRaw(
      this.store.db
        .prepare(
          "SELECT * FROM bind_delivery WHERE session_id = ? AND state IN ('active','injecting','injected') ORDER BY created_at DESC LIMIT 1",
        )
        .get(sessionId) as RawDelivery | undefined,
    );
  }
  unfinished(): DeliveryRow[] {
    return (
      this.store.db
        .prepare(
          "SELECT * FROM bind_delivery WHERE state IN ('active','injecting','injected') ORDER BY created_at",
        )
        .all() as RawDelivery[]
    ).map((r) => this.fromRaw(r)!);
  }
  pruneDeliveries(keepDays = 14): void {
    const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString();
    this.store.db
      .prepare("DELETE FROM bind_delivery WHERE state = 'done' AND created_at < ?")
      .run(cutoff);
  }

  relayBeat(sessionId: string): void {
    this.store.setKv(`bind.relay.${sessionId}`, String(Date.now()));
  }
  relayAlive(sessionId: string, maxAgeMs: number): boolean {
    const t = Number(this.store.getKv(`bind.relay.${sessionId}`) ?? 0);
    return Date.now() - t < maxAgeMs;
  }
  relayPut(id: string, sessionId: string, text: string): void {
    this.retireStaleRelay();
    this.store.db
      .prepare(
        "INSERT INTO bind_relay (id, session_id, text, state, created_at) VALUES (?, ?, ?, 'pending', ?)",
      )
      .run(id, sessionId, text, new Date().toISOString());
  }
  relayPending(sessionId: string): Array<{ id: string; text: string }> {
    return this.store.db
      .prepare(
        "SELECT id, text FROM bind_relay WHERE session_id = ? AND state = 'pending' ORDER BY created_at",
      )
      .all(sessionId) as Array<{ id: string; text: string }>;
  }
  relayWriterFor(sessionId: string, text: string): number | undefined {
    const r = this.store.db
      .prepare(
        "SELECT writer_pid FROM bind_relay WHERE session_id = ? AND text = ? AND state = 'written' ORDER BY created_at DESC LIMIT 1",
      )
      .get(sessionId, relayTextMark(text)) as { writer_pid: number | null } | undefined;
    return r?.writer_pid ?? undefined;
  }
  relayClaim(id: string): boolean {
    return (
      this.store.db
        .prepare(
          "UPDATE bind_relay SET state = 'writing', writer_pid = ? WHERE id = ? AND state = 'pending'",
        )
        .run(process.pid, id).changes > 0
    );
  }
  relayAbandon(id: string): boolean {
    return (
      this.store.db
        .prepare(
          "UPDATE bind_relay SET state = 'abandoned', text = '' WHERE id = ? AND state = 'pending'",
        )
        .run(id).changes > 0 && this.erased()
    );
  }
  relayMark(id: string, state: "written" | "failed" | "abandoned", error?: string): void {
    const r = this.store.db.prepare("SELECT text FROM bind_relay WHERE id = ?").get(id) as
      { text: string } | undefined;
    if (!r) return;
    this.store.db
      .prepare("UPDATE bind_relay SET state = ?, error = ?, text = ? WHERE id = ?")
      .run(state, error ?? null, state === "written" ? relayTextMark(r.text) : "", id);
    this.erased();
  }
  relayState(id: string): { state: string; error: string | null } | undefined {
    return this.store.db.prepare("SELECT state, error FROM bind_relay WHERE id = ?").get(id) as
      { state: string; error: string | null } | undefined;
  }

  addHeld(
    h: Omit<HeldRow, "state" | "request_id" | "created_at" | "mentions"> & { mentions?: string[] },
  ): void {
    this.store.db
      .prepare(
        `INSERT INTO bind_held (id, wake_id, chat_id, conversation_id, kind, text, file_path, reply_to, detail, state, created_at, mentions, content_sha)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        h.id,
        h.wake_id,
        h.chat_id,
        h.conversation_id,
        h.kind,
        h.text,
        h.file_path,
        h.reply_to,
        h.detail,
        new Date().toISOString(),
        JSON.stringify(h.mentions ?? []),
        h.content_sha ?? null,
      );
  }
  heldIn(state: HeldRow["state"]): HeldRow[] {
    return this.store.db
      .prepare("SELECT * FROM bind_held WHERE state = ? ORDER BY created_at")
      .all(state)
      .map(heldOf);
  }
  allHeld(): HeldRow[] {
    return this.store.db.prepare("SELECT * FROM bind_held ORDER BY created_at").all().map(heldOf);
  }
  updateHeld(id: string, patch: { state?: HeldRow["state"]; request_id?: string }): void {
    if (patch.state) {
      this.store.db
        .prepare(`UPDATE bind_held SET ${heldSet(patch.state)} WHERE id = ?`)
        .run(patch.state, id);
      if (isEnded(patch.state)) this.erased();
    }
    if (patch.request_id)
      this.store.db
        .prepare("UPDATE bind_held SET request_id = ? WHERE id = ?")
        .run(patch.request_id, id);
  }
  transitionHeld(id: string, from: HeldRow["state"][], to: HeldRow["state"]): boolean {
    const marks = from.map(() => "?").join(",");
    const moved =
      this.store.db
        .prepare(`UPDATE bind_held SET ${heldSet(to)} WHERE id = ? AND state IN (${marks})`)
        .run(to, id, ...from).changes > 0;
    if (moved && isEnded(to)) this.erased();
    return moved;
  }
  denyOpenHeld(): void {
    this.noteAsked("state IN ('pending','asked','allowed')");
    const r = this.store.db
      .prepare(
        `UPDATE bind_held SET state = 'denied', ${HELD_SCRUB} WHERE state IN ('pending','asked','allowed')`,
      )
      .run();
    if (r.changes > 0) this.erased();
  }
  denyHeldBefore(iso: string): number {
    this.noteAsked("state IN ('pending','asked','allowed') AND created_at < ?", [iso]);
    const n = this.store.db
      .prepare(
        `UPDATE bind_held SET state = 'denied', ${HELD_SCRUB} WHERE state IN ('pending','asked','allowed') AND created_at < ?`,
      )
      .run(iso).changes;
    if (n > 0) this.erased();
    return n;
  }
  endedHeldWithCard(iso: string): Array<{ id: string; request_id: string }> {
    return this.store.db
      .prepare(
        "SELECT id, request_id FROM bind_held WHERE state = 'denied' AND request_id IS NOT NULL AND created_at > ?",
      )
      .all(iso) as Array<{ id: string; request_id: string }>;
  }
  private closedCards: string[] = [];
  private noteAsked(where: string, args: string[] = []): void {
    const rows = this.store.db
      .prepare(
        `SELECT request_id FROM bind_held WHERE request_id IS NOT NULL AND state = 'asked' AND ${where}`,
      )
      .all(...args) as Array<{ request_id: string }>;
    for (const r of rows) this.closedCards.push(r.request_id);
  }
  takeClosedCards(): string[] {
    const out = this.closedCards;
    this.closedCards = [];
    return out;
  }
  dropHeldForWake(wakeId: string): void {
    this.noteAsked("wake_id = ? AND state IN ('pending','asked')", [wakeId]);
    const r = this.store.db
      .prepare(
        `UPDATE bind_held SET state = 'denied', ${HELD_SCRUB} WHERE wake_id = ? AND state IN ('pending','asked','allowed')`,
      )
      .run(wakeId);
    if (r.changes > 0) this.erased();
  }
  orphanCards(): string[] {
    return parseCardIds(this.store.getKv(K_ORPHAN_CARDS));
  }
  orphanCardClosed(requestId: string): void {
    const left = this.orphanCards().filter((id) => id !== requestId);
    this.store.setKv(K_ORPHAN_CARDS, JSON.stringify(left));
  }
  private erased(): true {
    this.store.checkpoint();
    return true;
  }
}

const isEnded = (s: HeldRow["state"]): boolean => s === "denied" || s === "sent";
const heldSet = (s: HeldRow["state"]): string =>
  isEnded(s) ? `state = ?, ${HELD_SCRUB}` : "state = ?";

export type { BindingMode };
