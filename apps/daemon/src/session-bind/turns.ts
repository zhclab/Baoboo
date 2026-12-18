// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { classifyHostFailure } from "../status/host-failure.js";
import {
  nextPlanSignals,
  planLimitReport,
  planResetOf,
  type PlanSignals,
} from "../status/markers.js";
import { assistantTexts, isHostWrittenAssistant, type TranscriptRecord } from "./transcript.js";
import {
  TRANSCRIPT_KINDS_OBSERVED,
  transcriptKind,
  transcriptNonConformance,
} from "./conformance.js";
import { versionVerdict, type HostRules, type KindRole } from "./host-rules.js";
import { status, type MaStatus, type Presence } from "./presence.js";

function blocks(content: unknown): Array<Record<string, unknown>> {
  return Array.isArray(content)
    ? content.filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    : [];
}

const isTurnDuration = (r: TranscriptRecord): boolean =>
  r.type === "system" && r.subtype === "turn_duration";
const isCostState = (r: TranscriptRecord): boolean => r.type === "cost-state";
const ANSWER_ENDS: ReadonlySet<string> = new Set(["end_turn", "stop_sequence"]);

export { TRAILING_RECORD_TYPES } from "./conformance.js";
import { TRAILING_RECORD_TYPES } from "./conformance.js";
export const TRAILING_ATTACHMENT_TYPES: ReadonlySet<string> = new Set([
  "prompt_snapshot",
  "total_tokens_reminder",
  "max_turns_reached",
]);

let forgotten: ReadonlySet<string> = new Set();
export function forgetRecordedKinds(kinds: Iterable<string>): void {
  forgotten = new Set(kinds);
}
export const forgottenKinds = (): ReadonlySet<string> => forgotten;

export const kindOnRecord = (kind: string): boolean =>
  TRANSCRIPT_KINDS_OBSERVED.has(kind) && !forgotten.has(kind);

const CHAIN_FIELDS = ["uuid", "parentUuid", "message"] as const;
export const onChain = (r: Record<string, unknown>): boolean => CHAIN_FIELDS.some((f) => f in r);

function fileVersion(records: readonly TranscriptRecord[]): string | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const v = records[i]!.version;
    if (typeof v === "string") return v;
  }
  return undefined;
}

export function addedRole(
  r: TranscriptRecord,
  rules: HostRules | undefined,
  version: string | undefined,
): KindRole | undefined {
  if (!rules?.kinds) return undefined;
  const v = typeof r.version === "string" ? r.version : version;
  if (typeof v !== "string" || versionVerdict(rules, "transcript", v) !== "listed")
    return undefined;
  const kind = transcriptKind(r as Record<string, unknown>);
  if (kindOnRecord(kind)) return undefined;
  const role = rules.kinds[v]?.find((k) => k.name === kind)?.role;
  if (role === "trailing" && onChain(r as Record<string, unknown>)) return undefined;
  return role;
}

function isTrailing(r: TranscriptRecord, rules?: HostRules, version?: string): boolean {
  if (typeof r.type === "string" && TRAILING_RECORD_TYPES.has(r.type) && !forgotten.has(r.type))
    return true;
  if (addedRole(r, rules, version) === "trailing") return true;
  if (r.type === "system" && r.subtype === "informational") return true;
  const a = r.type === "attachment" ? (r.attachment as { type?: unknown } | undefined) : undefined;
  return typeof a?.type === "string" && TRAILING_ATTACHMENT_TYPES.has(a.type);
}

function isUserInput(r: TranscriptRecord): boolean {
  if (r.type !== "user" || r.isSidechain === true) return false;
  const c = r.message?.content;
  if (typeof c === "string") return true;
  const bs = blocks(c);
  return bs.length === 0 || !bs.every((b) => b.type === "tool_result");
}

type Attachment = {
  type?: unknown;
  prompt?: unknown;
  origin?: { kind?: unknown; verifiedPeerPid?: unknown };
};
function attachmentOf(r: TranscriptRecord): Attachment | undefined {
  return r.type === "attachment" && r.isSidechain !== true
    ? (r.attachment as Attachment | undefined)
    : undefined;
}
const isQueuedCommand = (r: TranscriptRecord): boolean =>
  attachmentOf(r)?.type === "queued_command";
const isInput = (r: TranscriptRecord): boolean => isUserInput(r) || isQueuedCommand(r);
const isHeadlessInput = (r: TranscriptRecord): boolean =>
  r.type === "user" && r.entrypoint === "sdk-cli";

