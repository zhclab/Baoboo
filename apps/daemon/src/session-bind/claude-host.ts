// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { processIdentity, processInfo } from "../core/proc.js";
import { claudeConfigDir } from "../core/host-config.js";
import { registerOwnSecret } from "../core/own-secrets.js";
import fs from "node:fs";
import path from "node:path";
import type {
  BoundSession,
  HostCapabilities,
  ResumeRequest,
  ResumeResult,
  SessionHost,
  SessionProbe,
  SessionState,
  TurnResult,
  TurnSnapshot,
  TurnWait,
} from "./types.js";
import {
  extractTurn,
  fileSize,
  lastPermissionMode,
  permissionModeUnread,
  readRecordsFrom,
  transcriptPath,
} from "./transcript.js";
import { writeToInbox } from "./relay.js";
import { claudeVersionMeasured, type HostRules } from "./host-rules.js";
import { mapperRulesInForce } from "../status/mappers/host-versions.js";
import { FormatHeldError, formatGate, recordsFromNonce, type FormatHold } from "./format-gate.js";
import { lastTurnRecords } from "./turns.js";

export const CLAUDE_MIN_SOCKET_VERSION = "2.1.224";

export interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd?: string;
  status?: string;
  waitingFor?: string;
  entrypoint?: string;
  version?: string;
  messagingSocketPath?: string;
  procStart?: string;
  pidDomain?: string;
  kind?: string;
  startedAt?: number;
  raw?: Record<string, unknown>;
}

export interface ProcInfo {
  alive: boolean;
  start?: string;
  startEpochMs?: number;
  exe?: string;
}

export const defaultProcInfo = (pid: number): ProcInfo => processInfo(pid);

export function sameProcessStart(registryUtc: string, psLocal: string): boolean {
  const a = Date.parse(`${registryUtc.replace(/\s+/g, " ").trim()} UTC`);
  const b = Date.parse(psLocal.replace(/\s+/g, " ").trim());
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 5000;
}

export function cmpVersion(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++)
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  return 0;
}

export function defaultClaudeDir(env: NodeJS.ProcessEnv = process.env): string {
  return claudeConfigDir(env);
}

