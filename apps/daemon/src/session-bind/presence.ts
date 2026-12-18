// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { dirNow, type DirSource } from "../core/host-config.js";
import fs from "node:fs";
import path from "node:path";
import { IDENTITY_TOLERANCE_MS, processIdentity, type ProcInfo } from "../core/proc.js";
import { registryNonConformance } from "./conformance.js";
import {
  BUILTIN_HOST_RULES,
  versionVerdict,
  type FormatRule,
  type HostRules,
} from "./host-rules.js";

export const MEASURED_FORMATS: Readonly<Record<FormatRule, readonly string[]>> =
  BUILTIN_HOST_RULES.hosts["claude-code"];
export type { FormatRule };
export const MEASURED_CLAUDE_VERSIONS: readonly string[] = [
  ...new Set(Object.values(MEASURED_FORMATS).flat()),
];
export const formatMeasured = (rule: FormatRule, version: unknown, rules: HostRules): boolean =>
  versionVerdict(rules, rule, version) !== "unchecked";

export type MaStatusKind =
  | "working"
  | "waiting_for_owner"
  | "done"
  | "failed"
  | "held"
  | "temporarily_unavailable"
  | "started"
  | "unknown";

export type MaStatusReason =
  | "accepted"
  | "background"
  | "from_last_finished_turn"
  | "read_only_copy"
  | "busy"
  | "earlier_message"
  | "starting"
  | "dialog"
  | "session_waiting"
  | "headless_run"
  | "held_by_host"
  | "session_permission"
  | "reply_review"
  | "source_switched"
  | "held_expired"
  | "held_declined"
  | "session_closed"
  | "open_twice"
  | "session_state_unknown"
  | "cannot_resume"
  | "host_did_not_start"
  | "timeout"
  | "host_config"
  | "crashed"
  | "format_not_measured"
  | "host_unchecked"
  | "turn_interrupted"
  | "no_checkpoint"
  | "closed_no_finished_turn"
  | "registry_unavailable"
  | "replying"
  | "retrying"
  | "no_progress_events"
  | "replied_finishing"
  | "replied"
  | "no_reply"
  | "empty_result"
  | "signed_out"
  | "usage_exhausted"
  | "rate_limited"
  | "sandbox_denied"
  | "needs_owner_permission"
  | "cancelled"
  | "shutting_down"
  | "still_running"
  | "not_started"
  | "not_stopped"
  | "folder_busy"
  | "line_cleared"
  | "unsafe_workdir"
  | "protected_folder"
  | "folder_not_listable"
  | "volume_not_measured"
  | "project_gone"
  | "closed_place_unchecked"
  | "name_not_supported"
  | "project_not_readable"
  | "no_work_folder"
  | "host_missing"
  | "model_unavailable"
  | "model_refused"
  | "no_network"
  | "provider_down"
  | "hook_blocked"
  | "host_needs_setup"
  | "disk_full"
  | "host_stopped"
  | "host_error"
  | "run_options_refused"
  | "host_paused"
  | "key_login"
  | "own_use_only"
  | "relay_origin_unknown"
  | "unmeasured_host"
  | "out_of_order"
  | "no_status_rule"
  | "not_established"
  | "post_failed"
  | "reply_cut_short"
  | "blocked_by_permissions"
  | "host_session_open"
  | "host_app_open"
  | "stalled"
  | "quiet_run"
  | "quiet_stop";

export type OwnerAction = "wait_for_checked_version";

export interface MaStatus {
  kind: MaStatusKind;
  reason: MaStatusReason | null;
  ownerActions?: readonly OwnerAction[];
  detail?: string;
  resetsAt?: string;
}

export const status = (kind: MaStatusKind, reason: MaStatusReason | null = null): MaStatus => ({
  kind,
  reason,
});

const UNREACHABLE_REASONS: ReadonlySet<string> = new Set([
  "session_closed",
  "open_twice",
  "session_state_unknown",
  "cannot_resume",
]);