export const PEER_HEADER = "Another Claude session sent a message:\n";
const TOKEN_CHAR = /[A-Za-z0-9_-]/;

export function startsWithMarker(body: string, marker: string): boolean {
  if (!marker.trim()) return false;
  for (const lead of [marker, `[baoboo ${marker}]`]) {
    if (!body.startsWith(lead)) continue;
    const next = body.charAt(lead.length);
    if (/\s$/.test(lead) || lead.endsWith("]") || next === "" || !TOKEN_CHAR.test(next))
      return true;
  }
  return false;
}

export type AcceptOpts =
  | { lane: "live"; writerPid: number; rules: HostRules }
  | { lane: "headless"; sessionId: string; rules: HostRules };

function peerPidOk(origin: { verifiedPeerPid?: unknown } | undefined, o: AcceptOpts): boolean {
  return o.lane === "live" && origin?.verifiedPeerPid === o.writerPid;
}

export function acceptanceIn(
  r: TranscriptRecord,
  marker: string,
  o: AcceptOpts,
): "user_record" | "queued_command" | "headless_prompt" | null {
  if (r.isSidechain === true) return null;
  if (r.type === "user") {
    const c = r.message?.content;
    if (typeof c !== "string") return null;
    const origin = r.origin as { kind?: unknown; verifiedPeerPid?: unknown } | null | undefined;
    if (
      r.isMeta === true &&
      origin?.kind === "peer" &&
      c.startsWith(PEER_HEADER) &&
      peerPidOk(origin, o) &&
      startsWithMarker(c.slice(PEER_HEADER.length), marker)
    )
      return "user_record";
    if (
      o.lane === "headless" &&
      r.sessionId === o.sessionId &&
      r.entrypoint === "sdk-cli" &&
      r.promptSource === "sdk" &&
      (origin === undefined || origin === null) &&
      startsWithMarker(c, marker)
    )
      return "headless_prompt";
    return null;
  }
  const a = attachmentOf(r);
  if (
    a?.type === "queued_command" &&
    a.origin?.kind === "peer" &&
    typeof a.prompt === "string" &&
    peerPidOk(a.origin, o) &&
    startsWithMarker(a.prompt, marker)
  )
    return "queued_command";
  return null;
}

export interface MarkerHit {
  index: number;
  via: "user_record" | "queued_command" | "headless_prompt";
}

export interface TurnInfo {
  start: number;
  end: number;
  turnEnded: boolean;
  headless: boolean;
  inputsInTurn: number;
  openTasks: string[];
  apiError?: {
    code?: string;
    status?: number;
    text?: string;
    apiError?: string;
    resetsAt?: number;
  };
  formatMeasured: boolean;
  interrupted: boolean;
}

export function formatCheck(
  records: TranscriptRecord[],
  rules: HostRules,
): { formatMeasured: boolean } {
  return { formatMeasured: turnFormatHold(records, rules) === null };
}
const versionsMeasured = (records: TranscriptRecord[], rules: HostRules): boolean =>
  formatCheck(records, rules).formatMeasured;

function turnChain(records: TranscriptRecord[], endIdx: number): number[] | undefined {
  const out: number[] = [];
  let idx = endIdx;
  for (let steps = 0; steps < 100_000; steps++) {
    const p: unknown = records[idx]!.parentUuid;
    if (p === null || p === undefined) return out;
    if (typeof p !== "string") return undefined;
    let k = idx - 1;
    while (k >= 0 && records[k]!.uuid !== p) k--;
    if (k < 0) return undefined;
    if (isTurnDuration(records[k]!)) return out;
    out.push(k);
    idx = k;
  }
  return undefined;
}

export const BATCH_WINDOW_MS = 1000;
const tsOf = (r: TranscriptRecord): number =>
  typeof r.timestamp === "string" ? Date.parse(r.timestamp) : Number.NaN;

