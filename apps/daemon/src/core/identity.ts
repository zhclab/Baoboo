// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { forkPointMeasured } from "../tasks/fork-point.js";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { formatBaobooId, parseBaobooId } from "@baoboo/protocol";
import type { AgentConfig } from "./config.js";
import { isClaudeExecutable, type ProcInfo } from "./proc.js";
import type { ClaimEntry, SessionKey } from "./session-claims.js";

import {
  fsRegistryReader,
  parseRegistryEntry,
  processIdentity,
  scanRegistry,
  watchSource,
  type RegistryEntry,
  type RegistryReader,
  type SourceWatch,
} from "../session-bind/presence.js";
import { registryNonConformance } from "../session-bind/conformance.js";
import { presenceOf } from "../session-bind/presence.js";
import { VERSION_FORMAT, versionVerdict, type HostRules } from "../session-bind/host-rules.js";
import { mapperRulesInForce } from "../status/mappers/host-versions.js";

function identityRules(rules: HostRules, version: unknown): HostRules {
  if (typeof version !== "string" || !VERSION_FORMAT.test(version)) return rules;
  const cc = rules.hosts["claude-code"];
  if (cc.registry.includes(version)) return rules;
  return { ...rules, hosts: { "claude-code": { ...cc, registry: [...cc.registry, version] } } };
}
const TERMINAL_ENTRYPOINTS: ReadonlySet<string> = new Set(["cli", "sdk-cli"]);
const wellFormedVersion = (v: unknown): boolean => typeof v === "string" && VERSION_FORMAT.test(v);

function ownersTerminal(e: RegistryEntry, rules0: HostRules): boolean {
  const rules = identityRules(rules0, e.version);
  const p = presenceOf([e], e.sessionId, { now: Date.now(), transcriptAgeMs: null, rules });
  if (p.state === "open") return p.activity !== "headless_run";
  if (p.state !== "unknown") return false;
  return p.why !== "unmeasured_entry" && p.why !== "unchecked_version";
}
export {
  fsRegistryReader,
  parseRegistryEntry,
  processIdentity,
  watchSource,
  type RegistryEntry,
  type RegistryReader,
  type SourceWatch,
};

type OneRead =
  | { state: "ok"; entry: RegistryEntry; raw: Record<string, unknown> }
  | { state: "retry"; missing?: true }
  | { state: "unknown"; why: UnknownWhy };

function readEntryOnce(reader: RegistryReader, pid: number): OneRead {
  let text: string;
  try {
    text = reader.read(`${pid}.json`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        reader.list();
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === "ENOENT")
          return { state: "unknown", why: "no_registry" };
      }
      return { state: "retry", missing: true };
    }
    return { state: "retry" };
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { state: "retry" };
  }
  if (raw && typeof raw === "object" && "pid" in raw && raw.pid !== pid)
    return { state: "unknown", why: "pid_mismatch" };
  const entry = parseRegistryEntry(text, `${pid}.json`);
  if (!entry) return { state: "retry" };
  return { state: "ok", entry, raw };
}

export type UnknownWhy =
  | "parent_gone"
  | "parent_mismatch"
  | "parent_not_host"
  | "pid_mismatch"
  | "no_registry"
  | "registry_unreadable"
  | "identity_unverifiable"
  | "unmeasured_version"
  | "headless_run"
  | "nonconforming"
  | "unsupported_app"
  | "nested_session";

export type CurrentSession =
  | { state: "ok"; sessionId: string; entry: RegistryEntry }
  | { state: "unavailable" }
  | { state: "unknown"; why: UnknownWhy; version?: string }
  | { state: "elsewhere"; host: "claude-desktop" | "codex" | "none" };

export interface SessionProbeDeps {
  reader: RegistryReader;
  rules: () => HostRules;
  proc: (pid: number) => ProcInfo;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  retryGapMs?: number;
  unknownAfterMs?: number;
  startedInsideClaude?: (pid: number) => boolean | undefined;
}