export function wirePhase(s: MaStatus): { phase: string; reason: string | null } {
  switch (s.kind) {
    case "working":
      return { phase: "working", reason: s.reason };
    case "done":
      return { phase: "done", reason: null };
    case "started":
      return { phase: "working", reason: "starting" };
    case "unknown":
      return { phase: "done", reason: s.reason };
    case "held":
      return { phase: "waiting_approval", reason: s.reason ?? "held_by_host" };
    case "waiting_for_owner":
      if (
        s.reason === "busy" ||
        s.reason === "earlier_message" ||
        s.reason === "starting" ||
        s.reason === "dialog" ||
        s.reason === "session_waiting" ||
        s.reason === "headless_run" ||
        s.reason === "host_unchecked" ||
        s.reason === "format_not_measured" ||
        s.reason === "closed_no_finished_turn"
      )
        return { phase: "queued", reason: s.reason };
      if (s.reason === "source_switched") return { phase: "stopped", reason: s.reason };
      if (s.reason !== null && UNREACHABLE_REASONS.has(s.reason))
        return { phase: "unreachable", reason: s.reason };
      return { phase: "waiting_approval", reason: s.reason };
    case "temporarily_unavailable":
      return { phase: "unreachable", reason: s.reason ?? "registry_unavailable" };
    case "failed":
      if (s.reason !== null && UNREACHABLE_REASONS.has(s.reason))
        return { phase: "unreachable", reason: s.reason };
      return { phase: "error", reason: s.reason };
  }
}

export interface RegistryEntry {
  pid: number;
  sessionId: string;
  status?: string;
  waitingFor?: string;
  updatedAt?: number;
  statusUpdatedAt?: number;
  startedAt?: number;
  cwd?: string;
  entrypoint?: string;
  kind?: string;
  version?: string;
  messagingSocketPath?: string;
  procStart?: string;
  pidDomain?: string;
  identityUnverified?: true;
  nonconforming?: string;
}

export interface RegistryReader {
  list(): string[];
  read(name: string): string;
}

export function fsRegistryReader(hostRoot: DirSource): RegistryReader {
  const dir = (): string => path.join(dirNow(hostRoot), "sessions");
  return {
    list: () => fs.readdirSync(dir()),
    read: (name) => fs.readFileSync(path.join(dir(), name), "utf8"),
  };
}

export function parseRegistryEntry(text: string, fileName: string): RegistryEntry | null {
  if (!text.trim()) return null;
  let j: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    j = v as Record<string, unknown>;
  } catch {
    return null;
  }
  const filePid = Number(fileName.split(".")[0]);
  const pid = Number(j.pid ?? filePid);
  if (typeof j.sessionId !== "string" || !j.sessionId || !Number.isInteger(pid) || pid <= 0)
    return null;
  if (Number.isInteger(filePid) && pid !== filePid) return null;
  const str = (k: string): string | undefined => (typeof j[k] === "string" ? j[k] : undefined);
  const e: RegistryEntry = { pid, sessionId: j.sessionId };
  for (const k of [
    "status",
    "waitingFor",
    "cwd",
    "entrypoint",
    "kind",
    "version",
    "messagingSocketPath",
    "procStart",
    "pidDomain",
  ] as const) {
    const v = str(k);
    if (v !== undefined) e[k] = v;
  }
  for (const k of ["updatedAt", "statusUpdatedAt", "startedAt"] as const)
    if (typeof j[k] === "number") e[k] = j[k];
  return e;
}

const ENTRY_FILE = /^(\d+)\.json$/;
export { IDENTITY_TOLERANCE_MS };

export { processIdentity };

export type RegistryScan =
  { ok: true; entries: RegistryEntry[] } | { ok: false; why: "folder" | "entry" };

export function scanRegistry(
  reader: RegistryReader,
  proc: (pid: number) => ProcInfo,
): RegistryScan {
  let names: string[];
  try {
    names = reader.list();
  } catch {
    return { ok: false, why: "folder" };
  }
  const out: RegistryEntry[] = [];
  for (const n of names) {
    const m = ENTRY_FILE.exec(n);
    if (!m) continue;
    let e: RegistryEntry | null;
    let raw: Record<string, unknown> | undefined;
    try {
      const text = reader.read(n);
      e = parseRegistryEntry(text, n);
      if (e) raw = JSON.parse(text) as Record<string, unknown>;
    } catch {
      e = null;
    }
    if (!e || !raw) {
      if (!proc(Number(m[1])).alive) continue;
      return { ok: false, why: "entry" };
    }
    const id = processIdentity(e, proc(e.pid));
    if (id === "dead") continue;
    const why = registryNonConformance(raw);
    out.push({
      ...e,
      ...(id === "same" ? {} : { identityUnverified: true as const }),
      ...(why ? { nonconforming: why } : {}),
    });
  }
  return { ok: true, entries: out };
}