function endsOwnTurn(records: TranscriptRecord[], index: number, endIdx: number): boolean {
  for (let i = index + 1; i < endIdx; i++) if (isCostState(records[i]!)) return false;
  const chain = turnChain(records, endIdx);
  if (!chain || !chain.includes(index)) return false;
  const ours = records[index]!;
  const inputs = chain.filter((k) => k !== index && isInput(records[k]!)).sort((a, b) => a - b);
  if (isQueuedCommand(ours)) return inputs.every((k) => k < index || isQueuedCommand(records[k]!));
  const oursOrigin = ours.origin as { kind?: unknown } | null | undefined;
  if (oursOrigin?.kind !== "peer" && !isHeadlessInput(ours)) return true;
  const batch = new Set([index, ...inputs]);
  const t = tsOf(ours);
  for (const k of inputs) {
    const r = records[k]!;
    if (isQueuedCommand(r)) continue;
    const origin = r.origin as { kind?: unknown } | null | undefined;
    if (!isUserInput(r) || r.isMeta !== true || origin?.kind !== "peer") return false;
    const dt = Math.abs(tsOf(r) - t);
    if (!(dt <= BATCH_WINDOW_MS)) return false;
    const [lo, hi] = k < index ? [k, index] : [index, k];
    for (let m = lo + 1; m < hi; m++)
      if (!batch.has(m) && records[m]!.type !== "queue-operation") return false;
  }
  return true;
}

