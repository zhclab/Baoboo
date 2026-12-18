// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import WebSocket from "ws";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { versionFromUserAgent } from "./codex-holder.js";
import { assertNotRealCodexHomeInTests } from "./codex-test-guard.js";

export const OUTGOING_METHODS = [
  "initialize",
  "initialized",
  "thread/read",
  "thread/resume",
  "turn/start",
  "turn/interrupt",
] as const;
type OutgoingMethod = (typeof OUTGOING_METHODS)[number];

export const CALL_TIMEOUT_MS = 10_000;
export const RECONNECT_DELAYS_MS: readonly number[] = [1000, 2000, 5000];
export const FOLD_WAIT_MS = 3000;

export type CodexThreadStatus =
  | "idle"
  | "active"
  | "waitingOnApproval"
  | "waitingOnUserInput"
  | "notLoaded"
  | "systemError"
  | "unknown";

export type CodexServerEvent =
  | { kind: "notification"; method: string; params: unknown }
  | { kind: "status"; threadId: string; status: CodexThreadStatus }
  | { kind: "server_request"; method: string }
  | { kind: "closed"; reason: string }
  | { kind: "server_restarted" }
  | { kind: "reconnected"; serverVersion: string | null }
  | { kind: "gave_up"; attempts: number };

export type CodexServerErrorCode =
  | "timeout"
  | "closed"
  | "not_connected"
  | "rpc_error"
  | "bad_answer"
  | "not_idle"
  | "socket_refused"
  | "bad_input";

export class CodexServerError extends Error {
  constructor(
    readonly code: CodexServerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CodexServerError";
  }
}

export interface CodexServerPort {
  initialize(): Promise<{ serverVersion: string | null }>;
  status(threadId: string): Promise<CodexThreadStatus>;
  resume(threadId: string): Promise<{ status: CodexThreadStatus }>;
  startTurn(
    threadId: string,
    text: string,
    clientId: string,
  ): Promise<{ turnId: string; isNew: boolean }>;
  interrupt(threadId: string, turnId: string): Promise<void>;
  onEvent(cb: (e: CodexServerEvent) => void): () => void;
  close(): Promise<void>;
}

