// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

type Check = (v: unknown) => boolean;
const str: Check = (v) => typeof v === "string";
const int: Check = (v) => Number.isInteger(v);
const bool: Check = (v) => typeof v === "boolean";
const strOrNull: Check = (v) => v === null || typeof v === "string";
const any: Check = () => true;

export const REGISTRY_READ_FIELDS: Readonly<Record<string, Check>> = {
  pid: int,
  sessionId: str,
  cwd: str,
  startedAt: int,
  procStart: str,
  version: str,
  kind: str,
  entrypoint: str,
  pidDomain: str,
  messagingSocketPath: str,
  status: str,
  updatedAt: int,
  statusUpdatedAt: int,
  waitingFor: str,
};

export const REGISTRY_UNREAD_FIELDS: ReadonlySet<string> = new Set([
  "peerProtocol",
  "peerFeatures",
  "asksForConvertedSkills",
  "name",
  "nameSource",
  "nameSince",
]);

let unreadSink: ((line: string) => void) | undefined;
const unreadNoted = new Set<string>();
export function onNewRegistryField(sink: ((line: string) => void) | undefined): void {
  unreadSink = sink;
}
function noteNewField(k: string, version: unknown): void {
  if (unreadNoted.has(k)) return;
  unreadNoted.add(k);
  unreadSink?.(
    `claude-code registry: new field ${JSON.stringify(k.slice(0, 64))} (version ${typeof version === "string" ? version.slice(0, 32) : "none"}); Baoboo never reads it, so it is accepted`,
  );
}
export function resetNewRegistryFieldNotes(): void {
  unreadNoted.clear();
}

const REGISTRY_REQUIRED = [
  "pid",
  "sessionId",
  "cwd",
  "startedAt",
  "procStart",
  "version",
  "kind",
  "entrypoint",
  "messagingSocketPath",
];

const LINUX_REGISTRY_FACTS: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
  "2.1.325": {
    procStart: (v) => typeof v === "string" && /^\d{1,15}$/.test(v),
    pidDomain: (v) => typeof v === "string" && /^linux:[0-9a-f]{32}:pid:\[\d+\]$/.test(v),
    messagingSocketPath: (v) =>
      typeof v === "string" && /^\/run\/user\/\d+\/cc-socks\/\d+\.sock$/.test(v),
  },
};

export function registryNonConformance(j: Record<string, unknown>): string | null {
  let facts: Readonly<Record<string, Check>> = {};
  if (typeof j.pidDomain === "string" && j.pidDomain.startsWith("linux:")) {
    const v = typeof j.version === "string" ? j.version : "";
    const f = LINUX_REGISTRY_FACTS[v];
    if (!f) return `registry format not measured on linux for version ${v || "(none)"}`;
    facts = f;
  }
  for (const k of Object.keys(j)) {
    const check = Object.hasOwn(facts, k)
      ? facts[k]
      : Object.hasOwn(REGISTRY_READ_FIELDS, k)
        ? REGISTRY_READ_FIELDS[k]
        : undefined;
    if (check) {
      if (!check(j[k])) return `field ${k} has an unrecorded type`;
      continue;
    }
    if (!REGISTRY_UNREAD_FIELDS.has(k)) noteNewField(k, j.version);
  }
  for (const k of REGISTRY_REQUIRED) if (!(k in j)) return `missing field ${k}`;
  if ("status" in j !== "statusUpdatedAt" in j) return "status without statusUpdatedAt";
  if ("waitingFor" in j && j.status !== "waiting") return "waitingFor without status waiting";
  return null;
}

export const TRANSCRIPT_KINDS_OBSERVED: ReadonlySet<string> = new Set([
  "user",
  "assistant",
  "system/turn_duration",
  "system/informational",
  "system/local_command",
  "queue-operation/enqueue",
  "queue-operation/dequeue",
  "queue-operation/remove",
  "attachment/queued_command",
  "attachment/total_tokens_reminder",
  "attachment/prompt_snapshot",
  "attachment/model",
  "attachment/session_context",
  "attachment/date",
  "attachment/credential_org",
  "attachment/remote_session_change",
  "attachment/environment",
  "attachment/deferred_tools_delta",
  "attachment/agent_listing_delta",
  "attachment/skill_listing",
  "attachment/mcp_instructions_delta",
  "attachment/max_turns_reached",
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "session-owner",
  "atis-latch",
  "last-prompt",
  "mode",
  "file-history-snapshot",
  "cost-state",
  "permission-mode",
  "ai-title",
  "tools-used",
  "file-history-delta",
  "attachment/edited_text_file",
  "attachment/deferred_tools_record",
  "attachment/hook_success",
  "system/stop_hook_summary",
  "system/compact_boundary",
  "attachment/file",
  "attachment/already_read_file",
  "attachment/instructions",
  "attachment/thinking_drop",
  "data-flow-records",
  "data-flow-incomplete",
  "derived-from",
  "attachment/silent_turn_reminder",
  "attachment/auto_mode",
  "attachment/compact_file_reference",
  "api-request-route",
  "call-started",
  "declined-call",
]);