export function turnAt(records: TranscriptRecord[], index: number, rules: HostRules): TurnInfo {
  const headless = isHeadlessInput(records[index]!);
  let start = 0;
  for (let i = index - 1; i >= 0; i--) {
    const r = records[i]!;
    if (isTurnDuration(r) || (headless && isCostState(r))) {
      start = i + 1;
      break;
    }
  }
  let end = records.length;
  let turnEnded = false;
  let interrupted = false;
  for (let i = index + 1; i < records.length; i++) {
    const r = records[i]!;
    if (!headless && isTurnDuration(r)) {
      end = i + 1;
      turnEnded = endsOwnTurn(records, index, i);
      interrupted = !turnEnded;
      break;
    }
    if (!headless && isCostState(r)) interrupted = true;
    if (headless && isCostState(r)) {
      end = i + 1;
      turnEnded = answerEnded(records.slice(index, i));
      interrupted = !turnEnded;
      break;
    }
  }
  if (interrupted) turnEnded = false;
  let inputs = 0;
  let apiError: TurnInfo["apiError"];
  for (let i = start; i < end; i++) {
    const r = records[i]!;
    if (isInput(r)) inputs++;
    if (
      r.type === "assistant" &&
      r.isSidechain !== true &&
      r.isApiErrorMessage !== true &&
      !isHostWrittenAssistant(r)
    )
      apiError = undefined;
    if (r.type === "assistant" && r.isSidechain !== true && r.isApiErrorMessage === true) {
      const text = assistantTexts(r).join(" ").slice(0, 400);
      const resetsAt = planResetOf(r as unknown as Record<string, unknown>);
      apiError = {
        ...(typeof r.error === "string" ? { code: r.error } : {}),
        ...(typeof r.apiErrorStatus === "number" ? { status: r.apiErrorStatus } : {}),
        ...(text ? { text } : {}),
        ...(typeof r.apiError === "string" ? { apiError: r.apiError } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      };
    }
  }
  const fmt = formatCheck(records.slice(start), rules);
  return {
    start,
    end,
    turnEnded,
    headless,
    inputsInTurn: inputs,
    openTasks: openBackgroundTasks(records.slice(start)),
    ...(apiError ? { apiError } : {}),
    formatMeasured: fmt.formatMeasured,
    interrupted,
  };
}

function answerEnded(run: TranscriptRecord[]): boolean {
  for (let i = run.length - 1; i >= 0; i--) {
    const r = run[i]!;
    if (r.type === "user" && !isUserInput(r)) return false;
    if (r.type === "assistant" && r.isSidechain !== true)
      return ANSWER_ENDS.has(String(r.message?.stop_reason ?? ""));
  }
  return false;
}

export interface TurnScan extends Omit<TurnInfo, "start" | "end"> {
  marker: string;
  expect: AcceptOpts;
  acceptedWrittenAt?: number;
  accepted: MarkerHit | null;
  hits: MarkerHit[];
  enqueued: boolean;
  heldPreview: boolean;
  releasedAfterHold: boolean;
}

const HELD_PREVIEW = /^Held peer message\b[\s\S]*?preview: «([\s\S]*)»/;
const RELEASED = /^Released \d+ held cross-session message/;

export function scanTurn(records: TranscriptRecord[], marker: string, o: AcceptOpts): TurnScan {
  const rules = o.rules;
  const hits: MarkerHit[] = [];
  let enqueued = false;
  let heldAt = -1;
  let released = false;
  if (marker.trim()) {
    records.forEach((r, i) => {
      const via = acceptanceIn(r, marker, o);
      if (via) hits.push({ index: i, via });
      if (
        r.type === "queue-operation" &&
        (r as { operation?: unknown }).operation === "enqueue" &&
        typeof (r as { content?: unknown }).content === "string" &&
        startsWithMarker((r as { content: string }).content, marker)
      )
        enqueued = true;
      if (r.type === "system" && r.subtype === "informational" && typeof r.content === "string") {
        const m = HELD_PREVIEW.exec(r.content);
        if (m && startsWithMarker(m[1]!, marker)) heldAt = i;
        else if (heldAt >= 0 && RELEASED.test(r.content)) released = true;
      }
    });
  }
  const accepted = hits[0] ?? null;
  const base: TurnScan = {
    marker,
    expect: o,
    accepted,
    hits,
    enqueued,
    heldPreview: heldAt >= 0,
    releasedAfterHold: released,
    turnEnded: false,
    headless: false,
    inputsInTurn: 0,
    openTasks: [],
    formatMeasured: false,
    interrupted: false,
  };
  if (!accepted) return { ...base, formatMeasured: versionsMeasured(records, rules) };
  const t = turnAt(records, accepted.index, rules);
  const written = tsOf(records[accepted.index]!);
  return {
    ...base,
    ...(Number.isFinite(written) ? { acceptedWrittenAt: written } : {}),
    turnEnded: t.turnEnded,
    headless: t.headless,
    inputsInTurn: t.inputsInTurn,
    openTasks: t.openTasks,
    formatMeasured: t.formatMeasured,
    interrupted: t.interrupted,
    ...(t.apiError ? { apiError: t.apiError } : {}),
  };
}

const FINAL_TASK_STATUS = new Set(["completed", "failed", "killed"]);
const NOTIFICATION = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const tag = (body: string, name: string): string | undefined =>
  new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`).exec(body)?.[1];
const element = (body: string, name: string): string | undefined =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body)?.[1];
const HAND_BACK = /<agent-message from="([^"]+)">\s*\[Subagent hand-back\]/g;
const isBackgroundFlag = (v: unknown): boolean => v === true || v === "true";

const AGENT_SUMMARY_TERMINAL = /\bfinished\s*$/;
const AGENT_NOTE_TERMINAL = /no live background children of its own/;

function endsTask(kind: "shell" | "agent", body: string): boolean {
  const st = tag(body, "status");
  if (!st || !FINAL_TASK_STATUS.has(st)) return false;
  if (kind === "shell" || st !== "completed") return true;
  const summary = element(body, "summary");
  const note = element(body, "note");
  return (
    summary !== undefined &&
    note !== undefined &&
    AGENT_SUMMARY_TERMINAL.test(summary) &&
    AGENT_NOTE_TERMINAL.test(note)
  );
}

function inputTexts(r: TranscriptRecord): string[] {
  if (isUserInput(r)) {
    const c = r.message?.content;
    if (typeof c === "string") return [c];
    return blocks(c)
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string);
  }
  const a = attachmentOf(r);
  if (a?.type === "queued_command") return [typeof a.prompt === "string" ? a.prompt : ""];
  if (r.type === "queue-operation") {
    const c = (r as { content?: unknown }).content;
    return typeof c === "string" ? [c] : [];
  }
  return [];
}

export function openBackgroundTasks(records: TranscriptRecord[]): string[] {
  const alias = new Map<string, string>();
  const kind = new Map<string, "shell" | "agent">();
  const open = new Set<string>();
  const openTask = (id: string, k: "shell" | "agent"): void => {
    alias.set(id, id);
    kind.set(id, k);
    open.add(id);
  };
  for (const r of records) {
    if (r.type === "assistant" && r.isSidechain !== true) {
      for (const b of blocks(r.message?.content)) {
        if (b.type !== "tool_use" || typeof b.id !== "string") continue;
        const input = (b.input ?? {}) as Record<string, unknown>;
        if (isBackgroundFlag(input.run_in_background))
          openTask(b.id, b.name === "Bash" ? "shell" : "agent");
      }
      continue;
    }
    if (r.type === "user" && r.isSidechain !== true) {
      const tur = r.toolUseResult as Record<string, unknown> | undefined;
      for (const b of blocks(r.message?.content)) {
        if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const id = b.tool_use_id;
        if (!alias.has(id) && tur && typeof tur.backgroundTaskId === "string")
          openTask(id, "shell");
        if (!alias.has(id) && tur && tur.isAsync === true) openTask(id, "agent");
        const canon = alias.get(id);
        if (!canon) continue;
        if (tur && tur.isAsync === true) kind.set(canon, "agent");
        if (tur && typeof tur.backgroundTaskId === "string") alias.set(tur.backgroundTaskId, canon);
        if (tur && typeof tur.agentId === "string") alias.set(tur.agentId, canon);
      }
    }
    for (const text of inputTexts(r)) {
      for (const m of text.matchAll(NOTIFICATION)) {
        const body = m[1] ?? "";
        const taskId = tag(body, "task-id");
        const toolUseId = tag(body, "tool-use-id");
        const canon = (toolUseId && alias.get(toolUseId)) || (taskId && alias.get(taskId));
        if (!canon) continue;
        if (taskId) alias.set(taskId, canon);
        if (endsTask(kind.get(canon) ?? "agent", body)) open.delete(canon);
      }
      for (const m of text.matchAll(HAND_BACK)) {
        const c = m[1] ? alias.get(m[1]) : undefined;
        if (c) open.delete(c);
      }
    }
  }
  return [...open];
}

export function turnDone(scan: TurnScan, presence: Presence): boolean {
  return (
    scan.accepted !== null &&
    scan.formatMeasured &&
    scan.turnEnded &&
    scan.openTasks.length === 0 &&
    presence.state === "open" &&
    presence.activity === "idle"
  );
}

export function turnFormatProblem(records: TranscriptRecord[], rules: HostRules): string | null {
  return turnFormatHold(records, rules)?.detail ?? null;
}

export function turnFormatHold(
  records: readonly TranscriptRecord[],
  rules: HostRules,
): { why: "unchecked_version" | "nonconforming"; version?: string; detail: string } | null {
  let versioned = false;
  for (const r of records) {
    if (r.version !== undefined) {
      if (versionVerdict(rules, "transcript", r.version) === "unchecked") {
        const v = typeof r.version === "string" ? r.version.slice(0, 20) : undefined;
        return {
          why: "unchecked_version",
          ...(v ? { version: v } : {}),
          detail: `Claude Code ${v ?? "of an unknown version"} hasn't been checked by Baoboo yet`,
        };
      }
      versioned = true;
    }
  }
  if (!versioned)
    return { why: "nonconforming", detail: "no record names its Claude Code version" };
  const bad = nonConformance(records as TranscriptRecord[], rules);
  return bad === null
    ? null
    : { why: "nonconforming", detail: `an unfamiliar record (${bad.slice(0, 80)})` };
}

