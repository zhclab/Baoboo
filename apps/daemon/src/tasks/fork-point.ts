// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HostRules } from "../session-bind/host-rules.js";
import type { TranscriptRecord } from "../session-bind/transcript.js";
import { claudeForkCut } from "../session-bind/turns.js";
import { LANE_TABLE, classifyPresence } from "../session-bind/lanes.js";
import type { Presence } from "../session-bind/presence.js";

export type ForkPointTable = Readonly<Record<"claude-code" | "codex", readonly string[]>>;
export const FORK_POINT_MEASURED: ForkPointTable = {
  "claude-code": ["2.1.325", "2.1.330", "2.1.354", "2.1.357", "2.1.358"],
  codex: [],
};
export const CODEX_FORK_POINT_STANDIN: readonly string[] = ["0.167.1"];

export function forkPointMeasured(
  host: string,
  version: string | undefined,
  table: ForkPointTable = FORK_POINT_MEASURED,
): boolean {
  if (host !== "claude-code" && host !== "codex") return false;
  return version !== undefined && table[host].includes(version);
}

export function presenceAllowsFork(host: string, presence: Presence): boolean {
  if (presence.state !== "unknown") return true;
  return host === "codex"
    ? presence.why === "codex_running" || presence.why === "host_app_open"
    : presence.why === "recent_write";
}

export function forkLaneOpen(
  host: string,
  version: string | undefined,
  presence: Presence,
  table: ForkPointTable = FORK_POINT_MEASURED,
): boolean {
  if (!forkPointMeasured(host, version, table)) return false;
  if (!presenceAllowsFork(host, presence)) return false;
  const column = host === "codex" ? "codex_fork_point" : "fork_point";
  return LANE_TABLE[classifyPresence(presence)][column] === "headless";
}

export type ForkPointWhy =
  | "no_finished_turn"
  | "compacting"
  | "unreadable"
  | "format_not_measured";

export interface SourceGuard {
  file: string;
  dev: number;
  ino: number;
  upto: number;
  sha256: string;
}

export type ForkPoint =
  | { kind: "whole"; offset: number; uuid?: string; guard: SourceGuard }
  | { kind: "cut"; offset: number; uuid?: string; guard: SourceGuard }
  | { kind: "none"; why: ForkPointWhy };

export interface SourceSnapshot {
  file: string;
  bytes: Buffer;
  dev: number;
  ino: number;
}

export function readSource(file: string): SourceSnapshot | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return undefined;
    return { file, bytes: fs.readFileSync(fd), dev: st.dev, ino: st.ino };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function completeLines(bytes: Buffer): Array<{ line: Buffer; end: number }> {
  const out: Array<{ line: Buffer; end: number }> = [];
  let start = 0;
  for (;;) {
    const nl = bytes.indexOf(0x0a, start);
    if (nl < 0) return out;
    if (nl > start) out.push({ line: bytes.subarray(start, nl), end: nl + 1 });
    start = nl + 1;
  }
}

function parsed(snap: SourceSnapshot): Array<{ rec: Record<string, unknown>; end: number }> | null {
  const out: Array<{ rec: Record<string, unknown>; end: number }> = [];
  for (const { line, end } of completeLines(snap.bytes)) {
    try {
      const rec = JSON.parse(line.toString("utf8")) as unknown;
      if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
      out.push({ rec: rec as Record<string, unknown>, end });
    } catch {
      return null;
    }
  }
  return out;
}

const guardOf = (snap: SourceSnapshot, upto: number): SourceGuard => ({
  file: snap.file,
  dev: snap.dev,
  ino: snap.ino,
  upto,
  sha256: crypto.createHash("sha256").update(snap.bytes.subarray(0, upto)).digest("hex"),
});

export function guardHolds(g: SourceGuard): boolean {
  const now = readSource(g.file);
  if (!now || now.dev !== g.dev || now.ino !== g.ino || now.bytes.length < g.upto) return false;
  const sha = crypto.createHash("sha256").update(now.bytes.subarray(0, g.upto)).digest("hex");
  return sha === g.sha256;
}

export function claudeForkPoint(snap: SourceSnapshot, rules: HostRules): ForkPoint {
  const lines = parsed(snap);
  if (!lines) return { kind: "none", why: "unreadable" };
  const cut = claudeForkCut(
    lines.map((l) => l.rec as TranscriptRecord),
    rules,
  );
  if (cut.kind === "none") return cut;
  const offset = lines[cut.endIndex]!.end;
  const guard = guardOf(snap, offset);
  return { kind: cut.kind, offset, uuid: cut.uuid, guard };
}

