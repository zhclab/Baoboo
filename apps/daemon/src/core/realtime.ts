// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { P1_WAKE_CAPABILITIES } from "./p1-wake.js";
import {
  ASKLINK_DEVICE_CAPABILITY,
  LINKASK_DEVICE_CAPABILITY,
  LINKHELD_DEVICE_CAPABILITY,
} from "@baoboo/protocol";
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import {
  AuthOkFrameSchema,
  CLOSE_CODES,
  P1HelloOkFrameSchema,
  nextReconnect,
  type ReconnectStreak,
  type HelloAgentState,
  type HelloFrame,
  type HelloOkFrame,
} from "@baoboo/protocol";
import {
  EphemeralFrameSchema,
  EventFrameSchema,
  type EphemeralFrame,
  type EventFrame,
} from "./frames.js";
import type { TokenProvider } from "../api/auth.js";
import { errorMessage } from "./util.js";
import { nullLogger, type Logger } from "./logger.js";
import { realtimeAddress } from "./config.js";
import { maskOutgoingFrame } from "../api/outgoing.js";

import { REPLACED_LIMIT, REPLACED_WINDOW_MS } from "./replaced.js";
import type { ServerClock } from "./server-clock.js";

const outgoingFrame = (f: object): string => JSON.stringify(maskOutgoingFrame({ ...f }));

export const DEFAULT_CAPABILITIES = [
  "wake.v1",
  "permission.v1",
  "message.edit.v1",
  "message.reactions.v1",
  "session.v1",
  "nudge.v1",
  ...P1_WAKE_CAPABILITIES,
  "stats.v1",
  "agent.kill.v1",
  "pairing.reverse.v1",
  "shield.v1",
  "grants.v1",
  "grants.audience.v1",
  ASKLINK_DEVICE_CAPABILITY,
  LINKASK_DEVICE_CAPABILITY,
  LINKHELD_DEVICE_CAPABILITY,
];

export type RealtimeState =
  "idle" | "connecting" | "replaying" | "online" | "reconnecting" | "stopped";

export interface RealtimeHooks {
  getCursor(): number;
  persist(ev: EventFrame): void | Promise<void>;
  fillGap(afterSeq: number): Promise<void>;
  fullResync(reason: string): Promise<void>;
  onEphemeral?(f: EphemeralFrame): void;
  onHeartbeat?(): void;
}

export interface RealtimeOptions {
  url: string;
  deviceId: string;
  tokens: TokenProvider;
  hooks: RealtimeHooks;
  client: {
    name: string;
    version: string;
    platform: string;
    role?: "engine" | "tool";
    instance?: string;
  };
  capabilities?: string[];
  log?: Logger;
  random?: () => number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  ackIntervalMs?: number;
  ackEveryEvents?: number;
  idleTimeoutMs?: number;
  heartbeatMs?: number;
  helloTimeoutMs?: number;
  clock?: ServerClock;
  now?: () => number;
  pausedRetryMs?: number;
}

const PENDING_DELETION = "account_pending_deletion";
const ACCOUNT_DELETED = "account_deleted";
const PAUSED_RETRY_MS = 60_000;

type Events = {
  state: [RealtimeState];
  online: [];
  replay_end: [];
  fatal: [
    {
      code: number;
      reason: string;
      upgrade?: "client_too_old" | "other";
      refused?: boolean;
      replaced?: boolean;
      accountDeleted?: boolean;
    },
  ];
  paused: [];
  event: [EventFrame];
  hello_ok: [
    {
      server_capabilities: string[];
      agent_state: HelloAgentState | undefined;
      terms_notice_until?: string | undefined;
    },
  ];
};

export class RealtimeClient extends EventEmitter<Events> {
  state: RealtimeState = "idle";
  private ws: WebSocket | undefined;
  private stopped = true;
  private attempt = 0;
  private hintUsed = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private ackTimer: NodeJS.Timeout | undefined;
  private lastSeq = 0;
  private ackedSeq = 0;
  private unackedCount = 0;
  private filling = false;
  private chain: Promise<void> = Promise.resolve();
  private renewing: WebSocket | undefined;
  private upgradeMessage: string | undefined;
  private upgradeReason: "client_too_old" | "other" | undefined;
  private lastErrorCode: string | undefined;
  private lastErrorRetryAfterMs: unknown;
  private forceToken = false;
  private pausedForDeletion = false;
  private pauseFrame = false;
  private replacedAt: number[] = [];
  private readonly log: Logger;

  constructor(private readonly o: RealtimeOptions) {
    super();
    this.log = o.log ?? nullLogger;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.hintUsed = false;
    void this.connect();
  }

