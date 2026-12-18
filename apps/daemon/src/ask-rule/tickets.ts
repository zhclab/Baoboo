// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AskTicketHook } from "../api/client.js";
import type { Store } from "../core/store.js";
import { ASK_TICKET_HEADER, AskTicketSchema } from "./index.js";

const KEY = (wakeId: string): string => `ask_ticket:${wakeId}`;

export const THIS_AI_RULE_KEY = "ask_rule:this_ai";
export type ThisAiRule = "new" | "old" | "unknown";
export function thisAiRule(store: Pick<Store, "getKv">): ThisAiRule {
  const v = store.getKv(THIS_AI_RULE_KEY);
  return v === "new" || v === "old" ? v : "unknown";
}

const WAKE_CALL = /\/v1\/wakes\/([^/]+)\/([a-z]+)$/;
const MESSAGE_POST = /\/v1\/conversations\/[^/]+\/messages$/;
const TICKETED = new Set(["status", "renew", "done", "report"]);
const ENDS = new Set(["done", "release"]);
const FINAL_REFUSAL = new Set([404, 409]);

function wakeCall(path: string): { wakeId: string; verb: string } | null {
  const m = WAKE_CALL.exec(path);
  if (!m?.[1] || !m[2]) return null;
  try {
    return { wakeId: decodeURIComponent(m[1]), verb: m[2] };
  } catch {
    return null;
  }
}

export class AskTicketBook implements AskTicketHook {
  constructor(private readonly store: Pick<Store, "getKv" | "setKv" | "deleteKv">) {}

  ticketFor(wakeId: string): string | undefined {
    return this.store.getKv(KEY(wakeId));
  }

  headers(method: string, path: string, body: unknown): Record<string, string> {
    if (method.toUpperCase() !== "POST") return {};
    let wakeId: string | undefined;
    const w = wakeCall(path);
    if (w && TICKETED.has(w.verb)) wakeId = w.wakeId;
    else if (MESSAGE_POST.test(path) && body && typeof body === "object") {
      const id = (body as { wake_id?: unknown }).wake_id;
      if (typeof id === "string") wakeId = id;
    }
    const nonce = wakeId ? this.ticketFor(wakeId) : undefined;
    return nonce ? { [ASK_TICKET_HEADER]: nonce } : {};
  }

  seen(method: string, path: string, json: unknown): void {
    if (method.toUpperCase() !== "POST") return;
    const w = wakeCall(path);
    if (!w) return;
    if (w.verb === "claim") {
      const t = AskTicketSchema.safeParse(
        json && typeof json === "object"
          ? (json as { ask_ticket?: unknown }).ask_ticket
          : undefined,
      );
      if (t.success) this.store.setKv(KEY(w.wakeId), t.data.nonce);
      else this.store.deleteKv(KEY(w.wakeId));
      this.store.setKv(THIS_AI_RULE_KEY, t.success ? "new" : "old");
    } else if (ENDS.has(w.verb)) this.store.deleteKv(KEY(w.wakeId));
  }

  refused(method: string, path: string, status: number): void {
    if (method.toUpperCase() !== "POST" || !FINAL_REFUSAL.has(status)) return;
    const w = wakeCall(path);
    if (w && ENDS.has(w.verb)) this.store.deleteKv(KEY(w.wakeId));
  }

  forget(wakeId: string): void {
    this.store.deleteKv(KEY(wakeId));
  }
}