function nonConformance(records: TranscriptRecord[], rules: HostRules): string | null {
  const v = fileVersion(records);
  const kept: TranscriptRecord[] = [];
  for (const r of records) {
    const kind = transcriptKind(r as Record<string, unknown>);
    if (addedRole(r, rules, v)) continue;
    if (forgotten.has(kind)) return `record kind ${kind} never recorded`;
    kept.push(r);
  }
  return transcriptNonConformance(kept as ReadonlyArray<Record<string, unknown>>);
}

function unrecordedKind(
  records: TranscriptRecord[],
  rules: HostRules,
  version: string | undefined,
): string | undefined {
  for (const r of records) {
    const kind = transcriptKind(r as Record<string, unknown>);
    if (!kindOnRecord(kind) && !addedRole(r, rules, version)) return kind;
  }
  return undefined;
}

export function lastTurnRecords(records: readonly TranscriptRecord[]): TranscriptRecord[] {
  for (let i = records.length - 1; i >= 0; i--)
    if (isInput(records[i]!)) return records.slice(i) as TranscriptRecord[];
  return [];
}

export type TurnReading =
  { kind: "ended" } | { kind: "not_ended" } | { kind: "cannot_tell"; why: string };

const EXIT_CAVEAT = /^<local-command-caveat>[^<]*<\/local-command-caveat>$/;
const EXIT_COMMAND =
  /^<command-name>\/exit<\/command-name>\s*<command-message>exit<\/command-message>\s*<command-args><\/command-args>$/;
const EXIT_STDOUT = /^<local-command-stdout>[^<]*<\/local-command-stdout>$/;
const userText = (r: TranscriptRecord | undefined): string | undefined =>
  r?.type === "user" && r.isSidechain !== true && typeof r.message?.content === "string"
    ? r.message.content
    : undefined;
function beforeExitGroup(records: TranscriptRecord[], last: number): number {
  const c = records[last - 2];
  if (
    c?.isMeta === true &&
    EXIT_CAVEAT.test(userText(c) ?? "") &&
    EXIT_COMMAND.test(userText(records[last - 1]) ?? "") &&
    EXIT_STDOUT.test(userText(records[last]) ?? "")
  )
    return last - 3;
  return last;
}