export function nestedByEnv(env: NodeJS.ProcessEnv, claudePid: number): boolean {
  const outer = Number(env.CLAUDE_PID);
  return Number.isInteger(outer) && outer > 1 && outer !== claudePid;
}

export const HOST_FORMAT_UNSUPPORTED_MESSAGE =
  "Baoboo hasn't checked this Claude Code version yet. Nothing is lost. Keep Baoboo running: it gets its list of checked versions by itself. To see when this version is checked, run:\n  baoboo doctor";

export const HOST_FORMAT_UNSEEN_MESSAGE =
  "This Claude Code keeps its conversation list in a way Baoboo hasn't seen yet, so Baoboo is leaving it alone. Nothing is lost. When a Baoboo update is out, run this and try again:\n  baoboo update";

export function hostFormatMessage(version: string | undefined, rules: HostRules): string {
  return typeof version === "string" &&
    VERSION_FORMAT.test(version) &&
    versionVerdict(rules, "registry", version) === "unchecked"
    ? HOST_FORMAT_UNSUPPORTED_MESSAGE
    : HOST_FORMAT_UNSEEN_MESSAGE;
}

export const NESTED_SESSION_MESSAGE =
  "This Claude Code is running inside another one, and those keep no chat history, so there's nothing here to share or to make your Baoboo AI. Open a new terminal window, type claude there, and share that one instead.";

const sockPid = (p: string | undefined): number | undefined => {
  const m = p ? /(\d+)\.sock$/.exec(p) : null;
  return m ? Number(m[1]) : undefined;
};

export function inSessionHost(env: NodeJS.ProcessEnv): boolean {
  return !!(env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID);
}