export type Activity = "starting" | "idle" | "busy" | "shell" | "waiting" | "headless_run";
const ACTIVITIES: ReadonlySet<string> = new Set(["idle", "busy", "shell", "waiting"]);
const KINDS_OBSERVED: ReadonlySet<string> = new Set(["interactive"]);
const ENTRYPOINTS_OBSERVED: ReadonlySet<string> = new Set(["cli", "sdk-cli"]);
export const STARTING_LIMIT_MS = 30_000;

export type WaitCause = "permission_prompt" | "dialog" | "unknown";
export const WAITING_FOR_OBSERVED: Readonly<Record<string, WaitCause>> = {
  "permission prompt": "permission_prompt",
  "dialog open": "dialog",
};
export const waitCauseOf = (waitingFor: string | undefined): WaitCause =>
  (waitingFor !== undefined && Object.hasOwn(WAITING_FOR_OBSERVED, waitingFor)
    ? WAITING_FOR_OBSERVED[waitingFor]
    : undefined) ?? "unknown";

export type UnknownWhy =
  | "unrecognised_status"
  | "unchecked_version"
  | "nonconforming"
  | "unmeasured_entry"
  | "identity_unverifiable"
  | "starting_too_long"
  | "registry_unreadable"
  | "recent_write"
  | "codex_running"
  | "no_process_list"
  | "host_app_open";

export type Presence =
  | {
      state: "open";
      activity: Activity;
      waitingFor?: string;
      waitCause?: WaitCause;
      entry: RegistryEntry;
    }
  | { state: "open_twice"; pids: number[] }
  | { state: "closed" }
  | {
      state: "unknown";
      why: UnknownWhy;
      version?: string;
    }
  | { state: "unavailable" };

export interface PresenceOpts {
  now: number;
  transcriptAgeMs: number | null;
  ownPids?: ReadonlySet<number>;
  recentWriteMs?: number;
  rules: HostRules;
}

const unknown = (why: UnknownWhy): Presence => ({ state: "unknown", why });

function entryPresence(e: RegistryEntry, o: PresenceOpts): Presence {
  if (e.identityUnverified) return unknown("identity_unverifiable");
  if (e.nonconforming) return unknown("nonconforming");
  const verdict = versionVerdict(o.rules, "registry", e.version);
  if (verdict === "unchecked")
    return {
      state: "unknown",
      why: "unchecked_version",
      ...(e.version ? { version: e.version } : {}),
    };

  if (!e.kind || !KINDS_OBSERVED.has(e.kind)) return unknown("unmeasured_entry");
  if (!e.entrypoint || !ENTRYPOINTS_OBSERVED.has(e.entrypoint)) return unknown("unmeasured_entry");
  if (e.entrypoint === "sdk-cli" || o.ownPids?.has(e.pid))
    return { state: "open", activity: "headless_run", entry: e };
  if (e.status === undefined && e.statusUpdatedAt === undefined) {
    if (typeof e.startedAt !== "number" || o.now - e.startedAt >= STARTING_LIMIT_MS)
      return unknown("starting_too_long");
    return { state: "open", activity: "starting", entry: e };
  }
  if (!e.status || !ACTIVITIES.has(e.status) || typeof e.statusUpdatedAt !== "number")
    return unknown("unrecognised_status");
  const activity = e.status as Activity;
  return {
    state: "open",
    activity,
    ...(activity === "waiting"
      ? { waitingFor: e.waitingFor ?? "", waitCause: waitCauseOf(e.waitingFor) }
      : {}),
    entry: e,
  };
}

export function presenceOf(entries: RegistryEntry[], sessionId: string, o: PresenceOpts): Presence {
  const mine = entries.filter((e) => e.sessionId === sessionId);
  if (mine.some((e) => e.identityUnverified)) return unknown("identity_unverifiable");
  if (mine.length > 1) {
    const each = mine.map((e) => entryPresence(e, o));
    const bad = each.find((p) => p.state === "unknown");
    if (bad) return bad;
    return { state: "open_twice", pids: mine.map((e) => e.pid).sort() };
  }
  if (mine.length === 1) return entryPresence(mine[0]!, o);
  const recent = o.recentWriteMs ?? 30_000;
  if (o.transcriptAgeMs !== null && !(o.transcriptAgeMs >= recent)) return unknown("recent_write");
  return { state: "closed" };
}