export interface CodexServerClientOptions {
  codexHome: string;
  clientName?: string;
  clientVersion?: string;
  callTimeoutMs?: number;
  foldWaitMs?: number;
  reconnectDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

export function sharedServerSocket(codexHome: string): string {
  return path.join(codexHome, "app-server-control", "app-server-control.sock");
}

export function statusWord(s: unknown): CodexThreadStatus {
  if (!s || typeof s !== "object") return "unknown";
  const t = (s as { type?: unknown }).type;
  if (t === "idle" || t === "notLoaded" || t === "systemError") return t;
  if (t === "active") {
    const f = (s as { activeFlags?: unknown }).activeFlags;
    if (!Array.isArray(f)) return "unknown";
    if (f.includes("waitingOnApproval")) return "waitingOnApproval";
    if (f.includes("waitingOnUserInput")) return "waitingOnUserInput";
    return f.length === 0 ? "active" : "unknown";
  }
  return "unknown";
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";
const str = (x: unknown): string | undefined =>
  typeof x === "string" && x.length > 0 ? x : undefined;

interface Pending {
  method: string;
  resolve: (r: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}
interface TurnFacts {
  startedSeq?: number;
  firstClientId?: string;
}

export class CodexServerClient implements CodexServerPort {
  private ws: WebSocket | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(e: CodexServerEvent) => void>();
  private readonly statuses = new Map<string, CodexThreadStatus>();
  private readonly activeTurn = new Map<string, string>();
  private readonly turns = new Map<string, TurnFacts>();
  private readonly waiters = new Set<() => void>();
  private seq = 0;
  private closedByUs = false;
  private gen = 0;
  private reconnecting = false;
  private resolvedSocket: string | undefined;
  private readonly callTimeoutMs: number;
  private readonly foldWaitMs: number;
  private readonly delays: readonly number[];
  private readonly sleep: (ms: number) => Promise<void>;
  private cancelSleep: (() => void) | undefined;
  private ready: { serverVersion: string | null } | undefined;

  constructor(private readonly o: CodexServerClientOptions) {
    assertNotRealCodexHomeInTests(o.codexHome);
    this.callTimeoutMs = o.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.foldWaitMs = o.foldWaitMs ?? FOLD_WAIT_MS;
    this.delays = o.reconnectDelaysMs ?? RECONNECT_DELAYS_MS;
    this.sleep =
      o.sleep ??
      ((ms) =>
        new Promise<void>((r) => {
          const t = setTimeout(r, ms);
          this.cancelSleep = () => {
            clearTimeout(t);
            r();
          };
        }));
  }

  get socketPath(): string | undefined {
    return this.resolvedSocket;
  }

  lastKnownStatus(threadId: string): CodexThreadStatus {
    return this.statuses.get(threadId) ?? "unknown";
  }

  onEvent(cb: (e: CodexServerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(e: CodexServerEvent): void {
    for (const l of [...this.listeners]) {
      try {
        l(e);
      } catch {
      }
    }
  }


  private resolveSocket(): string {
    const link = sharedServerSocket(this.o.codexHome);
    let real: string;
    let st: fs.Stats;
    try {
      real = fs.realpathSync(link);
      st = fs.statSync(real);
    } catch {
      throw new CodexServerError("not_connected", "the shared Codex server is not running");
    }
    const uid = process.getuid?.();
    if (!st.isSocket() || (uid !== undefined && st.uid !== uid))
      throw new CodexServerError("socket_refused", "the Codex server socket is not the owner's");
    return real;
  }

  private connect(): Promise<void> {
    const sock = this.resolveSocket();
    const gen = this.gen;
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket("ws://localhost/", {
        createConnection: (() => net.connect(sock)) as unknown as NonNullable<
          WebSocket.ClientOptions["createConnection"]
        >,
        perMessageDeflate: false,
        handshakeTimeout: this.callTimeoutMs,
      });
      let open = false;
      ws.on("open", () => {
        if (gen !== this.gen) {
          ws.terminate();
          reject(new CodexServerError("closed", "the client was closed while connecting"));
          return;
        }
        open = true;
        this.ws = ws;
        this.resolvedSocket = sock;
        resolve();
      });
      ws.on("message", (data) => this.onMessage(data.toString()));
      const ended = (reason: string) => {
        if (!open) {
          reject(
            new CodexServerError("not_connected", `could not reach the Codex server: ${reason}`),
          );
          return;
        }
        open = false;
        if (this.ws === ws) this.dropped(reason);
      };
      ws.on("error", (e) => ended(e.message));
      ws.on("close", (code) => ended(`closed (${code})`));
    });
  }

  private resetState(): void {
    this.statuses.clear();
    this.activeTurn.clear();
    this.turns.clear();
  }

  private failPending(code: CodexServerErrorCode, why: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new CodexServerError(code, `${p.method}: ${why}`));
    }
  }

  private dropped(reason: string): void {
    this.ws = undefined;
    this.ready = undefined;
    this.failPending("closed", "the connection to the Codex server closed");
    this.resetState();
    this.wake();
    if (this.reconnecting) return;
    this.emit({ kind: "closed", reason });
    if (this.closedByUs) return;
    this.emit({ kind: "server_restarted" });
    void this.reconnect();
  }

  private async reconnect(): Promise<void> {
    if (this.reconnecting) return;
    this.reconnecting = true;
    try {
      let attempts = 0;
      const gen = this.gen;
      for (const d of this.delays) {
        await this.sleep(d);
        if (this.closedByUs || gen !== this.gen) return;
        attempts++;
        try {
          const r = await this.handshake();
          if (gen !== this.gen) return;
          this.emit({ kind: "reconnected", serverVersion: r.serverVersion });
          return;
        } catch {
          const ws = this.ws;
          this.ws = undefined;
          ws?.terminate();
        }
      }
      if (!this.closedByUs && gen === this.gen) this.emit({ kind: "gave_up", attempts });
    } finally {
      this.reconnecting = false;
    }
  }

  private async handshake(): Promise<{ serverVersion: string | null }> {
    const gen = this.gen;
    if (!this.ws) await this.connect();
    const r = await this.call("initialize", {
      clientInfo: { name: this.o.clientName ?? "baoboo", version: this.o.clientVersion ?? "0" },
      capabilities: { experimentalApi: true },
    });
    if (gen !== this.gen) throw new CodexServerError("closed", "the client was closed");
    this.notify("initialized");
    this.ready = { serverVersion: versionFromUserAgent(isObj(r) ? r.userAgent : undefined) };
    return this.ready;
  }


  private send(obj: Record<string, unknown>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN)
      throw new CodexServerError("not_connected", "not connected to the Codex server");
    ws.send(JSON.stringify(obj));
  }

  private notify(method: OutgoingMethod): void {
    this.send({ jsonrpc: "2.0", method, params: {} });
  }

