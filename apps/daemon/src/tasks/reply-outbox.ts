// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash } from "node:crypto";
import type { Store } from "../core/store.js";
import type { TaskWake } from "./engine.js";
import type { BindingRecord } from "../session-bind/bind-store.js";

export const REPLY_KEEP_MS = 24 * 3_600_000;
export const KEPT_WHY =
  "Baoboo can't be reached right now. Your answer is saved on this computer, and Baoboo keeps trying to send it by itself for up to a day. You don't need to send it again.";
export const KEPT_UNSAVED_WHY =
  "Baoboo can't be reached right now, and your answer couldn't be saved on this computer. Baoboo keeps trying to send it by itself for up to a day, but only while Baoboo is running here: if it stops first, the answer may be lost. You don't need to send it again now.";

export interface KeptReply {
  wake_id: string;
  task_id: string;
  client_msg_id: string;
  body: Record<string, unknown>;
  wake: TaskWake;
  since: number;
  binding?: BindingRecord;
  mentions_due?: boolean;
  posted?: boolean;
}
export type KeptResult = "posted" | "given_up" | "stopped" | "held";

const KEY = "reply_outbox";
const ASIDE = "reply_outbox_damaged:";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isKept = (v: unknown): v is KeptReply =>
  isObject(v) &&
  [v.wake_id, v.task_id, v.client_msg_id].every((id) => typeof id === "string") &&
  typeof v.since === "number" &&
  isObject(v.body) &&
  isObject(v.wake);

export class ReplyOutbox {
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
    private readonly onDamaged?: (key: string) => void,
  ) {}

  list(): KeptReply[] {
    try {
      return this.read().list;
    } catch {
      return [];
    }
  }

  put(e: KeptReply): void {
    this.change((list) => [...list.filter((x) => x.client_msg_id !== e.client_msg_id), e]);
  }

  replace(clientMsgId: string, e: KeptReply): void {
    this.change((list) =>
      list.some((x) => x.client_msg_id === clientMsgId)
        ? list.map((x) => (x.client_msg_id === clientMsgId ? e : x))
        : undefined,
    );
  }

  remove(gone: (e: KeptReply) => boolean): void {
    this.change((list) => (list.some(gone) ? list.filter((x) => !gone(x)) : undefined));
  }

  sweepDamaged(keepMs: number): void {
    for (const key of this.store.kvKeysWithPrefix(ASIDE)) {
      const at = Number(key.slice(ASIDE.length).split(":")[0]);
      if (!(this.now() - at < keepMs)) this.store.deleteKv(key);
    }
    if (this.read().damaged !== undefined) this.change((list) => list);
  }

  private read(): { list: KeptReply[]; damaged?: string } {
    const raw = this.store.getKv(KEY);
    if (raw === undefined) return { list: [] };
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      return { list: [], damaged: raw };
    }
    if (!Array.isArray(v)) return { list: [], damaged: raw };
    const list = v.filter(isKept);
    return list.length === v.length ? { list } : { list, damaged: raw };
  }

  private change(to: (list: KeptReply[]) => KeptReply[] | undefined): void {
    const { list, damaged } = this.read();
    const next = to(list);
    if (!next) return;
    if (damaged !== undefined) {
      const hash = createHash("sha256").update(damaged).digest("hex").slice(0, 16);
      if (!this.store.kvKeysWithPrefix(ASIDE).some((k) => k.endsWith(`:${hash}`))) {
        const key = `${ASIDE}${this.now()}:${hash}`;
        this.store.setKv(key, damaged);
        this.onDamaged?.(key);
      }
    }
    this.store.setKv(KEY, JSON.stringify(next));
  }
}