export const OUT_OF_CHAIN_KINDS: ReadonlySet<string> = new Set([
  "data-flow-records",
  "data-flow-incomplete",
  "derived-from",
  "api-request-route",
  "call-started",
  "declined-call",
]);

export function transcriptKind(r: Record<string, unknown>): string {
  const t = String(r.type);
  if (t === "system") return `system/${String(r.subtype)}`;
  if (t === "queue-operation") return `queue-operation/${String(r.operation)}`;
  if (t === "attachment")
    return `attachment/${String((r.attachment as { type?: unknown } | undefined)?.type)}`;
  return t;
}

const COMMON: Readonly<Record<string, Check>> = {
  parentUuid: strOrNull,
  isSidechain: bool,
  sessionId: str,
  timestamp: str,
  uuid: str,
  version: str,
  cwd: str,
  entrypoint: str,
};
const REQUIRED_BY_KIND: Readonly<Record<string, Readonly<Record<string, Check>>>> = {
  user: { ...COMMON, message: any },
  assistant: { ...COMMON, message: any, requestId: str },
  "system/turn_duration": { ...COMMON, subtype: str },
  "system/informational": { ...COMMON, subtype: str, content: str },
  "system/local_command": { ...COMMON, subtype: str },
  "queue-operation/enqueue": { operation: str, sessionId: str, timestamp: str },
  "queue-operation/dequeue": { operation: str, sessionId: str, timestamp: str },
  "queue-operation/remove": { operation: str, sessionId: str, timestamp: str },
  "attachment/queued_command": { ...COMMON, attachment: any },
};

function isSyntheticAssistant(r: Record<string, unknown>): boolean {
  return (
    r.type === "assistant" &&
    (r.message as { model?: unknown } | undefined)?.model === "<synthetic>"
  );
}

export function recordNonConformance(r: Record<string, unknown>): string | null {
  const kind = transcriptKind(r);
  if (!TRANSCRIPT_KINDS_OBSERVED.has(kind)) return `record kind ${kind} never recorded`;
  if (OUT_OF_CHAIN_KINDS.has(kind) && "uuid" in r) return `${kind}: a uuid was never recorded`;
  const req = REQUIRED_BY_KIND[kind];
  if (req)
    for (const [k, check] of Object.entries(req)) {
      if (k === "requestId" && !(k in r) && isSyntheticAssistant(r)) continue;
      if (!(k in r) || !check(r[k])) return `${kind}: field ${k} missing or of an unrecorded type`;
    }
  if (kind === "user" || kind === "assistant") {
    const m = r.message as { role?: unknown; content?: unknown; stop_reason?: unknown } | undefined;
    if (!m || m.role !== kind) return `${kind}: message.role`;
    if (kind === "user" && !(typeof m.content === "string" || Array.isArray(m.content)))
      return "user: message.content";
    if (kind === "assistant" && !Array.isArray(m.content)) return "assistant: message.content";
    if (kind === "assistant" && !(m.stop_reason === null || typeof m.stop_reason === "string"))
      return "assistant: message.stop_reason";
  }
  if (kind === "attachment/queued_command") {
    const a = r.attachment as { prompt?: unknown } | undefined;
    if (typeof a?.prompt !== "string") return "queued_command: prompt";
  }
  return null;
}

const checked = new WeakMap<object, string | null>();

export function transcriptNonConformance(
  records: ReadonlyArray<Record<string, unknown>>,
): string | null {
  for (const r of records) {
    let why = checked.get(r);
    if (why === undefined) {
      why = recordNonConformance(r);
      checked.set(r, why);
    }
    if (why) return why;
  }
  return null;
}

export const TRAILING_RECORD_TYPES: ReadonlySet<string> = new Set([
  "cost-state",
  "last-prompt",
  "tools-used",
  "file-history-snapshot",
  "ai-title",
  "mode",
  "permission-mode",
  "session-owner",
  "atis-latch",
  "data-flow-records",
  "data-flow-incomplete",
  "derived-from",
  "api-request-route",
  "call-started",
  "declined-call",
]);

export function recordedRole(kind: string): "trailing" | "context" | undefined {
  if (!TRANSCRIPT_KINDS_OBSERVED.has(kind)) return undefined;
  return TRAILING_RECORD_TYPES.has(kind) ? "trailing" : "context";
}