  private call(method: OutgoingMethod, params: Record<string, unknown>): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new CodexServerError("timeout", `${method}: no answer within ${this.callTimeoutMs} ms`),
        );
      }, this.callTimeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  private onMessage(text: string): void {
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (!isObj(m)) return;
    const method = str(m.method);
    if (method !== undefined && m.id !== undefined) {
      this.emit({ kind: "server_request", method });
      return;
    }
    if (method !== undefined) {
      this.onNotification(method, m.params);
      return;
    }
    if (typeof m.id !== "number") return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error !== undefined) {
      const msg = isObj(m.error) && typeof m.error.message === "string" ? m.error.message : "error";
      p.reject(new CodexServerError("rpc_error", `${p.method}: ${msg}`));
    } else p.resolve(m.result);
  }

  private turnFacts(turnId: string): TurnFacts {
    let t = this.turns.get(turnId);
    if (!t) {
      t = {};
      this.turns.set(turnId, t);
    }
    return t;
  }

  private onNotification(method: string, params: unknown): void {
    this.seq++;
    if (isObj(params)) {
      const threadId = str(params.threadId);
      const turnId = isObj(params.turn) ? str(params.turn.id) : str(params.turnId);
      if (method === "thread/status/changed" && threadId) {
        const s = statusWord(params.status);
        this.statuses.set(threadId, s);
        this.emit({ kind: "status", threadId, status: s });
      } else if (method === "turn/started" && threadId && turnId) {
        this.activeTurn.set(threadId, turnId);
        const t = this.turnFacts(turnId);
        t.startedSeq ??= this.seq;
      } else if (method === "turn/completed" && threadId && turnId) {
        if (this.activeTurn.get(threadId) === turnId) this.activeTurn.delete(threadId);
      } else if (method === "item/started" && turnId && isObj(params.item)) {
        if (params.item.type === "userMessage") {
          const t = this.turnFacts(turnId);
          t.firstClientId ??= str(params.item.clientId) ?? "";
        }
      }
    }
    this.emit({ kind: "notification", method, params });
    this.wake();
  }

  private wake(): void {
    for (const w of [...this.waiters]) w();
  }

  private waitFor(pred: () => boolean, ms: number): Promise<boolean> {
    if (pred()) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(v);
      };
      const check = () => {
        if (pred()) done(true);
        else if (!this.ws) done(false);
      };
      const timer = setTimeout(() => done(pred()), ms);
      this.waiters.add(check);
    });
  }


  async initialize(): Promise<{ serverVersion: string | null }> {
    if (this.ready && this.ws) return this.ready;
    this.closedByUs = false;
    return this.handshake();
  }

  async status(threadId: string): Promise<CodexThreadStatus> {
    const r = await this.call("thread/read", { threadId: this.id(threadId) });
    const s = isObj(r) && isObj(r.thread) ? statusWord(r.thread.status) : "unknown";
    this.statuses.set(threadId, s);
    return s;
  }

  async resume(threadId: string): Promise<{ status: CodexThreadStatus }> {
    const r = await this.call("thread/resume", { threadId: this.id(threadId), excludeTurns: true });
    const s = isObj(r) && isObj(r.thread) ? statusWord(r.thread.status) : "unknown";
    this.statuses.set(threadId, s);
    return { status: s };
  }

  async startTurn(
    threadId: string,
    text: string,
    clientId: string,
  ): Promise<{ turnId: string; isNew: boolean }> {
    this.id(threadId);
    if (typeof text !== "string" || text.length === 0)
      throw new CodexServerError("bad_input", "empty text");
    if (typeof clientId !== "string" || clientId.length === 0 || clientId.length > 200)
      throw new CodexServerError("bad_input", "bad client id");
    const last = this.lastKnownStatus(threadId);
    if (last !== "idle" || this.activeTurn.has(threadId))
      throw new CodexServerError("not_idle", `the conversation is not idle (${last})`);
    const knownBefore = new Set(this.turns.keys());
    const seqAtSend = this.seq;
    this.statuses.set(threadId, "unknown");
    const r = await this.call("turn/start", {
      threadId,
      clientUserMessageId: clientId,
      input: [{ type: "text", text, text_elements: [] }],
    });
    const turnId = isObj(r) && isObj(r.turn) ? str(r.turn.id) : undefined;
    if (!turnId) throw new CodexServerError("bad_answer", "turn/start gave no turn id");
    const before = this.turns.get(turnId)?.startedSeq;
    if (knownBefore.has(turnId) && before !== undefined && before <= seqAtSend)
      return { turnId, isNew: false };
    const ours = () => {
      const t = this.turns.get(turnId);
      return (
        t?.startedSeq !== undefined && t.startedSeq > seqAtSend && t.firstClientId !== undefined
      );
    };
    await this.waitFor(ours, this.foldWaitMs);
    const t = this.turns.get(turnId);
    const isNew =
      t?.startedSeq !== undefined && t.startedSeq > seqAtSend && t.firstClientId === clientId;
    return { turnId, isNew };
  }

  async interrupt(threadId: string, turnId: string): Promise<void> {
    if (!str(turnId)) throw new CodexServerError("bad_input", "bad turn id");
    await this.call("turn/interrupt", { threadId: this.id(threadId), turnId });
  }

  async close(): Promise<void> {
    this.closedByUs = true;
    this.gen++;
    this.cancelSleep?.();
    const ws = this.ws;
    this.ws = undefined;
    this.ready = undefined;
    this.failPending("closed", "the client was closed");
    this.resetState();
    this.wake();
    if (!ws) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        ws.terminate();
        resolve();
      }, 1000);
      ws.once("close", () => {
        clearTimeout(t);
        resolve();
      });
      ws.close();
    });
    this.emit({ kind: "closed", reason: "client" });
  }

  private id(threadId: string): string {
    if (typeof threadId !== "string" || !/^[0-9A-Za-z][0-9A-Za-z-]{7,63}$/.test(threadId))
      throw new CodexServerError("bad_input", "not a conversation id");
    return threadId;
  }
}
