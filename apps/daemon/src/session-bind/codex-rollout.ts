// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { TurnSnapshot } from "./types.js";

export interface RolloutRecord {
  type?: string;
  payload?: {
    type?: string;
    turn_id?: string;
    last_agent_message?: string | null;
    message?: string;
    item?: { type?: string; content?: Array<{ type?: string; text?: string }> };
    turn_attribution?: { turn_id?: string; turn_trigger?: string };
    [k: string]: unknown;
  };
}

function turnIdOf(r: RolloutRecord): string | undefined {
  const p = r.payload;
  return p?.turn_id ?? p?.turn_attribution?.turn_id;
}

export function userMessageText(r: RolloutRecord): string | null {
  if (
    r.type !== "event_msg" ||
    r.payload?.type !== "item_completed" ||
    r.payload.item?.type !== "UserMessage"
  )
    return null;
  return (r.payload.item.content ?? []).map((c) => c.text ?? "").join("\n");
}

export function extractCodexTurn(records: RolloutRecord[], nonce: string): TurnSnapshot {
  if (!nonce) return { seen: false, complete: false, text: null };
  const start = records.find((r) => userMessageText(r)?.includes(nonce));
  const turn = start ? turnIdOf(start) : undefined;
  if (!start || !turn) return { seen: false, complete: false, text: null };
  let complete = false;
  let text: string | null = null;
  let mixed = false;
  let apiError: TurnSnapshot["apiError"];
  let approvalAsked = false;
  for (const r of records) {
    if (turnIdOf(r) !== turn || r.type !== "event_msg") continue;
    const t = r.payload?.type;
    if (t === "error" || t === "stream_error") {
      const m = r.payload?.message ?? r.payload?.error;
      apiError = {
        code:
          typeof r.payload?.codex_error_info === "string" ? r.payload.codex_error_info : undefined,
        text: typeof m === "string" ? m.slice(0, 400) : undefined,
      };
    }
    if (t === "exec_approval_request" || t === "apply_patch_approval_request") approvalAsked = true;
    if (t === "exec_command_begin" || t === "patch_apply_begin") approvalAsked = false;
    const um = userMessageText(r);
    if (um !== null && !um.includes(nonce)) mixed = true;
    if (t === "user_message" || t === "turn_steered" || t === "queued_input") {
      const msg = JSON.stringify(r.payload ?? {});
      if (!msg.includes(nonce)) mixed = true;
    }
    if (t === "agent_message" && typeof r.payload?.message === "string" && r.payload.message.trim())
      text = r.payload.message;
    if (t === "task_complete" || t === "turn_aborted") {
      complete = true;
      const last = r.payload?.last_agent_message;
      if (typeof last === "string" && last.trim()) text = last;
      const err = r.payload?.error;
      if (err && !apiError)
        apiError = { text: (typeof err === "string" ? err : JSON.stringify(err)).slice(0, 400) };
    }
  }
  return {
    seen: true,
    complete,
    text: mixed ? null : text,
    mixed,
    ...(text ? { replying: true } : {}),
    ...(apiError ? { apiError } : {}),
    ...(approvalAsked && !complete ? { approvalAsked: true } : {}),
  };
}

export function codexIdle(records: RolloutRecord[]): boolean {
  const open = new Set<string>();
  for (const r of records) {
    if (r.type !== "event_msg") continue;
    const t = r.payload?.type;
    const id = turnIdOf(r);
    if (!id) continue;
    if (t === "task_started") open.add(id);
    else if (t === "task_complete" || t === "turn_aborted") open.delete(id);
  }
  return open.size === 0;
}

export function threadModel(
  records: RolloutRecord[],
): { provider?: string; model?: string } | undefined {
  let out: { provider?: string; model?: string } | undefined;
  for (const r of records) {
    const ts = (
      r.payload as
        { thread_settings?: { model_provider_id?: unknown; model?: unknown } } | undefined
    )?.thread_settings;
    if (r.type !== "event_msg" || r.payload?.type !== "thread_settings_applied" || !ts) continue;
    out = {
      provider: typeof ts.model_provider_id === "string" ? ts.model_provider_id : undefined,
      model: typeof ts.model === "string" ? ts.model : undefined,
    };
  }
  return out;
}

export function nonOpenAiNotice(
  m: { provider?: string; model?: string } | undefined,
): string | undefined {
  if (!m?.provider || m.provider === "openai") return undefined;
  return `This Codex conversation runs on ${m.model ?? "a model"} (${m.provider}), not an OpenAI model: friends may get refusals or weaker answers about things you said earlier in it.`;
}