  rehello(): void {
    const ws = this.ws;
    if (!this.stopped && ws && ws.readyState === WebSocket.OPEN) ws.close(4000);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    clearTimeout(this.reconnectTimer);
    this.flushAck();
    const ws = this.ws;
    this.ws = undefined;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close(1000);
    this.setState("stopped");
  }

  private setState(s: RealtimeState): void {
    if (this.state !== s) {
      this.state = s;
      this.emit("state", s);
    }
  }

  private clearTimers(): void {
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.setState(this.attempt === 0 ? "connecting" : "reconnecting");
    let token: string;
    try {
      token = (await this.o.tokens.getToken(this.forceToken)).accessToken;
      this.forceToken = false;
    } catch (e) {
      const code = (e as { code?: string }).code;
      const why = (e as { details?: { reason?: unknown } }).details?.reason;
      if (code === "forbidden" && why === PENDING_DELETION) return this.pause();
      if (code === "forbidden" && why === ACCOUNT_DELETED) {
        this.fatal(CLOSE_CODES.revoked, "account deleted", undefined, true, undefined, true);
        return;
      }
      if (code === "device_revoked") {
        this.fatal(
          CLOSE_CODES.revoked,
          this.pausedForDeletion ? "account deleted" : "device revoked",
          undefined,
          undefined,
          undefined,
          this.pausedForDeletion || undefined,
        );
        return;
      }
      this.log.warn("token fetch failed before connect", { error: errorMessage(e) });
      this.scheduleReconnect();
      return;
    }
    if (this.stopped) return;

    const ws = new WebSocket(realtimeAddress(this.o.url));
    this.ws = ws;
    const handshake = setTimeout(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.CONNECTING) return;
      this.log.warn("the server did not answer the connection in time; trying again");
      ws.terminate();
    }, this.o.helloTimeoutMs ?? 30_000);
    ws.once("open", () => clearTimeout(handshake));
    ws.once("close", () => clearTimeout(handshake));
    this.lastSeq = this.o.hooks.getCursor();
    this.ackedSeq = this.lastSeq;
    this.unackedCount = 0;
    this.filling = false;
    this.chain = Promise.resolve();

    ws.on("open", () => {
      this.lastErrorCode = undefined;
      this.lastErrorRetryAfterMs = undefined;
      this.upgradeReason = undefined;
      this.upgradeMessage = undefined;
      this.pauseFrame = false;
      const hello: HelloFrame = {
        t: "hello",
        v: 1,
        token,
        device_id: this.o.deviceId,
        last_inbox_seq: this.lastSeq,
        client: this.o.client,
        capabilities: this.o.capabilities ?? DEFAULT_CAPABILITIES,
      };
      ws.send(outgoingFrame(hello));
      this.armIdle();
    });
    ws.on("message", (data) => {
      if (this.ws !== ws) return;
      this.armIdle();
      const text = data.toString();
      this.noteErrorFrame(text);
      this.chain = this.chain
        .then(() => this.handleFrame(ws, text))
        .catch((e) => {
          this.log.error("frame handling failed", { error: errorMessage(e) });
          ws.close(4000);
        });
    });
    ws.on("close", (code, reason) => this.onClose(ws, code, reason.toString()));
    ws.on("error", (e) => this.log.warn("websocket error", { error: errorMessage(e) }));
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    const ms = this.o.idleTimeoutMs ?? 90_000;
    this.idleTimer = setTimeout(() => {
      this.log.warn("no frames received; closing stale connection");
      this.ws?.terminate();
    }, ms);
  }

  private async handleFrame(ws: WebSocket, text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.log.warn("non-JSON frame ignored");
      return;
    }
    const t = (raw as { t?: unknown }).t;
    switch (t) {
      case "hello_ok": {
        const ok = P1HelloOkFrameSchema.safeParse(raw);
        if (!ok.success) return void ws.close(4000);
        this.o.clock?.noteIso(ok.data.server_time);
        this.emit("hello_ok", {
          server_capabilities: ok.data.server_capabilities,
          agent_state: ok.data.agent_state,
          terms_notice_until: ok.data.terms_notice_until,
        });
        await this.onHelloOk(ws, ok.data);
        return;
      }
      case "event": {
        const ev = EventFrameSchema.safeParse(raw);
        if (!ev.success) return void this.log.warn("malformed event ignored");
        await this.onEvent(ws, ev.data);
        return;
      }
      case "replay_end":
        this.flushAck();
        this.attempt = 0;
        this.hintUsed = false;
        this.pausedForDeletion = false;
        this.setState("online");
        this.emit("replay_end");
        this.emit("online");
        return;
      case "ephemeral": {
        const e = EphemeralFrameSchema.safeParse(raw);
        if (!e.success) return;
        if (
          e.data.type === "device.revoked" &&
          (e.data.payload as { reason?: unknown }).reason === PENDING_DELETION
        ) {
          this.pauseFrame = true;
          this.forceToken = true;
        } else if (e.data.type === "auth.expiring") void this.reauth(ws);
        else if (e.data.type === "sync.required")
          void this.resyncThenReconnect(ws, "sync.required");
        else this.o.hooks.onEphemeral?.(e.data);
        return;
      }
      case "pong":
        return;
      case "auth_ok": {
        AuthOkFrameSchema.safeParse(raw);
        if (this.renewing === ws) this.renewing = undefined;
        return;
      }
      case "error": {
        this.log.warn("server error frame", { frame: raw as Record<string, unknown> });
        if ((raw as { error?: { code?: unknown } }).error?.code === "rate_limited") {
          this.ackedSeq = 0;
          clearTimeout(this.ackTimer);
          this.ackTimer = setTimeout(() => this.flushAck(), this.o.ackIntervalMs ?? 1000);
        }
        const e = (
          raw as {
            error?: {
              code?: unknown;
              message?: unknown;
              retry_after_ms?: unknown;
              details?: { reason?: unknown };
            };
          }
        ).error;
        if (e?.code === "upgrade_required") {
          if (typeof e.message === "string") this.upgradeMessage = e.message.slice(0, 300);
          this.upgradeReason = e.details?.reason === "client_too_old" ? "client_too_old" : "other";
        }
        return;
      }
      default:
        return;
    }
  }

  private async onHelloOk(ws: WebSocket, ok: HelloOkFrame): Promise<void> {
    const hb = this.o.heartbeatMs ?? ok.heartbeat_interval_ms ?? 30_000;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(outgoingFrame({ t: "ping", ts: Date.now() }));
      this.o.hooks.onHeartbeat?.();
    }, hb);
    if (ok.resume.mode === "full_sync_required") {
      this.log.info("full sync required", { head: ok.resume.head_inbox_seq });
      return this.resyncThenReconnect(ws, "hello_ok.full_sync_required");
    }
    this.setState("replaying");
  }

  private async resyncThenReconnect(ws: WebSocket, why: string): Promise<void> {
    if (this.ws !== ws) return;
    this.setState("replaying");
    ws.removeAllListeners("close");
    ws.close(1000);
    this.ws = undefined;
    this.clearTimers();
    try {
      await this.o.hooks.fullResync(why);
    } catch (e) {
      this.log.error("full resync failed", { error: errorMessage(e) });
      this.scheduleReconnect();
      return;
    }
    if (this.stopped) return;
    this.attempt = 0;
    void this.connect();
  }

  private async onEvent(ws: WebSocket, ev: EventFrame): Promise<void> {
    if (this.filling) return;
    if (ev.inbox_seq <= this.lastSeq) {
      this.noteAck(ev.inbox_seq);
      return;
    }
    if (ev.inbox_seq > this.lastSeq + 1) {
      this.log.warn("inbox gap detected", { have: this.lastSeq, got: ev.inbox_seq });
      this.filling = true;
      try {
        await this.o.hooks.fillGap(this.lastSeq);
        this.lastSeq = Math.max(this.lastSeq, this.o.hooks.getCursor());
        this.noteAck(this.lastSeq);
      } catch (e) {
        this.log.error("gap fill failed; reconnecting", { error: errorMessage(e) });
        this.filling = false;
        ws.terminate();
        return;
      }
      this.filling = false;
      if (ev.inbox_seq <= this.lastSeq) return;
      if (ev.inbox_seq > this.lastSeq + 1) {
        ws.terminate();
        return;
      }
    }
    await this.o.hooks.persist(ev);
    this.lastSeq = ev.inbox_seq;
    this.emit("event", ev);
    this.noteAck(ev.inbox_seq);
  }

  private noteAck(seq: number): void {
    if (seq <= this.ackedSeq) return;
    this.unackedCount++;
    if (this.unackedCount >= (this.o.ackEveryEvents ?? 50)) return this.flushAck();
    if (!this.ackTimer) {
      this.ackTimer = setTimeout(() => this.flushAck(), this.o.ackIntervalMs ?? 1000);
    }
  }

  private flushAck(): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (this.lastSeq > this.ackedSeq) {
      const seq = Math.min(this.lastSeq, this.o.hooks.getCursor());
      if (seq > this.ackedSeq) {
        ws.send(outgoingFrame({ t: "ack", inbox_seq: seq }));
        this.ackedSeq = seq;
      }
    }
    this.unackedCount = 0;
  }

  private async reauth(ws: WebSocket): Promise<void> {
    if (this.ws !== ws || this.renewing === ws) return;
    this.renewing = ws;
    try {
      const t = await this.o.tokens.getToken(true);
      if (this.ws === ws && ws.readyState === WebSocket.OPEN)
        ws.send(outgoingFrame({ t: "auth", token: t.accessToken }));
    } catch (e) {
      if (this.renewing === ws) this.renewing = undefined;
      this.log.warn("token re-up failed", { error: errorMessage(e) });
    }
  }

  private onClose(ws: WebSocket, code: number, reason: string): void {
    if (this.ws !== ws) return;
    this.ws = undefined;
    this.clearTimers();
    this.log.info("websocket closed", { code, reason });
    if (this.stopped) return;
    if (code === CLOSE_CODES.revoked && this.pauseFrame) return this.pause();
    if (code === CLOSE_CODES.revoked && this.lastErrorCode === "forbidden")
      return this.fatal(code, reason || "forbidden", undefined, true);
    if (code === CLOSE_CODES.revoked) return this.fatal(code, reason || "device revoked");
    if (code === CLOSE_CODES.upgrade_required)
      return this.fatal(
        code,
        this.upgradeMessage ?? (reason || "a newer version of Baoboo is needed"),
        this.upgradeReason ?? "other",
      );
    if (code === CLOSE_CODES.bad_token) this.forceToken = true;
    if (code === CLOSE_CODES.replaced) {
      const now = this.o.now?.() ?? Date.now();
      this.replacedAt = this.replacedAt.filter((t) => now - t < REPLACED_WINDOW_MS);
      this.replacedAt.push(now);
      if (this.replacedAt.length >= REPLACED_LIMIT)
        return this.fatal(
          code,
          reason || "superseded by another connection",
          undefined,
          undefined,
          true,
        );
      this.log.warn("connection replaced; trying again", { times: this.replacedAt.length });
    }
    this.scheduleReconnect(code);
  }

  private noteErrorFrame(text: string): void {
    if (!text.includes('"error"')) return;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const f = raw as { t?: unknown; error?: { code?: unknown; retry_after_ms?: unknown } };
    if (f?.t !== "error") return;
    this.lastErrorCode = typeof f.error?.code === "string" ? f.error.code : undefined;
    this.lastErrorRetryAfterMs = f.error?.retry_after_ms;
  }

  private fatal(
    code: number,
    reason: string,
    upgrade?: "client_too_old" | "other",
    refused?: boolean,
    replaced?: boolean,
    accountDeleted?: boolean,
  ): void {
    this.stopped = true;
    this.setState("stopped");
    this.emit("fatal", {
      code,
      reason,
      ...(upgrade ? { upgrade } : {}),
      ...(refused ? { refused } : {}),
      ...(replaced ? { replaced } : {}),
      ...(accountDeleted ? { accountDeleted } : {}),
    });
  }

  private pause(): void {
    if (this.stopped) return;
    if (!this.pausedForDeletion)
      this.log.warn("account is scheduled for deletion; this AI is paused");
    const first = !this.pausedForDeletion;
    this.pausedForDeletion = true;
    this.pauseFrame = false;
    this.forceToken = true;
    this.setState("reconnecting");
    if (first) this.emit("paused");
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(
      () => void this.connect(),
      this.o.pausedRetryMs ?? PAUSED_RETRY_MS,
    );
  }

  private scheduleReconnect(code = 1006): void {
    if (this.stopped) return;
    this.setState("reconnecting");
    const streak: ReconnectStreak = { attempt: this.attempt, hintUsed: this.hintUsed };
    const step = nextReconnect(
      streak,
      code,
      { code: this.lastErrorCode, retry_after_ms: this.lastErrorRetryAfterMs },
      {
        ...(this.o.random ? { random: this.o.random } : {}),
        ...(this.o.backoffBaseMs !== undefined ? { baseMs: this.o.backoffBaseMs } : {}),
        ...(this.o.backoffCapMs !== undefined ? { capMs: this.o.backoffCapMs } : {}),
      },
    );
    const delay = step.delayMs;
    this.attempt = step.streak.attempt;
    this.hintUsed = step.streak.hintUsed;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  sendFrame(frame: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(outgoingFrame(frame));
    return true;
  }

  get reconnectAttempt(): number {
    return this.attempt;
  }
}
