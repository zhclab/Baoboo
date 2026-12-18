// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Store } from "../core/store.js";
import type { TaskWake } from "./engine.js";
import type { BindingRecord } from "../session-bind/bind-store.js";

export const REPLY_KEEP_MS = 24 * 3_600_000;
export const KEPT_WHY =
  "Baoboo could not be reached just now. Your answer is kept on this computer and offered again for up to a day; it may still not be posted. Do not send it again.";

export interface KeptReply {
  wake_id: string;
  task_id: string;
  client_msg_id: string;
  body: Record<string, unknown>;
  wake: TaskWake;
  since: number;
  binding?: BindingRecord;
}
export type KeptResult = "posted" | "given_up" | "stopped" | "held";

const KEY = "reply_outbox";

export class ReplyOutbox {
  constructor(private readonly store: Store) {}

  list(): KeptReply[] {
    try {
      const v = JSON.parse(this.store.getKv(KEY) ?? "[]") as unknown;
      return Array.isArray(v) ? (v as KeptReply[]) : [];
    } catch {
      return [];
    }
  }

  put(e: KeptReply): void {
    this.write([...this.list().filter((x) => x.client_msg_id !== e.client_msg_id), e]);
  }

  remove(clientMsgId: string): void {
    this.write(this.list().filter((x) => x.client_msg_id !== clientMsgId));
  }

  private write(list: KeptReply[]): void {
    this.store.setKv(KEY, JSON.stringify(list));
  }
}
