// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";

export type CodexTurnStatus = "completed" | "interrupted" | "failed" | "running" | "absent";

export interface CodexTurnInput {
  clientId: string | null;
  text: string;
  kind: string;
}

export interface CodexBareUserItem {
  text: string;
  at: number;
}

export interface CodexTurnView {
  turnId: string;
  status: CodexTurnStatus;
  inputs: CodexTurnInput[];
  bareUserItems: CodexBareUserItem[];
  unknownKinds: string[];
  lastAgentText: string | null;
  rootTurnId: string | null;
  parentTurnId: string | null;
  tools: string[];
  trigger: string | null;
  error?: { code?: string; message?: string };
  abortReason?: string;
  version: string | null;
  versionMeasured: boolean;
  endOffset: number;
}

const KINDS_0_167: readonly string[] = [
  "compacted",
  "event_msg/item_completed/AgentMessage",
  "event_msg/item_completed/CollabAgentToolCall",
  "event_msg/item_completed/CommandExecution",
  "event_msg/item_completed/ContextCompaction",
  "event_msg/item_completed/Reasoning",
  "event_msg/item_completed/UserMessage",
  "event_msg/task_complete",
  "event_msg/task_started",
  "event_msg/thread_settings_applied",
  "event_msg/token_count",
  "event_msg/turn_aborted",
  "response_item/function_call",
  "response_item/function_call_output",
  "response_item/message",
  "response_item/reasoning",
  "session_meta",
  "token_usage_record",
  "turn_context",
  "world_state",
];
export const MEASURED_RECORD_KINDS: Readonly<Record<string, readonly string[]>> = {
  "0.167.1": KINDS_0_167,
  "0.169.0": KINDS_0_167,
};

const OWN_USER_ITEMS: ReadonlyArray<{ provenance: string; kind: string }> = [
  { provenance: "harness", kind: "environments.environment_context" },
  { provenance: "harness", kind: "generic.turn_aborted" },
  { provenance: "tool", kind: "multi_agent.subagent_notification" },
];

interface Rec {
  type?: string;
  payload?: Record<string, unknown>;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

export function recordKind(r: Rec): string {
  const t = r.type ?? "?";
  if (t !== "event_msg" && t !== "response_item") return t;
  const pt = str(r.payload?.type) ?? "?";
  if (t === "event_msg" && (pt === "item_completed" || pt === "item_started"))
    return `${t}/${pt}/${str(obj(r.payload?.item)?.type) ?? "?"}`;
  return `${t}/${pt}`;
}

function turnOf(r: Rec): string | null {
  const p = r.payload;
  if (!p) return null;
  return (
    str(p.turn_id) ??
    str(obj(p.turn_attribution)?.turn_id) ??
    str(obj(p.internal_chat_message_metadata_passthrough)?.turn_id)
  );
}

function contentText(content: unknown): { text: string; kind: string } {
  const parts = Array.isArray(content) ? content : [];
  const texts: string[] = [];
  const kinds: string[] = [];
  for (const c of parts) {
    const o = obj(c);
    if (!o) continue;
    const k = str(o.type) ?? "?";
    if (!kinds.includes(k)) kinds.push(k);
    const t = str(o.text);
    if (t !== null) texts.push(t);
  }
  return { text: texts.join("\n"), kind: kinds.join("+").toLowerCase() || "empty" };
}

function isUserMessage(r: Rec): boolean {
  return (
    r.type === "event_msg" &&
    r.payload?.type === "item_completed" &&
    obj(r.payload.item)?.type === "UserMessage"
  );
}

function userHistoryItem(r: Rec): { text: string; own: boolean } | null {
  const p = r.payload;
  if (r.type !== "response_item" || p?.type !== "message" || p.role !== "user") return null;
  const meta = obj(p.internal_chat_message_metadata_passthrough);
  const kinds = Array.isArray(meta?.content_item_kinds) ? meta.content_item_kinds : [];
  const provs = Array.isArray(meta?.content_item_metadata)
    ? meta.content_item_metadata.map((m) => str(obj(obj(m)?.provenance)?.type))
    : [];
  const own =
    kinds.length > 0 &&
    kinds.length === provs.length &&
    kinds.every((k, i) => OWN_USER_ITEMS.some((o) => o.kind === k && o.provenance === provs[i]));
  return { text: contentText(p.content).text, own };
}

interface Line {
  rec: Rec;
  at: number;
}

function readLines(file: string, from: number): { lines: Line[]; end: number } {
  let buf: Buffer;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, Math.min(from, size));
      buf = Buffer.alloc(size - start);
      let got = 0;
      while (got < buf.length) {
        const n = fs.readSync(fd, buf, got, buf.length - got, start + got);
        if (n <= 0) break;
        got += n;
      }
      buf = buf.subarray(0, got);
      from = start;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { lines: [], end: from };
  }
  const lines: Line[] = [];
  let pos = 0;
  for (;;) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    const raw = buf.subarray(pos, nl).toString("utf8").trim();
    if (raw) {
      let rec: Rec;
      try {
        const v = JSON.parse(raw) as unknown;
        rec = obj(v) ? (v as Rec) : { type: "unparsable" };
      } catch {
        rec = { type: "unparsable" };
      }
      lines.push({ rec, at: from + pos });
    }
    pos = nl + 1;
  }
  return { lines, end: from + pos };
}