const turnIdOf = (p: Record<string, unknown> | undefined): string | undefined => {
  const id = p?.turn_id ?? (p?.turn_attribution as { turn_id?: unknown } | undefined)?.turn_id;
  return typeof id === "string" && id ? id : undefined;
};

export function codexForkPoint(snap: SourceSnapshot): ForkPoint {
  const lines = parsed(snap);
  if (!lines) return { kind: "none", why: "unreadable" };
  const open = new Set<string>();
  let lastRest = -1;
  let sawTurn = false;
  let itemAfterRest = false;
  lines.forEach(({ rec }, i) => {
    if (rec.type === "response_item") itemAfterRest = true;
    if (rec.type !== "event_msg") return;
    const p = rec.payload as Record<string, unknown> | undefined;
    const id = turnIdOf(p);
    if (!id) return;
    if (p?.type === "task_started") {
      open.add(id);
      sawTurn = true;
    } else if (p?.type === "task_complete" || p?.type === "turn_aborted") {
      open.delete(id);
      if (open.size === 0) {
        lastRest = i;
        itemAfterRest = false;
      }
    }
  });
  if (!sawTurn || lastRest < 0) return { kind: "none", why: "no_finished_turn" };
  const offset = lines[lastRest]!.end;
  const guard = guardOf(snap, offset);
  return open.size === 0 && !itemAfterRest
    ? { kind: "whole", offset, guard }
    : { kind: "cut", offset, guard };
}

export const CODEX_COPY_MARK = "baoboo_fork_copy_of";

export function writeCodexCopy(
  snap: SourceSnapshot,
  offset: number,
  sourceId: string,
  id: string = crypto.randomUUID(),
): string {
  const body = snap.bytes.subarray(0, offset);
  const nl = body.indexOf(0x0a);
  if (nl < 0) throw new Error("the conversation file has no first line");
  const head = JSON.parse(body.subarray(0, nl).toString("utf8")) as {
    type?: string;
    payload?: Record<string, unknown>;
  };
  if (head.type !== "session_meta" || !head.payload) throw new Error("not a conversation file");
  head.payload = { ...head.payload, id, source: "exec", [CODEX_COPY_MARK]: sourceId };
  const stamp =
    /^rollout-(.+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i.exec(
      path.basename(snap.file),
    )?.[1];
  if (!stamp) throw new Error("not a conversation file name");
  const file = path.join(path.dirname(snap.file), `rollout-${stamp}-${id}.jsonl`);
  const fd = fs.openSync(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
    0o600,
  );
  try {
    fs.writeSync(fd, `${JSON.stringify(head)}\n`);
    fs.writeSync(fd, body.subarray(nl + 1));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return id;
}

export function isCodexCopy(file: string, sourceId?: string): boolean {
  const snap = readSource(file);
  if (!snap) return false;
  const nl = snap.bytes.indexOf(0x0a);
  if (nl < 0) return false;
  try {
    const head = JSON.parse(snap.bytes.subarray(0, nl).toString("utf8")) as {
      type?: string;
      payload?: Record<string, unknown>;
    };
    const mark = head.type === "session_meta" ? head.payload?.[CODEX_COPY_MARK] : undefined;
    return typeof mark === "string" && (sourceId === undefined || mark === sourceId);
  } catch {
    return false;
  }
}

export const codexCopyLedger = (agentDir: string): string =>
  path.join(agentDir, "codex-copies.json");

function readLedger(file: string): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return Array.isArray(j) ? j.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function writeLedger(file: string, ids: string[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify([...new Set(ids)].sort())}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function recordCodexCopy(file: string, id: string): void {
  writeLedger(file, [...readLedger(file), id]);
}
export function forgetCodexCopy(file: string, id: string): void {
  writeLedger(
    file,
    readLedger(file).filter((x) => x !== id),
  );
}

export function sweepCodexCopies(o: {
  ledgerFile: string;
  keep: (id: string) => boolean;
  purge: (id: string) => boolean;
}): { removed: string[]; kept: string[] } {
  const removed: string[] = [];
  const kept: string[] = [];
  for (const id of readLedger(o.ledgerFile)) {
    if (o.keep(id)) {
      kept.push(id);
      continue;
    }
    let gone: boolean;
    try {
      gone = o.purge(id);
    } catch {
      gone = false;
    }
    if (gone) {
      removed.push(id);
      forgetCodexCopy(o.ledgerFile, id);
    } else kept.push(id);
  }
  return { removed, kept };
}