export function lastTurnReading(records: TranscriptRecord[], rules: HostRules): TurnReading {
  const fv = fileVersion(records);
  let last = records.length - 1;
  while (last >= 0 && isTrailing(records[last]!, rules, fv)) last--;
  const beforeExit = beforeExitGroup(records, last);
  if (beforeExit !== last) {
    last = beforeExit;
    while (last >= 0 && isTrailing(records[last]!, rules, fv)) last--;
  }
  const tailFrom = (() => {
    for (let i = last; i >= 0; i--) if (isInput(records[i]!)) return i;
    return Math.max(0, last);
  })();
  const odd = unrecordedKind(records.slice(tailFrom), rules, fv);
  if (odd) return { kind: "cannot_tell", why: `an unfamiliar record (${odd.slice(0, 60)})` };
  if (last < 0) return { kind: "not_ended" };
  let lastInput = -1;
  for (let i = last; i >= 0; i--)
    if (isInput(records[i]!)) {
      lastInput = i;
      break;
    }
  if (lastInput < 0) return { kind: "not_ended" };
  const problem = turnFormatProblem(records.slice(lastInput), rules);
  if (problem) return { kind: "cannot_tell", why: problem };
  const yes = (b: boolean): TurnReading => (b ? { kind: "ended" } : { kind: "not_ended" });
  if (isTurnDuration(records[last]!)) {
    if (isHeadlessInput(records[lastInput]!)) return { kind: "not_ended" };
    for (let i = lastInput + 1; i < last; i++)
      if (isCostState(records[i]!)) return { kind: "not_ended" };
    return yes(turnChain(records, last)?.includes(lastInput) === true);
  }
  if (!isHeadlessInput(records[lastInput]!)) return { kind: "not_ended" };
  for (let i = last + 1; i < records.length; i++)
    if (isCostState(records[i]!)) return yes(answerEnded(records.slice(lastInput, i)));
  return { kind: "not_ended" };
}

export function lastTurnEnded(records: TranscriptRecord[], rules: HostRules): boolean {
  return lastTurnReading(records, rules).kind === "ended";
}

export type CheckpointReading =
  | { kind: "ready" }
  | { kind: "wait"; why: "busy" | "growing" | "turn_open" }
  | { kind: "cannot_tell"; why: string };

export function checkpointReading(
  records: TranscriptRecord[],
  presence: Presence,
  msSinceGrowth: number,
  rules: HostRules,
): CheckpointReading {
  const idleOrClosed =
    presence.state === "closed" || (presence.state === "open" && presence.activity === "idle");
  if (!idleOrClosed) return { kind: "wait", why: "busy" };
  if (msSinceGrowth < 5_000) return { kind: "wait", why: "growing" };
  const t = lastTurnReading(records, rules);
  if (t.kind === "cannot_tell") return t;
  return t.kind === "ended" ? { kind: "ready" } : { kind: "wait", why: "turn_open" };
}

export function atCheckpoint(
  records: TranscriptRecord[],
  presence: Presence,
  msSinceGrowth: number,
  rules: HostRules,
): boolean {
  return checkpointReading(records, presence, msSinceGrowth, rules).kind === "ready";
}

const UUID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isCompactBoundary = (r: TranscriptRecord): boolean =>
  r.type === "system" && r.subtype === "compact_boundary" && r.isSidechain !== true;
const COMPACT_COMMAND =
  /^<command-name>\/compact<\/command-name>\s*<command-message>compact<\/command-message>\s*<command-args>[^<]*<\/command-args>$/;

function compactAtRest(
  records: TranscriptRecord[],
  boundary: number,
  rules?: HostRules,
  fv?: string,
): boolean {
  const said: TranscriptRecord[] = [];
  for (let i = boundary + 1; i < records.length; i++) {
    const r = records[i]!;
    if (isTrailing(r, rules, fv) || r.type === "attachment") continue;
    if (r.type === "user" && r.isCompactSummary === true && said.length === 0) continue;
    if (r.type !== "user" || r.isSidechain === true) return false;
    said.push(r);
  }
  if (said.length === 0) return true;
  return (
    said.length === 3 &&
    said[0]!.isMeta === true &&
    EXIT_CAVEAT.test(userText(said[0]) ?? "") &&
    COMPACT_COMMAND.test((userText(said[1]) ?? "").trim()) &&
    EXIT_STDOUT.test((userText(said[2]) ?? "").trim())
  );
}