export function recordVersion(file: string): string | null {
  const { lines } = readLines(file, 0);
  const first = lines[0]?.rec;
  return first?.type === "session_meta" ? str(first.payload?.cli_version) : null;
}

export function readCodexTurn(
  recordPath: string,
  turnId: string,
  fromOffset = 0,
  opts: { version?: string | null } = {},
): CodexTurnView {
  const { lines, end } = readLines(recordPath, fromOffset);
  const version = opts.version !== undefined ? opts.version : recordVersion(recordPath);
  const measured = version !== null ? MEASURED_RECORD_KINDS[version] : undefined;
  const view: CodexTurnView = {
    turnId,
    status: "absent",
    inputs: [],
    bareUserItems: [],
    unknownKinds: [],
    lastAgentText: null,
    rootTurnId: null,
    parentTurnId: null,
    tools: [],
    trigger: null,
    version,
    versionMeasured: !!measured,
    endOffset: end,
  };
  let lastAgentItem: string | null = null;
  let finalText: string | null = null;
  let ended = false;
  const history: Array<{ text: string; at: number }> = [];
  const messages: string[] = [];
  const unknown = new Set<string>();
  for (const { rec, at } of lines) {
    if (!ended) {
      const kind = recordKind(rec);
      if (!measured || !measured.includes(kind)) unknown.add(kind);
      const h = userHistoryItem(rec);
      if (h && !h.own) history.push({ text: h.text, at });
      if (isUserMessage(rec)) messages.push(contentText(obj(rec.payload?.item)?.content).text);
    }
    if (turnOf(rec) !== turnId) continue;
    const p = rec.payload ?? {};
    if (rec.type === "event_msg" && p.type === "task_started") {
      const a = obj(p.turn_attribution);
      view.status = "running";
      view.trigger = str(a?.turn_trigger);
      view.rootTurnId = str(a?.root_turn_id) ?? str(p.root_turn_id);
      view.parentTurnId = str(a?.parent_turn_id);
    } else if (isUserMessage(rec)) {
      const item = obj(p.item) ?? {};
      const c = contentText(item.content);
      view.inputs.push({ clientId: str(item.client_id), text: c.text, kind: c.kind });
    } else if (rec.type === "event_msg" && p.type === "item_completed") {
      const item = obj(p.item);
      if (item?.type === "AgentMessage") {
        const t = contentText(item.content).text;
        if (t.trim()) lastAgentItem = t;
      }
    } else if (
      rec.type === "response_item" &&
      (p.type === "function_call" || p.type === "custom_tool_call")
    ) {
      const name = str(p.name);
      if (name) view.tools.push(str(p.namespace) ? `${str(p.namespace)}.${name}` : name);
    } else if (rec.type === "event_msg" && p.type === "task_complete") {
      ended = true;
      finalText = str(p.last_agent_message);
      const err = obj(p.error);
      if (err || (p.error !== undefined && p.error !== null)) {
        view.status = "failed";
        view.error = {
          ...(str(err?.codex_error_info) ? { code: str(err?.codex_error_info)! } : {}),
          ...(str(err?.message) ? { message: str(err?.message)!.slice(0, 400) } : {}),
        };
      } else view.status = "completed";
    } else if (rec.type === "event_msg" && p.type === "turn_aborted") {
      ended = true;
      view.status = "interrupted";
      view.abortReason = str(p.reason) ?? undefined;
    }
  }
  view.lastAgentText = finalText !== null && finalText.trim() ? finalText : lastAgentItem;
  const pool = [...messages];
  for (const h of history) {
    const i = pool.indexOf(h.text);
    if (i >= 0) pool.splice(i, 1);
    else view.bareUserItems.push(h);
  }
  view.unknownKinds = [...unknown].sort();
  return view;
}

export function findCodexTurnsWith(
  recordPath: string,
  needle: string,
  fromOffset = 0,
): Array<{ turnId: string; trigger: string | null }> {
  if (!needle) return [];
  const { lines } = readLines(recordPath, fromOffset);
  const triggers = new Map<string, string | null>();
  const out: Array<{ turnId: string; trigger: string | null }> = [];
  for (const { rec } of lines) {
    const p = rec.payload ?? {};
    const t = turnOf(rec);
    if (!t) continue;
    if (rec.type === "event_msg" && p.type === "task_started")
      triggers.set(t, str(obj(p.turn_attribution)?.turn_trigger));
    if (
      isUserMessage(rec) &&
      contentText(obj(p.item)?.content).text.includes(needle) &&
      !out.some((o) => o.turnId === t)
    )
      out.push({ turnId: t, trigger: triggers.get(t) ?? null });
  }
  return out;
}
