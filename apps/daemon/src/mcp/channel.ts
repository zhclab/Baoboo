// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { releaseOrKeep } from "../session-bind/pending-posts.js";
import { hostVersionOf } from "../core/host-version.js";
import { namedRun } from "../api/run-read.js";
import { z } from "zod";
import {
  WakeSchema,
  MessageSchema,
  IdSchema,
  UNAVAILABLE_MESSAGE_TYPE,
  type Message,
} from "@baoboo/protocol";
import type { Store } from "../core/store.js";
import type { ApiClient } from "../api/client.js";
import type { WakeTracker } from "../core/wakes.js";
import { buildChannelNotification, type ChannelNotificationParams } from "./origin.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { errorMessage } from "../core/util.js";
import { pinnedOwnerOf } from "../session-bind/roster.js";
import crypto from "node:crypto";
import fs from "node:fs";
import { DELIVERY_LIMITS } from "@baoboo/protocol";
import { claudeConfigDir } from "../core/host-config.js";
import { transcriptPath } from "../session-bind/transcript.js";
import {
  dropTaker,
  markDone,
  markHanding,
  mayHandOff,
  reportHandOff,
  reportRelease,
  reportSubReason,
  takeWake,
  takerOf,
  type ReportTarget,
} from "../core/wake-report.js";
import { CHANNEL_ADMITTED_CLAUDE_VERSIONS } from "./channel-measured.js";
import { stopwatchForPoll } from "../core/awake.js";

export const CHANNEL_MEASURED_CLAUDE_VERSIONS: readonly string[] = CHANNEL_ADMITTED_CLAUDE_VERSIONS;
export const CHANNEL_SESSION_ENV = "BAOBOO_CHANNEL_SESSION";

export function channelHostMeasured(
  client: { name?: string; version?: string } | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  if (env[CHANNEL_SESSION_ENV] !== "1" || !env.CLAUDE_CODE_SESSION_ID) return false;
  if (env.CLAUDE_CODE_CHILD_SESSION) return false;
  const v = hostVersionOf(client?.version);
  return !!v && CHANNEL_MEASURED_CLAUDE_VERSIONS.includes(v);
}

export function channelTranscript(env: NodeJS.ProcessEnv, cwd = process.cwd()): string | undefined {
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (!id) return undefined;
  try {
    return transcriptPath(claudeConfigDir(env), cwd, id);
  } catch {
    return undefined;
  }
}

const WakeAssignedPayload = z.object({ wake: WakeSchema });
const WakeCancelledPayload = z.object({ wake_id: IdSchema });

export interface ChannelPusherOptions {
  store: Store;
  api: ApiClient;
  tracker: WakeTracker;
  push(params: ChannelNotificationParams): Promise<void>;
  pollMs?: number;
  log?: Logger;
  canPush?: () => boolean;
  transcript?: () => string | undefined;
  ackMs?: number;
  busyMs?: number;
  ackPollMs?: number;
}

class PusherStopped extends Error {}

export class ChannelPusher {
  private readonly store: Store;
  private cursor: number;
  private timer: NodeJS.Timeout | undefined;
  private draining = false;
  private stopped = false;
  private again = false;
  private readonly log: Logger;