function compactSummaryAfter(
  records: TranscriptRecord[],
  boundary: number,
  rules?: HostRules,
  fv?: string,
): { index: number; uuid: string } | undefined {
  for (let i = boundary + 1; i < records.length; i++) {
    const r = records[i]!;
    if (r.type === "attachment" || isTrailing(r, rules, fv)) continue;
    if (r.type === "user" && r.isCompactSummary === true && r.isSidechain !== true)
      return typeof r.uuid === "string" && UUID_FORM.test(r.uuid)
        ? { index: i, uuid: r.uuid }
        : undefined;
    return undefined;
  }
  return undefined;
}

function compactCommandEnd(
  records: TranscriptRecord[],
  boundary: number,
  rules?: HostRules,
  fv?: string,
): { index: number; uuid: string } | undefined {
  const said: number[] = [];
  for (let i = boundary + 1; i < records.length && said.length < 3; i++) {
    const r = records[i]!;
    if (isTrailing(r, rules, fv) || r.type === "attachment") continue;
    if (r.type === "user" && r.isCompactSummary === true && said.length === 0) continue;
    if (r.type !== "user" || r.isSidechain === true) return undefined;
    said.push(i);
  }
  if (said.length !== 3) return undefined;
  const [caveat, command, stdout] = said.map((i) => records[i]!);
  const uuid = stdout!.uuid;
  return caveat!.isMeta === true &&
    EXIT_CAVEAT.test(userText(caveat) ?? "") &&
    COMPACT_COMMAND.test((userText(command) ?? "").trim()) &&
    EXIT_STDOUT.test((userText(stdout) ?? "").trim()) &&
    typeof uuid === "string" &&
    UUID_FORM.test(uuid)
    ? { index: said[2]!, uuid }
    : undefined;
}

const HOST_INTERRUPT_NOTES: ReadonlySet<string> = new Set([
  "[Request interrupted by user for tool use]",
  "[Request interrupted by user]",
]);
function isHostInterruptNote(r: TranscriptRecord): boolean {
  if (r.type !== "user" || r.isSidechain === true) return false;
  const bs = blocks(r.message?.content);
  return (
    bs.length === 1 &&
    bs[0]!.type === "text" &&
    typeof bs[0]!.text === "string" &&
    HOST_INTERRUPT_NOTES.has(bs[0]!.text)
  );
}

function lastFinishedTurn(
  records: TranscriptRecord[],
  rules: HostRules,
): { endIndex: number; uuid: string } | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const end = records[i]!;
    if (!isTurnDuration(end) || end.isSidechain === true) continue;
    let parent: unknown = end.parentUuid;
    let k = i;
    for (;;) {
      if (typeof parent !== "string" || !UUID_FORM.test(parent)) return undefined;
      k--;
      while (k >= 0 && records[k]!.uuid !== parent) k--;
      if (k < 0 || records[k]!.isSidechain === true) return undefined;
      const r = records[k]!;
      const between =
        r.type === "attachment" || (r.type === "system" && r.subtype === "stop_hook_summary");
      if (!between) break;
      parent = r.parentUuid;
    }
    if (records[k]!.type !== "assistant" && !isHostInterruptNote(records[k]!)) return undefined;
    const chain = turnChain(records, i);
    const input = chain?.find((c) => isInput(records[c]!));
    if (input === undefined) return undefined;
    return versionsMeasured(records.slice(input), rules)
      ? { endIndex: i, uuid: parent as string }
      : undefined;
  }
  return undefined;
}

export type ClaudeForkCut =
  | { kind: "whole"; endIndex: number; uuid: string }
  | { kind: "cut"; endIndex: number; uuid: string }
  | { kind: "none"; why: "no_finished_turn" | "compacting" | "format_not_measured" };

function finishedButUnmeasured(records: TranscriptRecord[], rules: HostRules): boolean {
  return (
    records.some((r) => isTurnDuration(r) && r.isSidechain !== true) &&
    !versionsMeasured(records, rules)
  );
}
const noPoint = (records: TranscriptRecord[], rules: HostRules): ClaudeForkCut =>
  finishedButUnmeasured(records, rules)
    ? { kind: "none", why: "format_not_measured" }
    : { kind: "none", why: "no_finished_turn" };

