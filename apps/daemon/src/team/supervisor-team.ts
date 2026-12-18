// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import path from "node:path";
import { formatBaobooId } from "@baoboo/protocol";
import { claudeProgram, cliFor, type AgentConfig } from "../core/config.js";
import { testOnlyEnv } from "../core/buildflags.js";
import fs from "node:fs";
import { ContextPool, toolProcessResolver } from "../core/identity-io.js";
import { SessionProbe } from "../core/identity.js";
import { fsRegistryReader } from "../session-bind/presence.js";
import { HostRulesStore } from "../session-bind/host-rules.js";
import { parseJsonl, transcriptPath, type TranscriptRecord } from "../session-bind/transcript.js";
import { processInfo } from "../core/proc.js";
import type { RunnerConn } from "../core/runner-sock.js";
import { isAdapterAgent } from "../adapters/select.js";
import { defaultClaudeDir } from "../session-bind/claude-host.js";
import { grantStoreFor } from "../session-bind/grants-store.js";
import { anchorRoot } from "../session-bind/roster-anchor.js";
import { ClaudeHostFacts } from "../tasks/host-facts.js";
import { RELAY_ALIVE_MS } from "../session-bind/relay.js";
import { BindStore } from "../session-bind/bind-store.js";
import {
  TeamCoordinator,
  type SessionAsker,
  type TeamLine,
  type TeamStorePort,
} from "./coordinator.js";
import type { ToEngine } from "./ipc.js";
import { TeamLedger } from "./ledger.js";
import { SessionLineage, startedFrom, type Cleanliness } from "./lineage.js";
import {
  isOurToolProcess,
  parentOf,
  realProgramIdentity,
  startOf,
  type ProgramIdentity,
} from "./peer.js";
import {
  checkLocalSender,
  checkRegistration,
  type HostSession,
  type Registration,
  type SenderCheckDeps,
} from "./sender-check.js";
import { refusalText } from "./text.js";

export const TEAM_NOTE_PREFIX = "team-note-";

export function teamHostRun(
  a: AgentConfig,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): "fork" | "headless" | "none" {
  if (testOnlyEnv(env, "BAOBOO_TEST_TEAM_HOST_RUN") === "fork") return "fork";
  if (platform !== "darwin") return "none";
  if (a.app || isAdapterAgent(a) || cliFor(a) !== "claude") return "none";
  return "fork";
}

export interface SupervisorTeamOptions {
  home: string;
  env: NodeJS.ProcessEnv;
  out: (l: string) => void;
  agents(): AgentConfig[];
  engineSend(agent: AgentConfig, m: ToEngine): boolean;
  ownPids(): number[];
  platform?: NodeJS.Platform;
  pool?: ContextPool;
  ledger?: TeamLedger;
  lineage?: SessionLineage;
  senderDeps?: Partial<SenderCheckDeps>;
  hostSession?: (hostPid: number) => Promise<{ sessionId: string; cwd?: string } | undefined>;
  argvOf?: (pid: number) => string[] | undefined;
  identity?: ProgramIdentity;
  now?: () => number;
}

interface Watched {
  reg: Registration;
  seen: Set<string>;
}

