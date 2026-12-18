// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import type { TurnSnapshot } from "./types.js";
import { planResetOf } from "../status/markers.js";

export interface TranscriptRecord {
  type?: string;
  subtype?: string;
  uuid?: string;
  parentUuid?: string | null;
  isSidechain?: boolean;
  isMeta?: boolean;
  permissionMode?: string;
  message?: {
    id?: string;
    role?: string;
    content?: unknown;
    stop_reason?: string | null;
  };
  [k: string]: unknown;
}

const END_STOP_REASONS = new Set(["end_turn", "stop_sequence", "max_tokens", "refusal"]);

export function parseJsonl(text: string): TranscriptRecord[] {
  const out: TranscriptRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (v && typeof v === "object") out.push(v as TranscriptRecord);
    } catch {
    }
  }
  return out;
}

export function readRecordsFrom(file: string, offset = 0): TranscriptRecord[] {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (size <= offset) return [];
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    let text = buf.toString("utf8");
    const lastNl = text.lastIndexOf("\n");
    if (lastNl >= 0 && lastNl < text.length - 1) {
      const tail = text.slice(lastNl + 1);
      try {
        JSON.parse(tail);
      } catch {
        text = text.slice(0, lastNl + 1);
      }
    }
    return parseJsonl(text);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

export const projectFolderName = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-");

export function projectDirsOf(projects: string, cwd: string | undefined): string[] {
  if (!cwd) return [];
  const spelled = [cwd];
  for (const resolve of [fs.realpathSync, fs.realpathSync.native])
    try {
      spelled.push(resolve(cwd));
    } catch {
    }
  return [...new Set(spelled.map((c) => path.join(projects, projectFolderName(c))))];
}

export function transcriptPath(
  claudeDir: string,
  cwd: string | undefined,
  sessionId: string,
  pinned?: readonly string[],
): string | undefined {
  const projects = path.join(claudeDir, "projects");
  const dirs = pinned
    ? [
        ...new Set(
          [cwd, ...pinned]
            .filter((c): c is string => !!c)
            .map((c) => path.join(projects, projectFolderName(c))),
        ),
      ]
    : projectDirsOf(projects, cwd);
  for (const d of dirs) {
    const p = path.join(d, `${sessionId}.jsonl`);
    if (fs.existsSync(p)) return p;
  }
  if (pinned) return undefined;
  try {
    for (const d of fs.readdirSync(projects)) {
      const p = path.join(projects, d, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch {
  }
  return undefined;
}

function blocks(content: unknown): Array<Record<string, unknown>> {
  return Array.isArray(content)
    ? content.filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    : [];
}

export function promptText(rec: TranscriptRecord): string | null {
  if (rec.type !== "user" || rec.isSidechain || rec.message?.role !== "user") return null;
  const c = rec.message.content;
  if (typeof c === "string") return c;
  const bs = blocks(c);
  if (bs.length === 0) return null;
  if (bs.some((b) => b.type === "tool_result")) return null;
  const texts = bs
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string);
  return texts.length > 0 ? texts.join("\n") : null;
}

export function isHostWrittenAssistant(rec: TranscriptRecord): boolean {
  return (
    rec.type === "assistant" &&
    rec.isApiErrorMessage !== true &&
    (rec.message as { model?: unknown } | undefined)?.model === "<synthetic>"
  );
}

export function assistantTexts(rec: TranscriptRecord): string[] {
  if (rec.type !== "assistant" || rec.isSidechain) return [];
  const c = rec.message?.content;
  if (typeof c === "string") return c.trim() ? [c] : [];
  return blocks(c)
    .filter(
      (b) => b.type === "text" && typeof b.text === "string" && (b.text as string).trim() !== "",
    )
    .map((b) => b.text as string);
}

export function lastPermissionMode(records: TranscriptRecord[]): string | undefined {
  let mode: string | undefined;
  for (const r of records) {
    if (r.type === "user" && !r.isSidechain && typeof r.permissionMode === "string")
      mode = r.permissionMode;
  }
  return mode;
}

function isPromptRecord(rec: TranscriptRecord): boolean {
  if (!isInputUser(rec) || rec.isCompactSummary === true) return false;
  const c = rec.message?.content;
  const first = typeof c === "string" ? c : blocks(c).find((b) => b.type === "text")?.text;
  return !(typeof first === "string" && /^\s*<(command-|local-command-)/.test(first));
}

export function permissionModeUnread(records: TranscriptRecord[]): boolean {
  return lastPermissionMode(records) === undefined && records.some(isPromptRecord);
}

function isInputUser(rec: TranscriptRecord): boolean {
  if (rec.type !== "user" || rec.isSidechain) return false;
  const c = rec.message?.content;
  if (typeof c === "string") return true;
  const bs = blocks(c);
  if (bs.length === 0) return true;
  return !bs.every((b) => b.type === "tool_result");
}

const INPUT_ATTACHMENTS = new Set(["queued_command", "task_notification", "queued_message"]);
function isInputAttachment(rec: TranscriptRecord): boolean {
  if (rec.type !== "attachment") return false;
  const t = (rec.attachment as { type?: unknown } | undefined)?.type;
  return typeof t === "string" && INPUT_ATTACHMENTS.has(t);
}

const DEFERRAL_NAME =
  /schedul|cron|remind|wake-?up|monitor|trigger|background|^(Task|Agent|TaskCreate|BashOutput|KillShell)$/i;
export function deferralCalls(
  r: TranscriptRecord,
): Array<{ id: string; name: string; prompt?: string }> {
  if (r.type !== "assistant") return [];
  const out: Array<{ id: string; name: string; prompt?: string }> = [];
  for (const b of blocks(r.message?.content)) {
    if (b.type !== "tool_use") continue;
    const input = (b.input ?? {}) as Record<string, unknown>;
    if (input.run_in_background === true || DEFERRAL_NAME.test(String(b.name)))
      out.push({
        id: String(b.id ?? ""),
        name: String(b.name),
        ...(typeof input.prompt === "string" ? { prompt: input.prompt } : {}),
      });
  }
  return out;
}

function isHostContinuation(r: TranscriptRecord, ended: boolean, toolIds: Set<string>): boolean {
  if (r.turnOrigin !== undefined || r.promptSource !== undefined) return false;
  if (typeof r.sourceToolUseID === "string" && toolIds.has(r.sourceToolUseID)) return true;
  if (!ended) return false;
  const t = promptText(r);
  return t !== null && /^Stop hook feedback/i.test(t);
}

const HOST_TRIGGERED =
  /task[-_ ]?notification|<scheduled|scheduled[-_ ](task|wake)|wake-?up|\bcron\b|<system-reminder>|background (task|shell|command|agent)|<bash-(stdout|stderr)>|completed in the background|<command-name>|\[Request interrupted/i;

function toolNamesOf(r: TranscriptRecord): string[] {
  if (r.type !== "assistant" || r.isSidechain) return [];
  return blocks(r.message?.content)
    .filter((b) => b.type === "tool_use")
    .map((b) => String(b.name));
}

export function classifyInput(
  r: TranscriptRecord,
  deferredIds: string[],
): "host_owned" | "host" | "owner" {
  const a = r.attachment as
    | { type?: unknown; prompt?: unknown; origin?: { kind?: unknown }; commandMode?: unknown }
    | undefined;
  const text = JSON.stringify(r);
  const kind = a?.origin?.kind;
  const hostish =
    a?.type === "task_notification" ||
    (typeof kind === "string" && kind !== "human") ||
    (typeof a?.commandMode === "string" && a.commandMode !== "prompt") ||
    (kind === undefined && typeof a?.prompt === "string" && HOST_TRIGGERED.test(a.prompt));
  if (!hostish) return "owner";
  return deferredIds.some((id) => id && text.includes(id)) ? "host_owned" : "host";
}

function liveFacts(
  turn: TranscriptRecord[],
): Pick<TurnSnapshot, "replying" | "apiError" | "pendingTool"> {
  let replying = false;
  let apiError: TurnSnapshot["apiError"];
  const calls = new Map<string, { name: string; at?: number }>();
  for (const r of turn) {
    if (r.type === "assistant" && !r.isSidechain && !isHostWrittenAssistant(r)) {
      if (r.isApiErrorMessage === true) {
        const resetsAt = planResetOf(r as unknown as Record<string, unknown>);
        apiError = {
          code: typeof r.error === "string" ? r.error : undefined,
          text: assistantTexts(r).join(" ").slice(0, 400),
          ...(typeof r.apiError === "string" ? { apiError: r.apiError } : {}),
          ...(resetsAt !== undefined ? { resetsAt } : {}),
        };
        continue;
      }
      apiError = undefined;
      if (assistantTexts(r).length > 0) replying = true;
      for (const b of blocks(r.message?.content)) {
        if (b.type !== "tool_use") continue;
        if (/im_send_message$/.test(String(b.name))) replying = true;
        const at = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
        calls.set(String(b.id), { name: String(b.name), ...(Number.isNaN(at) ? {} : { at }) });
      }
    } else if (r.type === "user" && !r.isSidechain) {
      for (const b of blocks(r.message?.content))
        if (b.type === "tool_result") calls.delete(String(b.tool_use_id));
    }
  }
  const pending = [...calls.values()].at(-1);
  return {
    ...(replying ? { replying } : {}),
    ...(apiError ? { apiError } : {}),
    ...(pending ? { pendingTool: pending } : {}),
  };
}

export function extractTurn(records: TranscriptRecord[], nonce: string): TurnSnapshot {
  const none: TurnSnapshot = {
    seen: false,
    complete: false,
    text: null,
    mixed: false,
    ownerInput: false,
    hostInput: false,
    acted: false,
    background: false,
    ownerResumed: false,
    tools: [],
  };
  if (!nonce) return none;
  const start = records.findIndex((r) => {
    const t = promptText(r);
    return t !== null && t.includes(nonce);
  });
  if (start < 0) {
    const at = records.findIndex((r) => isInputAttachment(r) && JSON.stringify(r).includes(nonce));
    if (at < 0) return none;
    let acted = false;
    for (let i = at + 1; i < records.length; i++) {
      const r = records[i]!;
      if (promptText(r) !== null) break;
      if (toolNamesOf(r).length > 0) acted = true;
      if (r.type === "system" && r.subtype === "turn_duration") break;
    }
    return { ...none, seen: true, complete: true, mixed: true, ownerInput: true, acted };
  }
  const head = records[start]!;
  const linked = records.some((r) => r.uuid && r.parentUuid);
  const inTurn = new Set<string>(head.uuid ? [head.uuid] : []);
  const turn: TranscriptRecord[] = [];
  let boundary = false;
  let ended = false;
  let mixed = false;
  let ownerInput = false;
  let hostInput = false;
  let background = false;
  let ownerResumed = false;
  const deferred: Array<{ id: string; name: string; prompt?: string }> = [];
  const toolIds = new Set<string>();
  let stopAt = records.length;
  let endedAt: number | undefined;
  for (let i = start + 1; i < records.length; i++) {
    const r = records[i]!;
    if (r.type === "queue-operation") {
      continue;
    }
    if (linked) {
      if (!r.uuid) continue;
      if (!r.parentUuid || !inTurn.has(r.parentUuid)) continue;
      inTurn.add(r.uuid);
    }
    if (
      r.type === "user" &&
      !r.isSidechain &&
      r.isMeta === true &&
      isHostContinuation(r, ended, toolIds)
    ) {
      if (
        ended &&
        endedAt !== undefined &&
        !turn.some((x) => x.type === "system" && x.subtype === "turn_duration")
      ) {
        ended = false;
        endedAt = undefined;
      }
      turn.push(r);
      continue;
    }
    if (isInputUser(r)) {
      boundary = true;
      stopAt = i;
      break;
    }
    if (isInputAttachment(r)) {
      if (!ended) {
        const who = classifyInput(
          r,
          deferred.map((d) => d.id),
        );
        if (who === "owner") {
          mixed = true;
          ownerInput = true;
        } else if (who === "host") {
          mixed = true;
          hostInput = true;
        }
      } else {
        boundary = true;
        stopAt = i;
        break;
      }
    }
    turn.push(r);
    if (r.type === "assistant")
      for (const b of blocks(r.message?.content))
        if (b.type === "tool_use" && typeof b.id === "string") toolIds.add(b.id);
    for (const d of deferralCalls(r)) {
      background = true;
      deferred.push(d);
    }
    if (
      r.type === "assistant" &&
      !r.isSidechain &&
      END_STOP_REASONS.has(String(r.message?.stop_reason ?? ""))
    )
      ended = true;
    if (r.type === "system" && r.subtype === "turn_duration") ended = true;
    if (ended && endedAt === undefined) endedAt = i + 1;
  }
  for (let i = Math.min(stopAt, endedAt ?? records.length); i < records.length; i++) {
    const r = records[i]!;
    let t: string | null = null;
    if (r.type === "queue-operation") {
      if ((r as { operation?: string }).operation === "enqueue")
        t = String((r as { content?: unknown }).content ?? "");
    } else t = promptText(r);
    if (t === null || t === "") continue;
    if (r.type === "user" && (r.isMeta === true || r.turnOrigin !== undefined)) continue;
    if (deferred.some((d) => d.prompt !== undefined && d.prompt.trim() === t!.trim())) continue;
    if (
      records.some(
        (x) =>
          x.type === "system" &&
          x.subtype === "scheduled_task_fire" &&
          String(x.prompt ?? "").trim() === t!.trim(),
      )
    )
      continue;
    if (HOST_TRIGGERED.test(t) || deferred.some((d) => d.id && t!.includes(d.id))) continue;
    ownerResumed = true;
    break;
  }
  const groups: Array<{ id: string; texts: string[] }> = [];
  for (const r of turn) {
    if (r.type !== "assistant" || r.isSidechain || r.isApiErrorMessage === true) continue;
    if (isHostWrittenAssistant(r)) continue;
    const id = r.message?.id ?? r.uuid ?? String(groups.length);
    let g = groups.find((x) => x.id === id);
    if (!g) groups.push((g = { id, texts: [] }));
    g.texts.push(...assistantTexts(r));
  }
  const last = [...groups].reverse().find((g) => g.texts.length > 0);
  return {
    seen: true,
    complete: ended || boundary,
    text: mixed ? null : last ? last.texts.join("\n").trim() : null,
    permissionMode: typeof head.permissionMode === "string" ? head.permissionMode : undefined,
    ...(typeof head.permissionMode !== "string" && isPromptRecord(head)
      ? { modeUnread: true }
      : {}),
    mixed,
    ownerInput,
    hostInput,
    acted: turn.some((r) => toolNamesOf(r).length > 0),
    background,
    ownerResumed,
    deferred,
    tools: turn.flatMap(toolNamesOf),
    ...liveFacts(turn),
  };
}