export interface ClaudeHostDeps {
  binding: BoundSession;
  claudeDir?: string;
  platform?: NodeJS.Platform;
  procInfo?: (pid: number) => ProcInfo;
  desktopResumeEnabled?: boolean;
  resumeRunner?: (req: ResumeRequest) => Promise<ResumeResult>;
  relay?: {
    available(sessionId: string): boolean;
    send(sessionId: string, text: string): Promise<void>;
  };
  pollMs?: number;
  rules?: () => HostRules;
  admitRules?: () => HostRules;
  recentWriteMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class ClaudeCodeHost implements SessionHost {
  readonly id: "claude-code" | "claude-desktop";
  private readonly dir: string;
  private readonly proc: (pid: number) => ProcInfo;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private cachedTranscript: string | undefined;
  lastRoute: "relay" | "direct" | undefined;

  constructor(private readonly d: ClaudeHostDeps) {
    this.id = d.binding.host === "claude-desktop" ? "claude-desktop" : "claude-code";
    this.dir = d.binding.hostDir ?? d.claudeDir ?? defaultClaudeDir();
    this.proc = d.procInfo ?? defaultProcInfo;
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private get platform(): NodeJS.Platform {
    return this.d.platform ?? process.platform;
  }

  capabilities(entrypoint?: string): HostCapabilities {
    if (this.platform === "win32") {
      const why = "Sharing a Claude Code conversation is not available on Windows yet.";
      return { live: false, resume: false, reasons: { live: why, resume: why } };
    }
    const ep = entrypoint ?? this.d.binding.entrypoint;
    const desktop = ep === "claude-desktop" || this.d.binding.host === "claude-desktop";
    const reasons: HostCapabilities["reasons"] = {};
    let resume = true;
    if (desktop && !this.d.desktopResumeEnabled) {
      resume = false;
      reasons.resume =
        "A friend's message couldn't reach your conversation in the Claude desktop app, because the app was closed and Baoboo can't answer for it there yet. Keep the conversation open in the Claude app so friends' messages get through.";
    }
    return { live: true, resume, reasons };
  }

  readRegistry(): RegistryEntry[] | undefined {
    const dir = path.join(this.dir, "sessions");
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return undefined;
    }
    const out: RegistryEntry[] = [];
    for (const n of names) {
      if (!/^\d+\.json$/.test(n)) continue;
      const filePid = Number(n.split(".")[0]);
      let j: Record<string, unknown> | undefined;
      try {
        const v = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as unknown;
        if (v && typeof v === "object" && !Array.isArray(v)) j = v as Record<string, unknown>;
      } catch {
        j = undefined;
      }
      const pid = j ? Number(j.pid ?? filePid) : filePid;
      if (!j || typeof j.sessionId !== "string" || !Number.isFinite(pid)) {
        if (this.proc(filePid).alive) return undefined;
        continue;
      }
      out.push({
        pid,
        sessionId: j.sessionId,
        cwd: typeof j.cwd === "string" ? j.cwd : undefined,
        status: typeof j.status === "string" ? j.status : undefined,
        entrypoint: typeof j.entrypoint === "string" ? j.entrypoint : undefined,
        version: typeof j.version === "string" ? j.version : undefined,
        messagingSocketPath:
          typeof j.messagingSocketPath === "string" ? j.messagingSocketPath : undefined,
        procStart: typeof j.procStart === "string" ? j.procStart : undefined,
        pidDomain: typeof j.pidDomain === "string" ? j.pidDomain : undefined,
        kind: typeof j.kind === "string" ? j.kind : undefined,
        startedAt: typeof j.startedAt === "number" ? j.startedAt : undefined,
        raw: j,
      });
    }
    return out;
  }

  private classify(entries: RegistryEntry[]): { live: RegistryEntry[]; doubt: RegistryEntry[] } {
    const live: RegistryEntry[] = [];
    const doubt: RegistryEntry[] = [];
    for (const e of entries) {
      const p = this.proc(e.pid);
      const startEpochMs = p.startEpochMs ?? (p.start ? Date.parse(p.start) : undefined);
      const id = processIdentity(e, { alive: p.alive, startEpochMs, exe: p.exe });
      if (id === "same") live.push(e);
      else if (id === "unverifiable") doubt.push(e);
    }
    return { live, doubt };
  }

  transcriptFile(cwd?: string): string | undefined {
    const b = this.d.binding;
    if (this.cachedTranscript && fs.existsSync(this.cachedTranscript)) return this.cachedTranscript;
    this.cachedTranscript = transcriptPath(this.dir, cwd ?? b.workdir, b.nativeSessionId);
    return this.cachedTranscript;
  }

  async detect(nativeId: string): Promise<SessionState> {
    const entries = this.readRegistry();
    if (!entries) return "unknown";
    const { live, doubt } = this.classify(entries.filter((e) => e.sessionId === nativeId));
    if (doubt.length > 0) return "unknown";
    const mine = live;
    if (mine.length === 1) return "open";
    if (mine.length > 1) return "unknown";
    const file = transcriptPath(this.dir, this.d.binding.workdir, nativeId);
    if (file) {
      const age = this.now() - (fs.statSync(file).mtimeMs || 0);
      if (age < (this.d.recentWriteMs ?? 30_000)) return "unknown";
    }
    return "closed";
  }

  async probe(o: { reading?: boolean } = {}): Promise<SessionProbe> {
    const b = this.d.binding;
    const rules = o.reading ? this.rules() : this.admitRules();
    const entries = this.readRegistry();
    if (!entries) return { state: "unknown", reason: "the session registry cannot be read" };
    const hold = this.registryHold(
      entries.filter((e) => e.sessionId === b.nativeSessionId),
      rules,
    );
    if (hold) return this.held(hold);
    const { live, doubt } = this.classify(entries);
    if (doubt.some((e) => e.sessionId === b.nativeSessionId || (b.pid && e.pid === b.pid)))
      return {
        state: "unknown",
        reason: "cannot tell whether the session's process is still the one that started it",
      };
    const mine = live.filter((e) => e.sessionId === b.nativeSessionId);
    if (mine.length === 1) {
      const e = mine[0]!;
      const th = this.transcriptHold(rules);
      if (th) return this.held(th);
      return {
        state: "open",
        idle: e.status === "idle",
        ...(e.status === "waiting" ? { waitingFor: e.waitingFor ?? "waiting" } : {}),
        pid: e.pid,
        version: e.version,
        entrypoint: e.entrypoint,
      };
    }
    if (mine.length > 1) {
      const versions = new Set(mine.map((e) => e.version));
      const version = versions.size === 1 ? mine[0]!.version : undefined;
      return {
        state: "unknown",
        reason: "several processes claim this session",
        twice: true,
        ...(version ? { version } : {}),
      };
    }
    if (b.pid) {
      const there = live.find(
        (e) => e.pid === b.pid && (b.procStart === undefined || e.procStart === b.procStart),
      );
      if (there && there.sessionId !== b.nativeSessionId)
        return { state: "open", stale: "superseded", pid: there.pid };
    }
    const file = transcriptPath(this.dir, b.workdir, b.nativeSessionId);
    if (!file) return { state: "closed", stale: "missing" };
    const st = await this.detect(b.nativeSessionId);
    if (st === "closed") {
      const h = this.closedHold(false, rules);
      if (h) return this.held(h);
    }
    return { state: st, entrypoint: b.entrypoint, version: b.version };
  }

  private rules(): HostRules {
    return (this.d.rules ?? mapperRulesInForce)();
  }
  private admitRules(): HostRules {
    return this.d.admitRules ? this.d.admitRules() : this.rules();
  }

  private registryHold(
    naming: readonly RegistryEntry[],
    rules: HostRules = this.admitRules(),
  ): FormatHold | null {
    if (naming.some((e) => !e.raw))
      return { why: "nonconforming", detail: "a registry entry was read without its contents" };
    return formatGate({ registry: naming.map((e) => e.raw!), rules });
  }

  private closedHold(resuming: boolean, rules: HostRules = this.admitRules()): FormatHold | null {
    const b = this.d.binding;
    if (b.version) {
      const recorded = formatGate({ recordedVersion: b.version, rules });
      if (recorded) return recorded;
    }
    const last = lastTurnRecords(this.tailRecords());
    if (last.length > 0) return formatGate({ records: last, rules });
    return resuming && !b.version
      ? { why: "unchecked_version", detail: "no recorded version and no turn to read one from" }
      : null;
  }

  private transcriptHold(rules: HostRules = this.admitRules()): FormatHold | null {
    const last = lastTurnRecords(this.tailRecords());
    return last.length > 0 ? formatGate({ records: last, rules }) : null;
  }

  private tailRecords() {
    const f = this.transcriptFile();
    if (!f) return [];
    const from = Math.max(0, fileSize(f) - 2_000_000);
    const recs = readRecordsFrom(f, from);
    return from > 0 && recs.length > 0 ? recs.slice(1) : recs;
  }

  private held(h: FormatHold): SessionProbe {
    return {
      state: "unknown",
      reason: `the session is not in a format Baoboo has measured (${h.detail})`,
      formatHold: h,
      ...(h.version ? { version: h.version } : {}),
    };
  }

  async isIdle(): Promise<boolean> {
    const p = await this.probe();
    return p.state === "open" && !p.stale && p.idle === true;
  }

  tailOffset(): number {
    const f = this.transcriptFile();
    return f ? fileSize(f) : 0;
  }

  private peerToken(pid: number): string | undefined {
    return sessionPeerToken(this.dir, pid);
  }

  async inject(text: string): Promise<void> {
    const b = this.d.binding;
    const entries = this.readRegistry();
    const naming = (entries ?? []).filter((e) => e.sessionId === b.nativeSessionId);
    const hold = this.registryHold(naming) ?? this.transcriptHold();
    if (hold) throw new FormatHeldError(hold);
    const { live: mine, doubt } = this.classify(naming);
    if (doubt.length > 0)
      throw new Error("the conversation's process cannot be proven the one that started it");
    if (mine.length !== 1 || !mine[0]!.messagingSocketPath)
      throw new Error("the conversation has no process Baoboo can deliver to");
    const e = mine[0]!;
    const relay = this.d.relay;
    if (relay?.available(b.nativeSessionId)) {
      try {
        await relay.send(b.nativeSessionId, text);
        this.lastRoute = "relay";
        return;
      } catch {
      }
    }
    this.lastRoute = "direct";
    await writeToInbox(e.messagingSocketPath!, this.peerToken(e.pid), text);
  }

  peekTurn(nonce: string, fromOffset = 0): TurnSnapshot {
    const f = this.transcriptFile();
    if (!f) return { seen: false, complete: false, text: null };
    return gatedTurn(readRecordsFrom(f, fromOffset), nonce, this.rules());
  }

  async awaitTurn(nonce: string, w: TurnWait = {}): Promise<TurnResult> {
    const t0 = this.now();
    const nonceMs = w.nonceTimeoutMs ?? 20_000;
    const turnMs = w.turnTimeoutMs ?? 30 * 60_000;
    let seenAt: number | undefined;
    for (;;) {
      if (w.signal?.aborted) return { status: "aborted" };
      const s = this.peekTurn(nonce, w.fromOffset);
      if (s.seen && seenAt === undefined) seenAt = this.now();
      if (s.seen && s.complete)
        return s.text
          ? { status: "reply", text: s.text, permissionMode: s.permissionMode }
          : { status: "no_reply", permissionMode: s.permissionMode };
      const t = this.now();
      if (!s.seen && t - t0 > nonceMs) return { status: "not_seen" };
      if (s.seen && t - (seenAt ?? t) > turnMs) return { status: "timeout" };
      await this.sleep(this.d.pollMs ?? 500);
    }
  }

  readPermissionMode(): string | undefined {
    const f = this.transcriptFile();
    if (!f) return undefined;
    const size = fileSize(f);
    const from = Math.max(0, size - 2_000_000);
    let recs = readRecordsFrom(f, from);
    if (from > 0 && recs.length > 0) recs = recs.slice(1);
    return lastPermissionMode(recs);
  }

  permissionModeUnread(): boolean {
    return permissionModeUnread(this.tailRecords());
  }

  effectiveInbound(): "accept" | "hold" | "refuse" | undefined {
    return effectiveCrossSessionInbound(this.dir, this.d.binding.workdir);
  }

  versionVerified(version: string | undefined): boolean {
    return claudeVersionMeasured((this.d.rules ?? mapperRulesInForce)(), version);
  }

  async resumeClosed(req: ResumeRequest): Promise<ResumeResult> {
    if (!this.capabilities().resume || !this.d.resumeRunner) {
      return {
        outcome: "unsupported",
        error: this.capabilities().reasons.resume ?? "no resume runner",
      };
    }
    const entries = this.readRegistry();
    if (!entries) return { outcome: "unsupported", error: "the session registry cannot be read" };
    const hold =
      this.registryHold(entries.filter((e) => e.sessionId === this.d.binding.nativeSessionId)) ??
      this.closedHold(true);
    if (hold) return { outcome: "unsupported", error: `held: ${hold.detail}`, formatHold: hold };
    return this.d.resumeRunner(req);
  }
}

export function gatedTurn(
  records: ReturnType<typeof readRecordsFrom>,
  nonce: string,
  rules: HostRules,
): TurnSnapshot {
  const snap = extractTurn(records, nonce);
  if (!snap.seen || !snap.complete) return snap;
  const hold = formatGate({ records: recordsFromNonce(records, nonce), rules });
  return hold ? { ...snap, complete: false, formatHold: hold } : snap;
}

type Inbound = "accept" | "hold" | "refuse";
const RANK: Record<Inbound, number> = { accept: 0, hold: 1, refuse: 2 };

export function readJsonFile(file: string): Record<string, unknown> | undefined {
  try {
    const j: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return j && typeof j === "object" && !Array.isArray(j)
      ? (j as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function inboundOf(j: Record<string, unknown> | undefined): Inbound | undefined {
  const v = j?.crossSessionInbound;
  return v === "accept" || v === "hold" || v === "refuse" ? v : undefined;
}

export function settingsDefaultMode(claudeDir: string, workdir: string): string | undefined {
  let mode: string | undefined;
  for (const f of [
    path.join(claudeDir, "settings.json"),
    path.join(workdir, ".claude", "settings.json"),
    path.join(workdir, ".claude", "settings.local.json"),
  ]) {
    const v = (readJsonFile(f) as { permissions?: { defaultMode?: unknown } } | undefined)
      ?.permissions?.defaultMode;
    if (typeof v === "string" && v) mode = v;
  }
  return mode;
}

export function effectiveCrossSessionInbound(
  claudeDir: string,
  workdir: string,
): Inbound | undefined {
  let eff = inboundOf(readJsonFile(path.join(claudeDir, "settings.json")));
  for (const f of [
    path.join(workdir, ".claude", "settings.json"),
    path.join(workdir, ".claude", "settings.local.json"),
  ]) {
    const v = inboundOf(readJsonFile(f));
    if (v && v !== "accept" && RANK[v] > RANK[eff ?? "accept"]) eff = v;
  }
  return eff;
}

export function sessionPeerToken(claudeDir: string, pid: number): string | undefined {
  const dir = path.join(claudeDir, "sessions");
  try {
    const f = fs.readdirSync(dir).find((n) => new RegExp(`^${pid}\\.[0-9a-f]+\\.key$`).test(n));
    if (!f) return undefined;
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { peerToken?: unknown };
    if (typeof j.peerToken !== "string") return undefined;
    registerOwnSecret(j.peerToken);
    return j.peerToken;
  } catch {
    return undefined;
  }
}