  constructor(private readonly o: ChannelPusherOptions) {
    this.cursor = o.store.maxEventLocalId();
    this.log = o.log ?? nullLogger;
    this.store = new Proxy(o.store, {
      get: (target, prop) => {
        if (this.stopped) throw new PusherStopped("the channel pusher is stopped");
        const v: unknown = Reflect.get(target, prop, target);
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  }

  start(): void {
    this.stopped = false;
    if (this.timer) return;
    this.timer = setInterval(
      () =>
        void this.drain().catch((e: unknown) =>
          this.log.error("channel drain failed", { error: errorMessage(e) }),
        ),
      this.o.pollMs ?? 250,
    );
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async drain(): Promise<void> {
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = true;
    try {
      do {
        this.again = false;
        if (this.stopped) return;
        for (const ev of this.store.eventsAfter(this.cursor)) {
          if (this.stopped) return;
          this.cursor = ev.localId;
          try {
            await this.handle(ev.type, ev.payload);
          } catch (e) {
            if (e instanceof PusherStopped) return;
            this.log.error("channel event handling failed", {
              type: ev.type,
              error: errorMessage(e),
            });
          }
        }
      } while (this.again);
    } finally {
      this.draining = false;
    }
  }

  private async handle(type: string, payload: Record<string, unknown>): Promise<void> {
    if (type === "wake.cancelled") {
      const p = WakeCancelledPayload.safeParse(payload);
      if (p.success) this.o.tracker.cancel(p.data.wake_id);
      return;
    }
    if (type !== "wake.assigned") return;
    const p = WakeAssignedPayload.safeParse(payload);
    if (!p.success) return;
    if (!this.o.canPush?.()) return;
    const id = p.data.wake.id;
    if (takerOf(this.store, id)) return;
    const first = await this.loadMessage(p.data.wake.message_id ?? undefined, p.data.wake.id);
    if (this.stopped) return;
    const owner = pinnedOwnerOf(this.store);
    if (
      !first ||
      !owner ||
      first.sender.type === "agent" ||
      first.sender.id.toLowerCase() !== owner.toLowerCase()
    ) {
      this.log.info("not pushed into the session: only the owner's own messages are", {
        wake_id: id,
      });
      return;
    }
    const claimed = await this.o.tracker.claim(p.data.wake);
    if (!claimed) return;
    if (this.stopped) {
      this.o.tracker.cancel(claimed.wake.id);
      await releaseOrKeep(this.o.api, this.o.store, claimed.wake.id, "channel_stopped");
      return;
    }
    if (!takeWake(this.store, id, "channel")) {
      this.o.tracker.cancel(id);
      return;
    }
    const wake = claimed.wake;
    if (wake.id !== id || (wake.message_id ?? undefined) !== first.id) {
      this.log.warn("not pushed: the claim names another message than the one checked", {
        wake_id: wake.id,
      });
      return void (await this.release(wake.id, "claim_mismatch"));
    }
    const msg = first;
    if (msg.revoked_at) {
      await this.o.tracker.complete(wake.id, "no_reply");
      return;
    }
    if (!markHanding(this.store, wake.id)) {
      this.o.tracker.cancel(wake.id);
      return;
    }
    const h = await reportHandOff(this.target, wake.id, "channel", this.log);
    if (!mayHandOff(h)) {
      if (h === "failed") return void (await this.release(wake.id, "report_failed"));
      this.o.tracker.cancel(wake.id);
      markDone(this.store, wake.id);
      return;
    }
    const tag = crypto.randomBytes(16).toString("hex");
    const offset = this.transcriptSize();
    try {
      const conv = this.store.getConversation(msg.conversation_id)?.type;
      const params = buildChannelNotification(msg, wake.id, conv);
      await this.o.push({
        content: `[Baoboo message · tag=${tag}]\n${params.content}`,
        meta: { ...params.meta, tag },
      });
    } catch (e) {
      this.log.error("channel push failed; releasing wake", { error: errorMessage(e) });
      await this.release(wake.id, "channel_push_failed");
      return;
    }
    void this.awaitTurn(wake.id, tag, offset).catch((e: unknown) => {
      if (!(e instanceof PusherStopped))
        this.log.error("channel push watcher failed", { wake_id: wake.id, error: errorMessage(e) });
    });
  }

  private get target(): ReportTarget {
    return { api: this.o.api, store: this.store };
  }

  private transcriptSize(): number {
    const f = this.o.transcript?.();
    try {
      return f ? fs.statSync(f).size : 0;
    } catch {
      return 0;
    }
  }

  private async awaitTurn(
    wakeId: string,
    tag: string,
    offset: number,
  ): Promise<"started" | "released" | "stopped"> {
    const awake = stopwatchForPoll(this.o.ackPollMs ?? 250);
    const ackMs = this.o.ackMs ?? DELIVERY_LIMITS.channel_ack_ms;
    const busyMs = this.o.busyMs ?? DELIVERY_LIMITS.session_busy_ms;
    let queued = false;
    for (;;) {
      if (this.stopped) return "stopped";
      const seen = this.scanTag(tag, offset);
      if (seen === "started") return "started";
      if (seen === "queued" && !queued) {
        queued = true;
        this.log.info("the pushed message waits in the session's queue", { wake_id: wakeId });
        void reportSubReason(this.target, wakeId, "session_busy", this.log);
      }
      const age = awake.elapsed();
      if (!queued && age >= ackMs) {
        this.log.warn("the session did not take the pushed message", { wake_id: wakeId });
        await this.release(wakeId, "session_did_not_take_it");
        return "released";
      }
      if (queued && age >= busyMs) {
        this.log.warn("the pushed message waited in the session past its bound", {
          wake_id: wakeId,
        });
        await this.release(wakeId, "session_busy");
        return "released";
      }
      await new Promise((r) => setTimeout(r, this.o.ackPollMs ?? 250));
    }
  }

  private scanTag(tag: string, offset: number): "started" | "queued" | "none" {
    const f = this.o.transcript?.();
    if (!f) return "none";
    let text: string;
    try {
      const fd = fs.openSync(f, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const from = size >= offset ? offset : 0;
        const buf = Buffer.alloc(size - from);
        fs.readSync(fd, buf, 0, buf.length, from);
        text = buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return "none";
    }
    return channelTagState(text, tag);
  }

  private async release(wakeId: string, reason: string): Promise<void> {
    this.o.tracker.cancel(wakeId);
    const r = await reportRelease(this.target, wakeId, reason, this.log);
    if (r === "unsupported") await releaseOrKeep(this.o.api, this.o.store, wakeId, reason);
    dropTaker(this.store, wakeId, "channel");
  }

  private async loadMessage(
    id: string | undefined,
    wakeId?: string,
  ): Promise<Message | undefined> {
    if (!id) return undefined;
    const local = this.store.getMessage(id);
    if (local) return local.type === UNAVAILABLE_MESSAGE_TYPE ? undefined : local;
    try {
      const res = await this.o.api.request("GET", `/v1/messages/${id}`, namedRun(wakeId));
      if (this.stopped) return undefined;
      const m = MessageSchema.safeParse((res.data as { message?: unknown }).message);
      if (m.success) {
        this.store.upsertMessage(m.data);
        return m.data.type === UNAVAILABLE_MESSAGE_TYPE ? undefined : m.data;
      }
    } catch (e) {
      this.log.warn("could not load wake message", { error: errorMessage(e) });
    }
    return undefined;
  }
}

export function channelTagState(text: string, tag: string): "started" | "queued" | "none" {
  const needle = `tag=${tag}`;
  if (!text.includes(needle)) return "none";
  let queued = false;
  for (const line of text.split("\n")) {
    if (!line.includes(needle)) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (r.type === "queue-operation") {
      if (r.operation === "enqueue") queued = true;
      continue;
    }
    const att = r.attachment as
      { type?: unknown; prompt?: unknown; origin?: { kind?: unknown } } | undefined;
    if (
      r.type === "attachment" &&
      att?.type === "queued_command" &&
      att.origin?.kind === "channel"
    ) {
      if (String(att.prompt ?? "").includes(`[Baoboo message · ${needle}]`)) return "started";
      continue;
    }
    if (r.type !== "user") continue;
    const origin = r.origin as { kind?: unknown } | undefined;
    if (origin?.kind !== "channel") continue;
    const content = (r.message as { content?: unknown } | undefined)?.content;
    const textOf =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((b) => (b as { text?: unknown })?.text ?? "").join("")
          : "";
    if (textOf.includes(`[Baoboo message · ${needle}]`)) return "started";
  }
  return queued ? "queued" : "none";
}