export class SessionProbe {
  private failingSince: number | undefined;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    readonly d: SessionProbeDeps,
    private readonly env: NodeJS.ProcessEnv,
    private readonly hostPid: number,
    private readonly strictParent = true,
  ) {
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async current(): Promise<CurrentSession> {
    const env = this.env;
    if (!env.CLAUDE_CODE_SESSION_ID)
      return { state: "elsewhere", host: env.CODEX_THREAD_ID ? "codex" : "none" };
    if (env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop")
      return { state: "elsewhere", host: "claude-desktop" };
    const pid = this.hostPid;
    if (!Number.isInteger(pid) || pid <= 1) return { state: "unknown", why: "parent_gone" };
    const p = this.d.proc(pid);
    if (!p.alive) return { state: "unknown", why: "parent_gone" };
    const sp = sockPid(env.CLAUDE_CODE_MESSAGING_SOCKET);
    if (this.strictParent && sp !== undefined && sp !== pid)
      return { state: "unknown", why: "parent_mismatch" };
    if (!isClaudeExecutable(p.exe)) return { state: "unknown", why: "parent_not_host" };
    const tries = 1 + (this.d.retries ?? 3);
    let missing = false;
    for (let i = 0; i < tries; i++) {
      if (i > 0) await this.sleep(this.d.retryGapMs ?? 30);
      const r = readEntryOnce(this.d.reader, pid);
      missing = r.state === "retry" && !!r.missing;
      if (r.state === "unknown") {
        this.failingSince = undefined;
        return r;
      }
      if (r.state === "ok") {
        this.failingSince = undefined;
        if (r.entry.entrypoint === "claude-desktop")
          return { state: "elsewhere", host: "claude-desktop" };
        if (r.entry.entrypoint !== undefined && !TERMINAL_ENTRYPOINTS.has(r.entry.entrypoint))
          return { state: "unknown", why: "unsupported_app" };
        const rules = this.rules();
        if (!wellFormedVersion(r.entry.version))
          return { state: "unknown", why: "unmeasured_version", version: r.entry.version };
        if (registryNonConformance(r.raw))
          return { state: "unknown", why: "nonconforming", version: r.entry.version };
        if (!ownersTerminal(r.entry, rules)) return { state: "unknown", why: "headless_run" };
        if (processIdentity(r.entry, p) !== "same")
          return { state: "unknown", why: "identity_unverifiable" };
        return { state: "ok", sessionId: r.entry.sessionId, entry: r.entry };
      }
    }
    if (missing && (nestedByEnv(env, pid) || this.d.startedInsideClaude?.(pid) === true)) {
      this.failingSince = undefined;
      return { state: "unknown", why: "nested_session" };
    }
    this.failingSince ??= this.now();
    if (this.now() - this.failingSince >= (this.d.unknownAfterMs ?? 30_000))
      return { state: "unknown", why: "registry_unreadable" };
    return { state: "unavailable" };
  }

  scan(): RegistryEntry[] | null {
    const r = scanRegistry(this.d.reader, this.d.proc);
    return r.ok ? r.entries : null;
  }

  rules(): HostRules {
    return this.d.rules();
  }
}

export interface SessionRef {
  host: string;
  sessionId: string;
}

export interface AiSource {
  agent: AgentConfig;
  signed?: SessionRef | null | "doubt" | "busy";
  binding?: SessionRef & { stopped?: { at: string } };
  pending?: SessionRef;
  pause?: SourcePause;
}

export type ClaimHow = "signed" | "binding" | "pending" | "doubt" | "disagree";
export interface Claim {
  agent: AgentConfig;
  how: ClaimHow;
}

const family = (host: string): string => (host.startsWith("claude") ? "claude" : host);
const sameSession = (a: SessionRef, host: string, sessionId: string): boolean =>
  a.sessionId === sessionId && family(a.host) === family(host);

export function effectiveSource(
  s: AiSource,
): SessionRef | "doubt" | "busy" | "disagree" | undefined {
  if (s.signed === "doubt") return "doubt";
  if (s.signed === "busy") return "busy";
  if (s.signed) {
    if (s.binding && !sameSession(s.binding, s.signed.host, s.signed.sessionId)) return "disagree";
    return s.signed;
  }
  return s.binding ? { host: s.binding.host, sessionId: s.binding.sessionId } : undefined;
}

export function sourceClaims(sources: AiSource[], host: string, sessionId: string): Claim[] {
  const out: Claim[] = [];
  for (const s of sources) {
    const eff = effectiveSource(s);
    if (eff === "disagree") {
      const signed = s.signed as SessionRef;
      if (
        sameSession(signed, host, sessionId) ||
        (s.binding && sameSession(s.binding, host, sessionId))
      )
        out.push({ agent: s.agent, how: "disagree" });
    } else if (
      (eff === "doubt" || eff === "busy") &&
      s.binding &&
      sameSession(s.binding, host, sessionId)
    )
      out.push({ agent: s.agent, how: "doubt" });
    else if (eff && typeof eff !== "string" && sameSession(eff, host, sessionId))
      out.push({ agent: s.agent, how: s.signed ? "signed" : "binding" });
    if (
      s.pending &&
      sameSession(s.pending, host, sessionId) &&
      !out.some((c) => c.agent === s.agent)
    )
      out.push({ agent: s.agent, how: "pending" });
  }
  return out;
}

export function otherHolder(
  sources: AiSource[],
  agent: AgentConfig,
  host: string,
  sessionId: string,
): Claim | undefined {
  return sourceClaims(sources, host, sessionId).find((c) => c.agent.device_id !== agent.device_id);
}

export interface SourcePause {
  v: 1;
  source: SessionRef;
  holder_pid: number;
  now_session_id: string;
  at: string;
  binding_stopped_at?: string;
  notice_shown?: boolean;
}

export const PAUSE_FILE = "source-pause.json";

export function readPause(agentDir: string): SourcePause | "bad" | undefined {
  let text: string;
  try {
    text = fs.readFileSync(path.join(agentDir, PAUSE_FILE), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "bad";
  }
  try {
    const j = JSON.parse(text) as SourcePause;
    if (j?.v !== 1 || typeof j.source?.sessionId !== "string" || typeof j.holder_pid !== "number")
      return "bad";
    return j;
  } catch {
    return "bad";
  }
}

export function writePause(agentDir: string, p: SourcePause): void {
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const file = path.join(agentDir, PAUSE_FILE);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(p, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function pauseIsSwitch(
  pause: SourcePause | "bad" | undefined,
  b: { nativeSessionId: string; stopped?: { at: string } | undefined },
): boolean {
  if (!pause || pause === "bad" || pause.source.sessionId !== b.nativeSessionId) return false;
  return !b.stopped || (!!pause.binding_stopped_at && b.stopped.at === pause.binding_stopped_at);
}

export function clearPause(agentDir: string): void {
  fs.rmSync(path.join(agentDir, PAUSE_FILE), { force: true });
}

export const aiLabel = (a: Pick<AgentConfig, "handle">): string =>
  `Baoboo ID ${formatBaobooId(a.handle)}`;

export function switchSentence(
  a: Pick<AgentConfig, "handle">,
  askStays = false,
): string {
  const now = askStays
    ? `You left the conversation shared as ${aiLabel(a)}. Some eligible requests may still get an Ask answer from that conversation; other requests to it wait.`
    : `You left the conversation shared as ${aiLabel(a)}, so requests to it wait.`;
  return `${now} If the owner wants to share the conversation you're in now, they can ask you to share it and confirm in the Baoboo app. Keeping the old one shared is not available yet.`;
}

export type NoAiReason =
  | "no_ai_paired"
  | "not_shared"
  | "source_left"
  | "source_conflict"
  | "cannot_tell"
  | "entry_names_other_ai"
  | "desktop_session"
  | "codex_session";

export type Resolution =
  | {
      kind: "ai";
      agent: AgentConfig;
      by: 1 | 2 | 3;
      session?: SessionRef & { entry: RegistryEntry };
      notice?: { agent: AgentConfig; text: string };
      sessionDoubt?: UnknownWhy | "unavailable";
      sessionDoubtVersion?: string;
    }
  | {
      kind: "none";
      reason: NoAiReason;
      message: string;
      agents: AgentConfig[];
      session?: SessionRef & { entry: RegistryEntry };
      notice?: { agent: AgentConfig; text: string };
      sessionDoubt?: UnknownWhy;
      sessionDoubtVersion?: string;
    }
  | { kind: "temporary"; reason: "registry_unavailable"; message: string };

export const REGISTRY_UNAVAILABLE_MESSAGE =
  "Baoboo can't tell which conversation this is right now. Try again in a bit. Still stuck? Open Terminal and run this.\n  baoboo doctor";

export type CannotTellWhy =
  "records" | "version" | "process" | "registry" | "claims" | "app" | "nested" | "format";

export const UNSUPPORTED_APP_MESSAGE =
  "This conversation was started by an app Baoboo has not checked (an editor extension such as VS Code or JetBrains, for example), so Baoboo can't give it an AI identity. Start Claude Code in a terminal in this project (type claude) and share that conversation instead.";

export function noAiMessage(
  reason: NoAiReason,
  agents: AgentConfig[],
  extra: { left?: AgentConfig; askStays?: boolean; why?: CannotTellWhy; version?: string } = {},
): string {
  const list = agents.map((a) => aiLabel(a)).join(", ");
  switch (reason) {
    case "no_ai_paired":
      return "No Baoboo AI is connected on this computer yet. Tell the owner they can run baoboo setup in a terminal.";
    case "not_shared":
      return `This conversation has no AI identity in Baoboo. AIs connected on this computer: ${list}. If the owner wants it to have one, they can ask you to share it as that AI (using the AI's Baoboo ID) and confirm in the Baoboo app.`;
    case "source_left":
      return extra.left
        ? switchSentence(extra.left, extra.askStays)
        : "This terminal left the conversation it shared, so it has no AI identity in Baoboo now. Tell the owner they can go back to the shared conversation, or ask you to share this one and confirm it in the Baoboo app.";
    case "source_conflict":
      return `More than one AI is shared from this conversation, so it speaks for none of them. Tell the owner they can stop sharing it for all but one AI in the Baoboo app. AIs connected on this computer: ${list}.`;
    case "cannot_tell":
      switch (extra.why) {
        case "version":
          return `This Claude Code conversation doesn't say which Claude Code it runs in, so with several AIs connected Baoboo can't tell which AI this conversation is. Tell the owner they can update Claude Code and start the conversation again, or keep only one AI connected on this computer.`;
        case "app":
          return UNSUPPORTED_APP_MESSAGE;
        case "nested":
          return NESTED_SESSION_MESSAGE;
        case "format":
          return hostFormatMessage(extra.version, mapperRulesInForce());
        case "process":
          return "Baoboo could not determine which Claude Code conversation this is. Tell the owner to reopen it from a terminal.";
        case "registry":
          return "Baoboo can't read Claude Code's list of open conversations, so with several AIs connected it can't tell which AI this conversation is. Tell the owner they can restart the conversation; if it stays like this, run baoboo status in a terminal.";
        case "claims":
          return "Baoboo can't read its list of which conversation belongs to which AI. Tell the owner they can run baoboo status in a terminal to see what is wrong.";
        default:
          return `The sharing records of an AI on this computer can't be read, so Baoboo can't tell whose conversation this is. Tell the owner they can run baoboo status in a terminal to see which AI it is. AIs connected on this computer: ${list}.`;
      }
    case "entry_names_other_ai":
      return `This app's Baoboo entry names an AI that is not connected on this computer, or that this app may not name. AIs connected on this computer: ${list}. Tell the owner they can run baoboo setup in a terminal to fix the entry.`;
    case "desktop_session":
      return `Conversations in the Claude desktop app can't be given an AI identity while several AIs are connected on this computer (not supported yet). Tell the owner they can use a Claude Code conversation in a terminal and share it there. AIs connected on this computer: ${list}.`;
    case "codex_session":
      return `Codex conversations can't be told apart while several AIs are connected on this computer (not supported yet), so this one speaks for none of them. An AI in Codex can't answer other people's requests yet in this release; the owner can share a Claude Code conversation from a terminal instead. AIs connected on this computer: ${list}.`;
  }
}

export interface ClaimsPort {
  holder(k: SessionKey): ClaimEntry | undefined;
  adopt(
    ai: string,
    k: SessionKey,
    holderPid?: number,
  ): { ok: true } | { ok: false; other: ClaimEntry };
  setHolder(ai: string, k: SessionKey, pid: number): void;
  drop(ai: string, k: SessionKey): void;
  whenLocked?<T>(op: () => T): Promise<T>;
}

export interface ResolverDeps {
  agents(): AgentConfig[] | Promise<AgentConfig[]>;
  source(agent: AgentConfig): AiSource;
  orderTwoAllowed(): boolean;
  claims: ClaimsPort;
  pause(agent: AgentConfig, p: SourcePause): void;
  noticeShown(agent: AgentConfig): void;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface ResolverOptions {
  ai?: string;
  legacyAgent?: string;
  hostPid: number;
  now?: () => number;
}

export const matchesAgent = (a: AgentConfig, id: string): boolean => {
  const digits = parseBaobooId(id.replace(/^@/, "")) ?? id.replace(/[\s-]+/g, "");
  return a.handle === digits || a.actor_id === id || a.device_id === id;
};

const aiKey = (a: AgentConfig): string => a.actor_id.toLowerCase();
const TEMP: Resolution = {
  kind: "temporary",
  reason: "registry_unavailable",
  message: REGISTRY_UNAVAILABLE_MESSAGE,
};
const TEMP_RECORDS: Resolution = {
  kind: "temporary",
  reason: "registry_unavailable",
  message: "Baoboo can't read right now which AI holds this conversation. Try again in a moment.",
};
const SIGNED_READ_WAIT_MS = 1000;
const TEMP_SAVING: Resolution = {
  kind: "temporary",
  reason: "registry_unavailable",
  message: "A sharing change for one of your AIs is being saved. Try again in a moment.",
};

export class IdentityResolver {
  private readonly now: () => number;

  constructor(
    private readonly d: ResolverDeps,
    private readonly probe: SessionProbe,
    private readonly o: ResolverOptions,
    private readonly env: NodeJS.ProcessEnv,
  ) {
    this.now = o.now ?? Date.now;
  }

  async resolve(): Promise<Resolution> {
    const until = Date.now() + SIGNED_READ_WAIT_MS;
    for (;;) {
      const r = await this.resolveOnce();
      if (r !== TEMP_SAVING || Date.now() >= until) return r;
      await new Promise((res) => setTimeout(res, 25));
    }
  }

  private async resolveOnce(): Promise<Resolution> {
    let agents: AgentConfig[];
    try {
      agents = await this.d.agents();
    } catch (e) {
      this.d.log?.("config unreadable after the retries", { error: String(e) });
      return TEMP;
    }
    if (agents.length === 0)
      return {
        kind: "none",
        reason: "no_ai_paired",
        message: noAiMessage("no_ai_paired", []),
        agents,
      };
    const multi = agents.length > 1;
    const cur = await this.probe.current();
    let session: (SessionRef & { entry: RegistryEntry }) | undefined;
    let notice: { agent: AgentConfig; text: string } | undefined;
    let left: AgentConfig | undefined;

    if (cur.state === "ok") {
      session = { host: "claude-code", sessionId: cur.sessionId, entry: cur.entry };
      let r: Resolution | "next";
      try {
        const decide = (): Resolution | "next" => {
          const sources = agents.map((a) => this.d.source(a));
          const w = this.watchHolders(sources, cur.sessionId);
          left = w.left;
          notice = w.notice;
          return this.orderOne(agents, sources, session!, notice);
        };
        r = this.d.claims.whenLocked ? await this.d.claims.whenLocked(decide) : decide();
      } catch (e) {
        this.d.log?.("records unreadable after the retries", { error: String(e) });
        return TEMP_RECORDS;
      }
      if (r !== "next") return r;
    } else if (cur.state === "unavailable") {
      return TEMP;
    } else if (cur.state === "unknown") {
      this.d.log?.("session unknown: order 1 does not apply", { why: cur.why });
    }

    if (this.o.ai) {
      if (!inSessionHost(this.env) && this.d.orderTwoAllowed()) {
        const a = agents.find((x) => matchesAgent(x, this.o.ai!));
        if (a) return { kind: "ai", agent: a, by: 2 };
        return this.none("entry_names_other_ai", agents);
      }
      this.d.log?.(
        "--ai not honoured: the process is not started by a known app without sessions",
        {},
      );
      if (multi) return this.none("entry_names_other_ai", agents, session);
    }

    if (!multi) {
      const only = agents[0]!;
      if (this.o.legacyAgent && !matchesAgent(only, this.o.legacyAgent))
        return this.none("entry_names_other_ai", agents, session, notice);
      return {
        kind: "ai",
        agent: only,
        by: 3,
        ...(session ? { session } : {}),
        ...(notice ? { notice } : {}),
        ...(!session && cur.state === "unknown" ? { sessionDoubt: cur.why } : {}),
        ...(!session && cur.state === "unknown" && cur.version
          ? { sessionDoubtVersion: cur.version }
          : {}),
      };
    }

    if (cur.state === "elsewhere" && cur.host === "claude-desktop")
      return this.none("desktop_session", agents);
    if (cur.state === "elsewhere" && cur.host === "codex")
      return this.none("codex_session", agents);
    if (cur.state === "unknown") {
      const why: CannotTellWhy =
        cur.why === "unmeasured_version"
          ? "version"
          : cur.why === "unsupported_app"
            ? "app"
            : cur.why === "nested_session"
              ? "nested"
              : cur.why === "nonconforming"
                ? "format"
                : cur.why === "no_registry" || cur.why === "registry_unreadable"
                  ? "registry"
                  : "process";
      return {
        ...this.none("cannot_tell", agents, undefined, undefined, { why, version: cur.version }),
        sessionDoubt: cur.why,
        ...(cur.version ? { sessionDoubtVersion: cur.version } : {}),
      } as Resolution;
    }
    if (left)
      return this.none("source_left", agents, session, notice, {
        left,
        askStays: forkPointMeasured("claude-code", session?.entry.version),
      });
    return this.none("not_shared", agents, session, notice);
  }

  noticeShown(agent: AgentConfig): void {
    this.d.noticeShown(agent);
  }

  private busySince = new Map<string, number>();
  private busy(
    ai: string,
    agents: AgentConfig[],
    session: SessionRef & { entry: RegistryEntry },
    notice: { agent: AgentConfig; text: string } | undefined,
  ): Resolution {
    const since = this.busySince.get(ai) ?? this.now();
    this.busySince.set(ai, since);
    if (this.now() - since < 30_000) return TEMP_SAVING;
    return this.none("cannot_tell", agents, session, notice, { why: "records" });
  }

  private orderOne(
    agents: AgentConfig[],
    sources: AiSource[],
    session: SessionRef & { entry: RegistryEntry },
    notice: { agent: AgentConfig; text: string } | undefined,
  ): Resolution | "next" {
    const multi = agents.length > 1;
    const k = { host: session.host, sessionId: session.sessionId };
    const claims = sourceClaims(sources, session.host, session.sessionId).filter(
      (c) => c.how !== "pending",
    );
    const named = [...new Set(claims.filter((c) => c.how !== "doubt").map((c) => c.agent))];
    const disagree = claims.some((c) => c.how === "disagree");
    const m = this.d.claims.holder(k);
    const mAgent = m && agents.find((a) => aiKey(a) === m.ai);
    const ai = (a: AgentConfig): Resolution => ({
      kind: "ai",
      agent: a,
      by: 1,
      session,
      ...(notice ? { notice } : {}),
    });
    if (!multi) {
      if (disagree) this.d.log?.("the AI's signed source and its binding record disagree", {});
      if (named.length === 1 && !disagree) {
        if (!m) this.d.claims.adopt(aiKey(named[0]!), k, this.o.hostPid);
        return ai(named[0]!);
      }
      return "next";
    }
    if (named.length > 1 || disagree) {
      this.d.log?.("session claimed by more than one AI, or an AI's records disagree", {});
      return this.none("source_conflict", agents, session, notice);
    }
    if (named.length === 1) {
      const x = named[0]!;
      let stale = false;
      if (m && m.ai !== aiKey(x) && m.state === "confirmed") {
        const other = sources.find((y) => aiKey(y.agent) === m.ai);
        const oe = other ? effectiveSource(other) : undefined;
        if (oe === "busy") return this.busy(m.ai, agents, session, notice);
        if (oe === "doubt")
          return this.none("cannot_tell", agents, session, notice, { why: "records" });
        if (other && oe && typeof oe !== "string" && oe.sessionId === k.sessionId) {
          this.d.log?.("an AI's records name a session the claims give to another AI", {});
          return this.none("source_conflict", agents, session, notice);
        }
        stale = true;
      }
      if (stale) return this.none("source_conflict", agents, session, notice);
      if (!m) {
        const r = this.d.claims.adopt(aiKey(x), k, this.o.hostPid);
        if (!r.ok) return this.none("source_conflict", agents, session, notice);
      }
      return ai(x);
    }
    const doubtful = claims.find((c) => c.how === "doubt");
    if (m?.state === "confirmed" && mAgent) {
      const s = sources.find((x) => x.agent === mAgent);
      const eff = s && effectiveSource(s);
      if (eff === "busy") return this.busy(m.ai, agents, session, notice);
      if (eff === "doubt")
        return this.none("cannot_tell", agents, session, notice, { why: "records" });
    }
    if (doubtful) {
      const s = sources.find((x) => x.agent === doubtful.agent);
      if (s && effectiveSource(s) === "busy")
        return this.busy(aiKey(s.agent), agents, session, notice);
      return this.none("cannot_tell", agents, session, notice, { why: "records" });
    }
    return "next";
  }

  private idRules(entries: RegistryEntry[] | null): HostRules {
    let r = this.probe.rules();
    for (const e of entries ?? []) r = identityRules(r, e.version);
    return r;
  }

  private watchHolders(
    sources: AiSource[],
    current: string,
  ): { left?: AgentConfig; notice?: { agent: AgentConfig; text: string } } {
    let left: AgentConfig | undefined;
    let notice: { agent: AgentConfig; text: string } | undefined;
    const me = this.o.hostPid;
    let scanned: RegistryEntry[] | null | undefined;
    const scan = () => (scanned === undefined ? (scanned = this.probe.scan()) : scanned);
    for (const s of sources) {
      const eff = effectiveSource(s);
      if (!eff || typeof eff === "string") continue;
      const k = { host: eff.host, sessionId: eff.sessionId };
      const m = this.d.claims.holder(k);
      if (!m || m.ai !== aiKey(s.agent) || m.state !== "confirmed") continue;
      if (eff.sessionId === current) {
        if (m.holder_pid !== me) {
          const w = m.holder_pid
            ? watchSource(scan(), m.holder_pid, eff.sessionId, this.idRules(scan()))
            : { state: "left" };
          if (w.state === "left" || w.state === "switched") this.d.claims.setHolder(m.ai, k, me);
        }
      } else if (m.holder_pid === me && !s.pause) {
        const entries = scan();
        const w = watchSource(entries, me, eff.sessionId, this.idRules(entries));
        if (w.state !== "switched") continue;
        const other = entries!.find(
          (e) =>
            e.pid !== me &&
            e.sessionId === eff.sessionId &&
            !e.identityUnverified &&
            !e.nonconforming &&
            wellFormedVersion(e.version) &&
            ownersTerminal(e, this.probe.rules()),
        );
        if (other) {
          this.d.claims.setHolder(m.ai, k, other.pid);
          continue;
        }
        const p: SourcePause = {
          v: 1,
          source: k,
          holder_pid: me,
          now_session_id: current,
          at: new Date(this.now()).toISOString(),
        };
        try {
          this.d.pause(s.agent, p);
          s.pause = p;
        } catch (e) {
          this.d.log?.("could not record the pause", { error: String(e) });
        }
      }
      const p = s.pause;
      if (p && p.holder_pid === me && p.source.sessionId !== current) {
        left ??= s.agent;
        if (!p.notice_shown && !notice) {
          const version = scan()?.find((e) => e.pid === me)?.version;
          const askStays = forkPointMeasured("claude-code", version);
          notice = { agent: s.agent, text: switchSentence(s.agent, askStays) };
        }
      }
    }
    return { left, notice };
  }

  private none(
    reason: NoAiReason,
    agents: AgentConfig[],
    session?: SessionRef & { entry: RegistryEntry },
    notice?: { agent: AgentConfig; text: string },
    extra: { left?: AgentConfig; askStays?: boolean; why?: CannotTellWhy; version?: string } = {},
  ): Resolution {
    return {
      kind: "none",
      reason,
      message: noAiMessage(reason, agents, extra),
      agents,
      ...(session ? { session } : {}),
      ...(notice && reason !== "source_left" ? { notice } : {}),
    };
  }
}

const APP_BUNDLES = [
  "Claude",
  "Cursor",
  "Zed",
  "Windsurf",
  "Visual Studio Code",
  "Visual Studio Code - Insiders",
  "LM Studio",
  "Warp",
  "Raycast",
  "Jan",
  "Cherry Studio",
  "ChatGPT",
  "Msty",
  "Chatbox",
  "Perplexity",
];
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const SESSIONLESS_APPS: ReadonlyArray<RegExp> = APP_BUNDLES.map(
  (n) => new RegExp(`^(/Users/[^/]+)?/Applications/${esc(n)}\\.app/Contents/`),
);
export const isAppMainExecutable = (command: string): boolean =>
  APP_BUNDLES.some((n) =>
    new RegExp(
      `^(/Users/[^/]+)?/Applications/${esc(n)}\\.app/Contents/MacOS/${esc(n)}(\\s|$)`,
    ).test(command),
  );

export interface CallSession {
  session?: SessionRef & { entry: RegistryEntry };
  sources?: () => AiSource[];
  claude?: boolean;
  doubt?: string;
  doubtVersion?: string;
  desktop?: boolean;
  claims?: import("./session-claims.js").SessionClaims;
  env?: NodeJS.ProcessEnv;
  recheck?: () => Promise<void>;
}
export const callSession = new AsyncLocalStorage<CallSession>();