export function claudeForkCut(records: TranscriptRecord[], rules: HostRules): ClaudeForkCut {
  const fv = fileVersion(records);
  let last = records.length - 1;
  while (last >= 0 && isTrailing(records[last]!, rules, fv)) last--;
  const finished = lastFinishedTurn(records, rules);
  if (last >= 0 && lastTurnEnded(records, rules)) {
    const r = records[last]!;
    const uuid =
      finished?.uuid ??
      (r.type === "assistant" && typeof r.uuid === "string" && UUID_FORM.test(r.uuid)
        ? r.uuid
        : undefined);
    return uuid ? { kind: "whole", endIndex: last, uuid } : noPoint(records, rules);
  }
  let boundary = -1;
  for (let i = records.length - 1; i >= 0 && boundary < 0; i--)
    if (isCompactBoundary(records[i]!)) boundary = i;
  if (boundary >= 0 && (!finished || boundary > finished.endIndex)) {
    for (let i = (finished?.endIndex ?? -1) + 1; i < boundary; i++)
      if (isInput(records[i]!)) return { kind: "none", why: "compacting" };
    const end = compactCommandEnd(records, boundary, rules, fv);
    if (compactAtRest(records, boundary, rules, fv)) {
      const uuid = end?.uuid ?? compactSummaryAfter(records, boundary, rules, fv)?.uuid;
      return uuid ? { kind: "whole", endIndex: last, uuid } : { kind: "none", why: "compacting" };
    }
    return end
      ? { kind: "cut", endIndex: end.index, uuid: end.uuid }
      : { kind: "none", why: "compacting" };
  }
  return finished
    ? { kind: "cut", endIndex: finished.endIndex, uuid: finished.uuid }
    : noPoint(records, rules);
}

export interface StreamEvent {
  type?: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  terminal_reason?: string;
  api_error_status?: number | null;
  claude_code_version?: string;
  [k: string]: unknown;
}

export function streamEventStatus(
  ev: StreamEvent,
  expectedSessionId: string,
  rules: HostRules,
): MaStatus {
  if (ev.type === "system" && ev.subtype === "init") {
    if (versionVerdict(rules, "stream", ev.claude_code_version) === "unchecked")
      return status("failed", "host_unchecked");
    return ev.session_id === expectedSessionId
      ? status("working", "accepted")
      : status("failed", "host_did_not_start");
  }
  if (ev.type === "result") return resultStatus(ev);
  return status("working");
}

export function resultStatus(
  ev: StreamEvent,
  d1: { apiError?: string | undefined; resetsAt?: unknown } = {},
): MaStatus {
  if (
    ev.is_error === false &&
    ev.num_turns === 0 &&
    typeof ev.result === "string" &&
    classifyHostFailure({ host: "claude-code", text: ev.result }) === "hook_blocked"
  )
    return status("failed", "hook_blocked");
  if (ev.is_error === false)
    return ev.terminal_reason === "completed"
      ? status("done")
      : status("failed", "format_not_measured");
  if (ev.is_error !== true) return status("failed", "format_not_measured");
  const r = classifyHostFailure({
    host: "claude-code",
    status: typeof ev.api_error_status === "number" ? ev.api_error_status : undefined,
    text: typeof ev.result === "string" ? ev.result : undefined,
    apiError: d1.apiError,
  });
  if (r === "usage_exhausted") {
    const at = planLimitReport(
      typeof ev.result === "string" ? ev.result : "",
      d1.resetsAt,
    ).resets_at;
    return { ...status("failed", r), ...(at ? { resetsAt: at } : {}) };
  }
  if (r !== "host_error") return status("failed", r);
  if (ev.terminal_reason === "max_turns") return status("failed", "timeout");
  if (ev.terminal_reason === "api_error" && ev.api_error_status === 404)
    return status("failed", "host_config");
  return status("failed", "host_error");
}

export function streamOutcome(
  events: StreamEvent[],
  expectedSessionId: string,
  rules: HostRules,
): MaStatus {
  let last: MaStatus = status("failed", "host_did_not_start");
  let sawInit = false;
  let d1: PlanSignals = {};
  for (const ev of events) {
    if (ev.type !== "result") d1 = nextPlanSignals(d1, ev as Record<string, unknown>);
    const s =
      ev.type === "result" ? resultStatus(ev, d1) : streamEventStatus(ev, expectedSessionId, rules);
    if (ev.type === "system" && ev.subtype === "init") {
      sawInit = true;
      if (s.kind === "failed") return s;
    }
    last = s;
  }
  if (!sawInit) return status("failed", "host_did_not_start");
  if (!events.some((e) => e.type === "result")) return status("failed", "host_error");
  return last;
}
