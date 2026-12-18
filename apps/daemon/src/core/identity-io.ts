// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { formatBaobooId } from "@baoboo/protocol";
import { localError } from "../api/errors.js";
import { buildAgentContext, type AgentContext } from "./agent-context.js";
import { ConfigStore, type AgentConfig } from "./config.js";
import { ancestorsOf, agentHostName, readProcessTable, type ProcRow } from "./agent-host.js";
import {
  executablePaths,
  isClaudeExecutable,
  processInfo,
  startedInsideClaude,
  type ProcInfo,
} from "./proc.js";
import { claudeConfigDir } from "./host-config.js";
import type { Logger } from "./logger.js";
import { claimsFor, type SessionClaims } from "./session-claims.js";
import { BindStore } from "../session-bind/bind-store.js";
import type { GrantStore } from "../session-bind/grants-store.js";
import { HostRulesStore } from "../session-bind/host-rules.js";
import { writeToInbox } from "../session-bind/relay.js";
import {
  IdentityResolver,
  SESSIONLESS_APPS,
  isAppMainExecutable,
  SessionProbe,
  callSession,
  fsRegistryReader,
  readPause,
  writePause,
  clearPause,
  effectiveSource,
  type AiSource,
  type ResolverDeps,
  type Resolution,
  type SessionRef,
  type SourcePause,
  type SessionProbeDeps,
} from "./identity.js";

export async function withRetry<T>(f: () => T, tries = 4, gapMs = 30): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return f();
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await new Promise((r) => setTimeout(r, gapMs));
    }
  }
}

export class ContextPool {
  private readonly open = new Map<string, AgentContext>();
  constructor(
    readonly home: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly logName = "mcp",
  ) {}

  agents(): AgentConfig[] {
    return this.keepOnly(new ConfigStore(this.home).load().agents);
  }
  async agentsSettled(): Promise<AgentConfig[]> {
    return this.keepOnly(await withRetry(() => new ConfigStore(this.home).load().agents));
  }
  private keepOnly(rows: AgentConfig[]): AgentConfig[] {
    const keep = new Set(rows.map((a) => a.device_id));
    for (const [id, ctx] of this.open)
      if (!keep.has(id)) {
        ctx.close();
        this.open.delete(id);
      }
    return rows;
  }

  get(agent: AgentConfig): AgentContext {
    let c = this.open.get(agent.device_id);
    if (!c) {
      c = buildAgentContext(this.home, agent, {
        logName: this.logName,
        stderr: false,
        env: this.env,
      });
      guardWrites(c);
      this.open.set(agent.device_id, c);
    }
    return c;
  }

  closeAll(): void {
    for (const c of this.open.values()) c.close();
    this.open.clear();
  }
}

function guardWrites(c: AgentContext): void {
  const api = c.api as unknown as { request: (...a: unknown[]) => Promise<unknown> };
  const orig = api.request.bind(api);
  api.request = async (...a: unknown[]) => {
    const cs = callSession.getStore();
    if (cs?.recheck && a[0] !== "GET" && !String(a[1]).startsWith("/v1/agents/token"))
      await cs.recheck();
    return orig(...a);
  };
}

const isLapsed = (expiresAt: string | undefined, now: number): boolean => {
  const t = expiresAt ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(t) && t <= now;
};

export function readSignedSource(ctx: AgentContext): AiSource["signed"] {
  const gs = ctx.runtime.grantStore;
  if (!gs) return undefined;
  const take = (v: ReturnType<GrantStore["read"]>): AiSource["signed"] | "again" => {
    if (v.state === "missing") return undefined;
    if (v.state === "ok" && v.document) {
      if (v.effective?.stopped) return null;
      const s = v.document.source;
      return s ? { host: s.host, sessionId: s.native_session_id } : null;
    }
    return "again";
  };
  const first = take(gs.read());
  if (first !== "again") {
    atRest.delete(gs);
    return first;
  }
  const stamp = grantFilesStamp(gs.dir);
  const known = atRest.get(gs);
  if (known && known === stamp) return "doubt";
  try {
    const second = gs.checkNow(() => gs.withLock(() => take(gs.read())));
    if (second === "busy") return "busy";
    if (second === "again") {
      atRest.set(gs, grantFilesStamp(gs.dir));
      return "doubt";
    }
    return second;
  } catch {
    return "busy";
  }
}