export class SupervisorTeam {
  readonly coordinator: TeamCoordinator;
  private readonly pool: ContextPool;
  private readonly ledger: TeamLedger;
  private readonly lineage: SessionLineage;
  private readonly watched = new Map<RunnerConn, Watched>();
  private readonly identity: ProgramIdentity;
  private readonly platform: NodeJS.Platform;
  private readonly claudeDir: string;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly o: SupervisorTeamOptions) {
    this.platform = o.platform ?? process.platform;
    this.pool = o.pool ?? new ContextPool(o.home, o.env, "runner");
    this.claudeDir = defaultClaudeDir(o.env);
    this.ledger =
      o.ledger ??
      new TeamLedger(path.join(o.home, "team", "ledger.db"), ledgerMarkFile(o.home, o.env), {
        witnesses: () => o.agents().map((a) => this.pool.get(a).store.db),
      });
    this.lineage = o.lineage ?? new SessionLineage(lineageFile(o.home, o.env));
    this.identity = o.identity ?? realProgramIdentity();
    const stores = new Map<string, TeamStorePort>();
    this.coordinator = new TeamCoordinator({
      agents: () => o.agents(),
      store: (a) => {
        try {
          let s = stores.get(a.device_id);
          if (!s) {
            s = grantStoreFor(this.pool.get(a));
            stores.set(a.device_id, s);
          }
          return s;
        } catch {
          return undefined;
        }
      },
      ownerOf: (a) => {
        try {
          const v = grantStoreFor(this.pool.get(a)).read();
          return v.state === "ok" ? v.document?.owner_id : undefined;
        } catch {
          return undefined;
        }
      },
      hostRun: (a) => teamHostRun(a, this.platform, o.env),
      engineSend: (a, m) => o.engineSend(a, m),
      ledger: this.ledger,
      notes: { trySend: (asker, text) => this.sendNote(asker, text) },
      display: (l) => this.display(l),
      ...(o.now ? { now: o.now } : {}),
    });
  }

  start(): void {
    this.timer ??= setInterval(() => {
      this.coordinator.tick();
      void this.watchHosts();
    }, 1000);
    this.timer.unref();
  }

  closed(conn: RunnerConn): void {
    this.watched.delete(conn);
  }

  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.coordinator.close();
    this.ledger.close();
    this.lineage.close();
    this.pool.closeAll();
  }

  async request(
    cmd: "team_register" | "team_taint" | "team_handover" | "team_result",
    args: unknown,
    conn: RunnerConn,
  ): Promise<unknown> {
    const deps = this.senderDeps(conn);
    if (cmd === "team_register") {
      const r = await checkRegistration(deps);
      if (!r.ok) return { ok: false, reason: r.reason, message: refusalText(r.reason) };
      conn.team = r.reg;
      this.watched.set(conn, { reg: r.reg, seen: new Set() });
      await this.watchHost(conn);
      return { ok: true, secret: r.reg.secret };
    }
    const { secret, ...rest } = (args && typeof args === "object" ? args : {}) as Record<
      string,
      unknown
    >;
    if (cmd === "team_taint") {
      const reg = conn.team;
      if (!reg || typeof secret !== "string" || secret !== reg.secret) return { ok: false };
      const s = await this.hostSession(reg.hostPid);
      if (s) this.lineage.taint(s.sessionId, "others_text");
      return { ok: true };
    }
    const who = await checkLocalSender(deps, conn.team, secret);
    if (!who.ok) return { ok: false, reason: who.reason, message: refusalText(who.reason) };
    const asker: SessionAsker = {
      agent: who.agent,
      sessionId: who.sessionId,
      hostPid: who.hostPid,
      hostStartMs: who.hostStartMs,
      ...(who.cwd ? { cwd: who.cwd } : {}),
    };
    if (cmd === "team_handover") return this.coordinator.handoverFromSession(asker, rest);
    return this.coordinator.resultForSession(asker, rest);
  }

  private async watchHosts(): Promise<void> {
    for (const conn of [...this.watched.keys()]) await this.watchHost(conn).catch(() => undefined);
  }

  private async watchHost(conn: RunnerConn): Promise<void> {
    const w = this.watched.get(conn);
    if (!w) return;
    const s = await this.hostSession(w.reg.hostPid);
    if (!s || w.seen.has(s.sessionId)) return;
    const first = w.seen.size === 0;
    w.seen.add(s.sessionId);
    const records = this.transcript(s.sessionId, s.cwd);
    const history =
      records === null || records.some((r) => r.type === "user" || r.type === "assistant");
    const from = first
      ? startedFrom((this.o.argvOf ?? this.identity.argv)(w.reg.hostPid))
      : undefined;
    this.lineage.observe(s.sessionId, {
      transcriptExists: history,
      ...(from !== undefined ? { from } : {}),
    });
  }

  private async hostSession(
    hostPid: number,
  ): Promise<{ sessionId: string; cwd?: string } | undefined> {
    if (this.o.hostSession) return this.o.hostSession(hostPid);
    const probe = new SessionProbe(
      {
        reader: fsRegistryReader(this.claudeDir),
        proc: (pid) => processInfo(pid),
        rules: () => new HostRulesStore(this.o.home).current(new Date()),
      },
      { CLAUDE_CODE_SESSION_ID: "from-registry" },
      hostPid,
      false,
    );
    const c = await probe.current();
    return c.state === "ok"
      ? { sessionId: c.sessionId, ...(c.entry.cwd ? { cwd: c.entry.cwd } : {}) }
      : undefined;
  }

  private transcript(sessionId: string, cwd: string | undefined): TranscriptRecord[] | null {
    const f = transcriptPath(this.claudeDir, cwd, sessionId);
    if (!f) return [];
    try {
      return parseJsonl(fs.readFileSync(f, "utf8"));
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
    }
  }

  private sessionClean(q: { sessionId: string; cwd?: string }): Cleanliness {
    if (!this.scanTaints()) return { clean: false, why: "cannot_read" };
    return this.lineage.state(q.sessionId, this.transcript(q.sessionId, q.cwd));
  }

  private scanTaints(): boolean {
    try {
      for (const a of this.o.agents()) {
        const ctx = this.pool.get(a);
        new BindStore(ctx.store);
        const db = ctx.store.db;
        const rows = [
          ...(db.prepare("SELECT DISTINCT session_id AS s FROM bind_delivery").all() as Array<{
            s: string;
          }>),
          ...(db
            .prepare("SELECT DISTINCT session_id AS s FROM bind_relay WHERE id NOT LIKE ?")
            .all(`${TEAM_NOTE_PREFIX}%`) as Array<{ s: string }>),
        ];
        const has = db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'team_session_taint'",
          )
          .get();
        if (has)
          rows.push(
            ...(db
              .prepare("SELECT DISTINCT session_id AS s FROM team_session_taint")
              .all() as Array<{ s: string }>),
          );
        for (const r of rows) this.lineage.taint(r.s, "others_text");
        const cd = this.codriveOn(a);
        if (cd === "cannot_tell") return false;
        if (cd) {
          const src = grantStoreFor(ctx).read().document?.source?.native_session_id;
          if (src) this.lineage.taint(src, "codrive");
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  fromEngine(a: AgentConfig, m: unknown): void {
    this.coordinator.fromEngine(a, m);
  }

  engineGone(a: AgentConfig): void {
    this.coordinator.engineGone(a);
  }

  private senderDeps(conn: RunnerConn): SenderCheckDeps {
    const d = this.o.senderDeps ?? {};
    return {
      peerPid: d.peerPid ?? (() => conn.peerPid?.()),
      startOf: d.startOf ?? ((p) => startOf(p)),
      parentOf: d.parentOf ?? ((p) => parentOf(p)),
      ownPids: d.ownPids ?? (() => this.o.ownPids()),
      isOurToolProcess: d.isOurToolProcess ?? ((p) => isOurToolProcess(p, this.identity)),
      resolveHost: d.resolveHost ?? ((pid) => this.resolveHost(pid)),
      sessionClean: d.sessionClean ?? ((q) => this.sessionClean(q)),
      codriveOn: d.codriveOn ?? ((a) => this.codriveOn(a)),
    };
  }

  private async resolveHost(hostPid: number): Promise<HostSession> {
    const r = await toolProcessResolver({
      pool: this.pool,
      env: { CLAUDE_CODE_SESSION_ID: "from-registry" },
      ppid: hostPid,
      claudeDir: this.claudeDir,
    }).resolve();
    if (r.kind === "temporary") return { kind: "temporary" };
    if (r.kind !== "ai" || r.by !== 1 || !r.session) return { kind: "none" };
    const start = processInfo(hostPid).startEpochMs;
    if (start === undefined) return { kind: "temporary" };
    return {
      kind: "ai",
      agent: r.agent,
      sessionId: r.session.sessionId,
      hostStartMs: start,
      ...(r.session.entry.cwd ? { cwd: r.session.entry.cwd } : {}),
    };
  }

  private codriveOn(a: AgentConfig): boolean | "cannot_tell" {
    try {
      const v = grantStoreFor(this.pool.get(a)).read();
      if (v.state === "missing") return false;
      if (v.state !== "ok" || !v.effective) return "cannot_tell";
      if (v.effective.stopped) return false;
      const now = Date.now();
      return v.effective.grants.some(
        (g) => g.level === "codrive" && !(g.expires_at && Date.parse(g.expires_at) <= now),
      );
    } catch {
      return "cannot_tell";
    }
  }

  private async sendNote(asker: SessionAsker, text: string): Promise<"sent" | "later" | "never"> {
    let ctx;
    try {
      ctx = this.pool.get(asker.agent);
    } catch {
      return "later";
    }
    const bs = new BindStore(ctx.store);
    if (!bs.relayAlive(asker.sessionId, RELAY_ALIVE_MS)) return "later";
    const facts = new ClaudeHostFacts({
      claudeDir: this.claudeDir,
      claudeBin: claudeProgram(asker.agent, process.env),
      dataDir: ctx.dir,
      env: this.o.env,
    });
    const p = await facts.presence(asker.sessionId, asker.cwd);
    if (p.state !== "open" || p.activity !== "idle") return "later";
    if (bs.openFor(asker.sessionId)) return "later";
    bs.relayPut(`${TEAM_NOTE_PREFIX}${crypto.randomUUID()}`, asker.sessionId, text);
    return "sent";
  }

  private display(l: TeamLine): void {
    this.o.out(`My team · ${formatBaobooId(l.ai)}: ${l.text}`);
  }
}

export function ledgerMarkFile(home: string, env: NodeJS.ProcessEnv): string | undefined {
  const root = anchorRoot({ env });
  if (!root) return undefined;
  const id = crypto.createHash("sha256").update(path.resolve(home)).digest("hex").slice(0, 16);
  return path.join(root, "team-ledger", `${id}.mark`);
}

export function lineageFile(home: string, env: NodeJS.ProcessEnv): string | undefined {
  const root = anchorRoot({ env });
  if (!root) return undefined;
  const id = crypto.createHash("sha256").update(path.resolve(home)).digest("hex").slice(0, 16);
  return path.join(root, "team-lineage", `${id}.db`);
}
