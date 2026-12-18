// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { StreamEvent } from "../session-bind/turns.js";
import { TASK_REPLY_TOOL_FULL } from "./reply-mcp.js";

const CUT_STOPS = new Set(["refusal", "max_tokens", "model_context_window_exceeded"]);

interface Block {
  type?: unknown;
  name?: unknown;
  input?: unknown;
}

export function cutReplyTexts(events: readonly StreamEvent[]): Set<string> {
  const out = new Set<string>();
  for (const ev of events) {
    if (ev.type !== "assistant") continue;
    const msg = ev.message as { stop_reason?: unknown; content?: unknown } | undefined;
    if (!msg || !CUT_STOPS.has(String(msg.stop_reason ?? ""))) continue;
    for (const b of Array.isArray(msg.content) ? (msg.content as Block[]) : []) {
      if (b?.type !== "tool_use" || b.name !== TASK_REPLY_TOOL_FULL) continue;
      const t = (b.input as { text?: unknown } | undefined)?.text;
      if (typeof t === "string") out.add(t);
    }
  }
  return out;
}

export type PickedAnswer =
  | { kind: "answer"; text: string }
  | { kind: "cut" }
  | { kind: "none" };

export function pickAnswer(calls: readonly string[], events: readonly StreamEvent[]): PickedAnswer {
  if (calls.length === 0) return { kind: "none" };
  const cut = cutReplyTexts(events);
  const whole = calls.filter(
    (t, i) =>
      !cut.has(t) &&
      !calls.slice(i + 1).some((later) => later.length > t.length && later.startsWith(t.trimEnd())),
  );
  const last = whole[whole.length - 1];
  return last === undefined ? { kind: "cut" } : { kind: "answer", text: last };
}

export const NO_ANSWER_LINE: Record<"cut" | "none", string> = {
  cut: "My answer was cut off before it was finished, so I did not send it. Please ask again.",
  none: "I finished without writing an answer to this. Please ask again, or ask it in other words.",
};

export const REPLY_KEPT_NOTE =
  "Saved for checking. When you finish, Baoboo tries to post your last complete answer to the chat this request came from, if it is allowed. To revise it, call reply with the whole answer.";