const atRest = new WeakMap<GrantStore, string>();
function grantFilesStamp(dir: string): string {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => !n.includes(".lock") && n !== "lock")
      .sort()
      .map((n) => {
        const st = fs.statSync(path.join(dir, n));
        return `${n}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
      })
      .join("|");
  } catch {
    return `unreadable:${Date.now()}`;
  }
}

export function readAiSource(ctx: AgentContext, now = Date.now()): AiSource {
  const bs = new BindStore(ctx.store);
  const b = bs.getBinding();
  const p = bs.getPending();
  const signed = readSignedSource(ctx);
  const src: AiSource = {
    agent: ctx.agent,
    signed,
    ...(b?.confirmed
      ? {
          binding: {
            host: b.host,
            sessionId: b.nativeSessionId,
            ...(b.stopped ? { stopped: b.stopped } : {}),
          },
        }
      : {}),
    ...(p && !isLapsed(p.expiresAt, now)
      ? { pending: { host: p.host, sessionId: p.nativeSessionId } }
      : {}),
  };
  const pause = readPause(ctx.dir);
  const eff = effectiveSource(src);
  if (eff && typeof eff !== "string") {
    if (pause === "bad")
      src.pause = { v: 1, source: eff, holder_pid: 0, now_session_id: "", at: "" };
    else if (pause && eff.sessionId === pause.source.sessionId) src.pause = pause;
  }
  return src;
}

export function pauseAi(ctx: AgentContext, p: SourcePause): SourcePause {
  const bs = new BindStore(ctx.store);
  const b = bs.getBinding();
  const stop = !!b?.confirmed && !b.stopped && b.nativeSessionId === p.source.sessionId;
  const out: SourcePause = stop ? { ...p, binding_stopped_at: p.at } : p;
  writePause(ctx.dir, out);
  if (stop) bs.setBinding({ ...b!, stopped: { at: p.at } });
  ctx.log.warn("AI paused: its owner switched conversations", {
    ai: formatBaobooId(ctx.agent.handle),
    source: p.source.sessionId,
    now: p.now_session_id,
  });
  return out;
}

export function keepSharing(ctx: AgentContext): "lifted" | "kept_stop" | "none" {
  const p = readPause(ctx.dir);
  if (!p) return "none";
  const bs = new BindStore(ctx.store);
  const b = bs.getBinding();
  let r: "lifted" | "kept_stop" = "lifted";
  if (p !== "bad" && p.binding_stopped_at && b?.stopped?.at === p.binding_stopped_at) {
    const { stopped: _stopped, ...rest } = b;
    void _stopped;
    bs.setBinding(rest);
  } else if (b?.stopped) r = "kept_stop";
  clearPause(ctx.dir);
  return r;
}

export function markNoticeShown(ctx: AgentContext): void {
  const p = readPause(ctx.dir);
  if (p && p !== "bad" && !p.notice_shown) writePause(ctx.dir, { ...p, notice_shown: true });
}

const APP_NAMES = new Set(["Claude", "Cursor", "Windsurf", "VS Code", "Zed"]);
const MORE_AI_HOSTS = new Set([
  "agy",
  "antigravity",
  "kimi",
  "zcode",
  "qwen-code",
  "trae",
  "junie",
]);
const programName = (command: string): string => {
  const words = command.split(/\s+/).filter(Boolean);
  const base = (w: string | undefined) =>
    (w ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .pop()!
      .replace(/\.(exe|cmd|js|mjs|cjs)$/i, "")
      .toLowerCase();
  const first = base(words[0]);
  if (["node", "bun", "deno", "npx", "tsx"].includes(first))
    return base(words.slice(1).find((w) => !w.startsWith("-")));
  return first;
};

export function sessionlessAppParent(
  pid: number = process.pid,
  table: ProcRow[] | undefined = readProcessTable(),
  exes: (pids: number[]) => Map<number, string> = (pids) => executablePaths(pids),
): boolean {
  if (!table) return false;
  const self = table.find((r) => r.pid === pid);
  if (!self || self.ppid <= 1) return false;
  const up = ancestorsOf(pid, table);
  if (up.length === 0 || up[0]!.pid !== self.ppid) return false;
  const exe = exes(up.map((r) => r.pid));
  const isAiHost = (text: string): boolean => {
    const n = agentHostName(text);
    return (!!n && !APP_NAMES.has(n)) || MORE_AI_HOSTS.has(programName(text));
  };
  const aiHost = up.some((r) => isAiHost(r.command) || isAiHost(exe.get(r.pid) ?? ""));
  if (aiHost) return false;
  const parent = up[0]!;
  const parentExe = exe.get(parent.pid);
  if (!parentExe || !SESSIONLESS_APPS.some((re) => re.test(parentExe))) return false;
  if (parent.ppid <= 1 && !isAppMainExecutable(parentExe)) return false;
  return true;
}

const PLAIN_TERMINALS: ReadonlyArray<RegExp> = [
  "Terminal",
  "iTerm",
  "iTerm2",
  "Ghostty",
  "WezTerm",
  "Alacritty",
  "kitty",
  "Hyper",
].map(
  (n) =>
    new RegExp(
      `^(/Users/[^/]+)?/(System/)?Applications/(Utilities/)?${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.app/Contents/MacOS/[^/]+$`,
      "i",
    ),
);

export type KernelOrigin =
  | { ok: true; terminal: string }
  | { ok: false; why: "unreadable" | "detached" | "ai_host" | "not_a_terminal" };

export function kernelTerminalOrigin(
  pid: number = process.pid,
  table: ProcRow[] | undefined = readProcessTable(),
  exes: (pids: number[]) => Map<number, string> = (pids) => executablePaths(pids),
): KernelOrigin {
  if (!table) return { ok: false, why: "unreadable" };
  const self = table.find((r) => r.pid === pid);
  if (!self) return { ok: false, why: "unreadable" };
  if (self.ppid <= 1) return { ok: false, why: "detached" };
  const up = ancestorsOf(pid, table).filter((r) => r.pid > 1);
  if (up.length === 0 || up[0]!.pid !== self.ppid) return { ok: false, why: "unreadable" };
  const exe = exes(up.map((r) => r.pid));
  for (const r of up) {
    const k = exe.get(r.pid);
    if (!k) return { ok: false, why: "unreadable" };
    const n = agentHostName(k);
    if ((!!n && !APP_NAMES.has(n)) || MORE_AI_HOSTS.has(programName(k)) || isClaudeExecutable(k))
      return { ok: false, why: "ai_host" };
  }
  const top = up[up.length - 1]!;
  const topExe = exe.get(top.pid)!;
  if (top.ppid > 1) return { ok: false, why: "unreadable" };
  if (!PLAIN_TERMINALS.some((re) => re.test(topExe))) return { ok: false, why: "not_a_terminal" };
  if (up.some((r) => SESSIONLESS_APPS.some((re) => re.test(exe.get(r.pid) ?? ""))))
    return { ok: false, why: "ai_host" };
  return { ok: true, terminal: topExe };
}

export function toolProcessResolver(o: {
  pool: ContextPool;
  env: NodeJS.ProcessEnv;
  ai?: string;
  legacyAgent?: string;
  ppid?: number;
  log?: Logger;
  claudeDir?: string;
  proc?: (pid: number) => ProcInfo;
  orderTwoAllowed?: () => boolean;
  probe?: Partial<SessionProbeDeps>;
  claims?: SessionClaims;
}): IdentityResolver {
  const hostPid = o.ppid ?? process.ppid;
  const started = { ...o.env };
  const claims =
    o.claims ?? claimsFor(o.pool.home, { claudeDir: o.claudeDir ?? claudeConfigDir(o.env) });
  let allowed: boolean | undefined;
  const deps: ResolverDeps = {
    agents: () => o.pool.agentsSettled(),
    source: (a) => readAiSource(o.pool.get(a)),
    orderTwoAllowed: () => (allowed ??= (o.orderTwoAllowed ?? (() => sessionlessAppParent()))()),
    claims,
    pause: (a, p) => void pauseAi(o.pool.get(a), p),
    noticeShown: (a) => markNoticeShown(o.pool.get(a)),
    log: (m, d) => o.log?.info(m, d),
  };
  const probe = new SessionProbe(
    {
      reader: fsRegistryReader(o.claudeDir ?? claudeConfigDir(o.env)),
      proc: o.proc ?? ((pid) => processInfo(pid)),
      rules: () => new HostRulesStore(o.pool.home).current(new Date()),
      ...(o.proc ? {} : { startedInsideClaude: (pid: number) => startedInsideClaude(pid) }),
      ...o.probe,
    },
    started,
    hostPid,
  );
  return new IdentityResolver(
    deps,
    probe,
    { ai: o.ai, legacyAgent: o.legacyAgent, hostPid },
    started,
  );
}

export function sessionEnvSync(env: NodeJS.ProcessEnv): (r: Resolution) => void {
  if (!env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop")
    return () => undefined;
  return (r) => {
    if (r.kind === "temporary") return;
    if (r.kind === "ai" && r.sessionDoubt === "unmeasured_version") return;
    const sid = r.session?.sessionId;
    if (sid) env.CLAUDE_CODE_SESSION_ID = sid;
    else delete env.CLAUDE_CODE_SESSION_ID;
  };
}

export const identityChanged = (label: string) =>
  localError(
    "identity_changed",
    `Not sent: this conversation stopped being ${label} while the call ran (its sharing changed). Ask which AI this conversation is, then try again.`,
    true,
  );

export class IdentityRelay {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private lastBeat = 0;

  constructor(
    private readonly resolver: Pick<IdentityResolver, "resolve">,
    private readonly pool: Pick<ContextPool, "get" | "agents">,
    private readonly env: NodeJS.ProcessEnv,
    private readonly o: {
      pollMs?: number;
      beatMs?: number;
      log?: Logger;
      write?: typeof writeToInbox;
    } = {},
  ) {}

  start(): void {
    if (this.timer || !this.env.CLAUDE_CODE_SESSION_ID) return;
    this.timer = setInterval(() => void this.pump(), this.o.pollMs ?? 150);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private anyPending(): boolean {
    for (const a of this.pool.agents()) {
      const db = this.pool.get(a).store.db;
      new BindStore(this.pool.get(a).store);
      const r = db.prepare("SELECT 1 AS x FROM bind_relay WHERE state = 'pending' LIMIT 1").get();
      if (r) return true;
    }
    return false;
  }

  async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const beatDue = Date.now() - this.lastBeat >= (this.o.beatMs ?? 1000);
      if (!beatDue && !this.anyPending()) return;
      const r = await this.resolver.resolve();
      if (r.kind !== "ai" || (r.by !== 1 && r.by !== 3)) return;
      let sid: string;
      let socket: string | undefined;
      if (r.session) {
        sid = r.session.sessionId;
        socket = r.session.entry.messagingSocketPath;
      } else if (
        r.by === 3 &&
        this.env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop" &&
        this.env.CLAUDE_CODE_SESSION_ID
      ) {
        sid = this.env.CLAUDE_CODE_SESSION_ID;
        socket = this.env.CLAUDE_CODE_MESSAGING_SOCKET;
      } else return;
      const bs = new BindStore(this.pool.get(r.agent).store);
      if (beatDue) {
        this.lastBeat = Date.now();
        bs.relayBeat(sid);
      }
      if (!socket) return;
      for (const m of bs.relayPending(sid)) {
        if (!bs.relayClaim(m.id)) continue;
        try {
          await (this.o.write ?? writeToInbox)(
            socket,
            this.env.CLAUDE_CODE_MESSAGING_TOKEN,
            m.text,
          );
          bs.relayMark(m.id, "written");
        } catch (e) {
          bs.relayMark(m.id, "failed", e instanceof Error ? e.message : String(e));
          this.o.log?.warn("relay could not write", {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    } catch {
    } finally {
      this.busy = false;
    }
  }
}

export type { SessionRef };