export function presenceStatus(p: Presence): MaStatus {
  switch (p.state) {
    case "open":
      if (p.activity === "idle") return status("working");
      if (p.activity === "shell") return status("working", "background");
      if (p.activity === "starting") return status("waiting_for_owner", "starting");
      if (p.activity === "headless_run") return status("waiting_for_owner", "headless_run");
      if (p.activity === "waiting") {
        const cause = p.waitCause ?? waitCauseOf(p.waitingFor);
        if (cause === "permission_prompt") return status("waiting_for_owner", "session_permission");
        return status("waiting_for_owner", cause === "dialog" ? "dialog" : "session_waiting");
      }
      return status("waiting_for_owner", "busy");
    case "open_twice":
      return status("failed", "open_twice");
    case "closed":
      return status("failed", "session_closed");
    case "unknown":
      return status(
        "failed",
        p.why === "unchecked_version"
          ? "host_unchecked"
          : p.why === "nonconforming"
            ? "format_not_measured"
            : "session_state_unknown",
      );
    case "unavailable":
      return status("temporarily_unavailable", "registry_unavailable");
  }
}

export interface ProbeDeps {
  reader: RegistryReader;
  proc: (pid: number) => ProcInfo;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  retryGapMs?: number;
  unknownAfterMs?: number;
}

export class PresenceProbe {
  private failingSince: number | undefined;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly d: ProbeDeps) {
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async entries(): Promise<RegistryEntry[] | null> {
    const tries = 1 + (this.d.retries ?? 3);
    for (let i = 0; i < tries; i++) {
      if (i > 0) await this.sleep(this.d.retryGapMs ?? 30);
      const s = scanRegistry(this.d.reader, this.d.proc);
      if (s.ok) {
        this.failingSince = undefined;
        return s.entries;
      }
    }
    this.failingSince ??= this.now();
    return null;
  }

  async probe(sessionId: string, o: Omit<PresenceOpts, "now">): Promise<Presence> {
    const entries = await this.entries();
    if (entries) return presenceOf(entries, sessionId, { ...o, now: this.now() });
    const since = this.failingSince ?? this.now();
    if (this.now() - since >= (this.d.unknownAfterMs ?? 30_000))
      return unknown("registry_unreadable");
    return { state: "unavailable" };
  }
}

export type SourceWatch =
  | { state: "same" }
  | { state: "switched"; nowSessionId: string }
  | { state: "left" }
  | { state: "unknown" }
  | { state: "unavailable" };

export function watchSource(
  entries: RegistryEntry[] | null,
  holderPid: number,
  sourceSessionId: string,
  rules: HostRules,
): SourceWatch {
  if (!entries) return { state: "unavailable" };
  const e = entries.find((x) => x.pid === holderPid);
  if (!e) return { state: "left" };
  if (e.identityUnverified || e.nonconforming || !formatMeasured("registry", e.version, rules))
    return { state: "unknown" };
  if (e.sessionId === sourceSessionId) return { state: "same" };
  return { state: "switched", nowSessionId: e.sessionId };
}

const INTERPRETER = /^(node|nodejs|bun|deno|python[0-9.]*|ruby|perl)$/i;

export function codexProcessVerdict(r: {
  args: string;
  exe?: string;
}): "codex" | "not_codex" | "unknown" {
  if (!/codex/i.test(r.args)) return "not_codex";
  if (!r.exe) return "unknown";
  if (/codex/i.test(r.exe)) return "codex";
  if (INTERPRETER.test(r.exe.slice(r.exe.lastIndexOf("/") + 1))) return "codex";
  return "not_codex";
}

export function codexAppIn(processes: Array<{ args: string; exe?: string }> | undefined): boolean {
  return !!processes?.some(
    (c) => /\/Codex\.app\//.test(c.exe ?? "") || /\/Codex\.app\//.test(c.args),
  );
}

export const needsExeForCodex = (r: { args: string }): boolean => /codex/i.test(r.args);

export function codexPresence(
  processes: Array<{ args: string; exe?: string }> | undefined,
  threadId: string,
): Presence {
  if (!processes) return unknown("no_process_list");
  if (threadId && processes.some((c) => c.args.includes(threadId)))
    return {
      state: "open",
      activity: "busy",
      entry: { pid: 0, sessionId: threadId },
    };
  if (codexAppIn(processes)) return unknown("host_app_open");
  if (processes.some((c) => codexProcessVerdict(c) !== "not_codex"))
    return unknown("codex_running");
  return { state: "closed" };
}
