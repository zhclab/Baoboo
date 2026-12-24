// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "./host-spawn.js";
import { selfEntry } from "./buildflags.js";

type ChildProcess = ReturnType<typeof spawn>;
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { formatBaobooId } from "@baoboo/protocol";
import {
  agentHost,
  ConfigError,
  ConfigStore,
  desiredOf,
  type AgentConfig,
  type Config,
} from "./config.js";
import { adapterProblem, adapterSettings } from "../adapters/select.js";
import {
  LockBusyError,
  LockUnsupportedError,
  acquireLock,
  holderLabel,
  readLock,
  withFileLock,
  type LockInfo,
} from "./lock.js";
import {
  RunnerError,
  RunnerServer,
  clearNoSocket,
  writeNoSocket,
  type RunnerConn,
} from "./runner-sock.js";
import { finalRevokeLine, flushPendingRevokes } from "./pending-revokes.js";
import { finishInterrupted, stillThereLine } from "./interrupted.js";
import { TEAM_FOR_RELEASE, TEAM_NOT_AVAILABLE, TEAM_OFF_CODE } from "../team/release-switch.js";
import { SupervisorTeam } from "../team/supervisor-team.js";
import { isTeamMessage, type ToEngine } from "../team/ipc.js";
import { migrateBeforeEngines, registeredSteps, type BeforeEngines } from "./migrate/runner.js";
import { cleanUpBackups, migrateAddedAi } from "./migrate/steps/index.js";
import { sweepStaleSpools } from "../mcp/transfer.js";
import { REPLACED_OWNER_LINE } from "./replaced.js";
import { refreshClaudeBin } from "../commands/claude-bin.js";

export const ENGINE_EXIT = {
  drained: 0,
  held: 3,
  ended: 4,
  unsupported: 5,
  notFound: 6,
  tooOld: 7,
  upgradeRequired: 8,
  refused: 9,
  unusable: 10,
  replaced: 11,
  accountDeleted: 12,
} as const;

export const RESTART_EXIT = 75;
export const UPDATE_DRAIN_MS = 25 * 60_000;

export type Actual =
  "online" | "connecting" | "offline" | "paused" | "stopped" | "failed" | "removed";

export interface AiStateFile {
  desired: "running" | "stopped";
  actual: Actual;
  reason?: string;
  detail?: string;
  since: string;
  host: string;
  host_version?: string;
  engine_pid?: number;
  supervisor_pid: number;
}

export interface AiStatus extends AiStateFile {
  handle: string;
  actor_id: string;
  device_id: string;
  busy: number;
  restarts: number;
  finishing?: "stop" | "restart" | "pause" | "remove";
  working?: number;
  retry_at?: string;
  held_old?: true;
  window_open?: "roster" | "approval";
}

export interface RunnerStatus {
  proto: number;
  version: string;
  pid: number;
  since: string;
  started_by: "run" | "service" | "desktop";
  service: boolean;
  stopping: false | "stop" | "restart";
  paused: boolean;
  ais: AiStatus[];
}

export type EngineChild = Pick<ChildProcess, "pid" | "send" | "kill" | "on" | "connected">;

export interface SupervisorOptions {
  home: string;
  version: string;
  startedBy: RunnerStatus["started_by"];
  service?: boolean;
  onFirstOnline?: () => void;
  onTooOld?: () => void;
  onEngineCrash?: () => void;
  out?: (l: string) => void;
  env?: NodeJS.ProcessEnv;
  spawnEngine?: (agent: AgentConfig) => EngineChild;
  reconcileMs?: number;
  filesMs?: number;
  heldRetryMs?: number;
  backoffMs?: number[];
  stableMs?: number;
  killGraceMs?: number;
  socket?: boolean;
  sockPath?: string;
  sockBases?: string[];
  pendingRevokeMs?: number;
  pendingRevokeFetch?: typeof fetch;
  team?: (deps: {
    agents(): AgentConfig[];
    engineSend(a: AgentConfig, m: ToEngine): boolean;
    ownPids(): number[];
  }) => SupervisorTeam;
  beforeEngines?: BeforeEngines;
  onAddedAi?: (agent: AgentConfig) => Promise<unknown>;
}

const BACKOFF = [1000, 2000, 5000, 15_000, 30_000, 60_000, 120_000, 300_000];
const PAUSED_FILE = "desktop-paused";
export const PAUSE_DRAIN_MS = 20_000;

interface Slot {
  agent: AgentConfig;
  key: string;
  child?: EngineChild;
  pid?: number;
  startedAt?: number;
  actual: Actual;
  reason?: string;
  detail?: string;
  since: string;
  desired: "running" | "stopped";
  busy: number;
  failures: number;
  restarts: number;
  boundMs?: number;
  working?: number;
  ending?: "stop" | "restart" | "pause" | "remove";
  timer?: NodeJS.Timeout;
  retryAt?: number;
  killTimer?: NodeJS.Timeout;
  endedKey?: string;
  heldChecks?: number;
  heldOld?: boolean;
  window?: "roster" | "approval";
  windows?: { roster: number; approval: number };
  added?: "pending" | "running";
}

export const hostOf = (a: AgentConfig): string => agentHost(a);

export const stateFile = (home: string, deviceId: string): string =>
  path.join(home, "agents", deviceId, "state.json");

export function readStateFile(home: string, deviceId: string): AiStateFile | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(home, deviceId), "utf8")) as AiStateFile;
    return j && typeof j.actual === "string" ? j : undefined;
  } catch {
    return undefined;
  }
}

export function defaultEngineSpawner(o: {
  home: string;
  env: NodeJS.ProcessEnv;
}): (agent: AgentConfig) => EngineChild {
  const entry = selfEntry(o.env);
  if (!entry)
    throw new Error(
      "Baoboo can't find its own program files. Open heybaoboo.com and follow the install steps for your computer, then run this again.",
    );
  return (agent) =>
    spawn(process.execPath, [...process.execArgv, entry, "run", "--agent", agent.actor_id], {
      env: { ...o.env, BAOBOO_HOME: o.home, BAOBOO_ENGINE: "1", BAOBOO_NO_UPDATE_CHECK: "1" },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      detached: true,
    });
}

export type StartResult =
  { ok: true; supervisor: Supervisor } | { ok: false; holder: LockInfo | undefined };

export async function startSupervisor(o: SupervisorOptions): Promise<StartResult> {
  const lockFile = path.join(o.home, "runner.lock");
  fs.mkdirSync(o.home, { recursive: true, mode: 0o700 });
  const s = new Supervisor(o);
  const release = acquireLock(lockFile, "supervisor", {
    onLost: () => void s.stop("stop"),
  });
  if (!release) return { ok: false, holder: readLock(lockFile) };
  sweepStaleSpools();
  try {
    const mig = await (o.beforeEngines ?? migrateBeforeEngines)({
      home: o.home,
      env: o.env ?? process.env,
      out: o.out ?? ((l) => process.stdout.write(l + "\n")),
    });
    if (mig) void s.done.then(() => mig.stop());
    if (!o.beforeEngines && registeredSteps().length)
      try {
        cleanUpBackups({ home: o.home });
      } catch {
      }
  } catch (e) {
    release();
    throw e;
  }
  refreshClaudeBin(o.home, o.env ?? process.env, o.out ?? ((l) => process.stdout.write(l + "\n")));
  await s.begin(release);
  return { ok: true, supervisor: s };
}

export class Supervisor {
  private readonly slots = new Map<string, Slot>();
  private readonly out: (l: string) => void;
  private readonly env: NodeJS.ProcessEnv;
  private readonly spawnEngine: (agent: AgentConfig) => EngineChild;
  private server: RunnerServer | undefined;
  private release: (() => void) | undefined;
  private watcher: fs.FSWatcher | undefined;
  private interval: NodeJS.Timeout | undefined;
  private filesTimer: NodeJS.Timeout | undefined;
  private filesSeen = "";
  private debounce: NodeJS.Timeout | undefined;
  private broadcastTimer: NodeJS.Timeout | undefined;
  private stopping: false | "stop" | "restart" = false;
  private paused = false;
  private readFailure: { said: string; count: number } | undefined;
  private readonly since = new Date().toISOString();
  private resolveDone!: (code: number) => void;
  private teamSide: SupervisorTeam | undefined;
  private team(): SupervisorTeam {
    if (this.teamSide) return this.teamSide;
    const deps = {
      agents: () =>
        [...this.slots.values()].filter((s) => s.desired === "running").map((s) => s.agent),
      engineSend: (a: AgentConfig, m: ToEngine): boolean => {
        const c = this.slots.get(a.device_id)?.child;
        if (!c?.connected) return false;
        try {
          return c.send(m);
        } catch {
          return false;
        }
      },
      ownPids: () => [
        process.pid,
        ...[...this.slots.values()].flatMap((s) => (s.pid ? [s.pid] : [])),
      ],
    };
    this.teamSide =
      this.o.team?.(deps) ??
      new SupervisorTeam({ home: this.o.home, env: this.env, out: this.out, ...deps });
    this.teamSide.start();
    return this.teamSide;
  }
  readonly done: Promise<number>;

  constructor(private readonly o: SupervisorOptions) {
    this.out = o.out ?? ((l) => process.stdout.write(l + "\n"));
    this.env = o.env ?? process.env;
    this.spawnEngine = o.spawnEngine ?? defaultEngineSpawner({ home: o.home, env: this.env });
    this.done = new Promise((r) => (this.resolveDone = r));
  }

  async begin(release: () => void): Promise<void> {
    this.release = release;
    if (this.o.socket !== false) {
      const server = new RunnerServer(
        this.o.home,
        this.o.version,
        {
          request: (cmd, args, conn) => this.request(cmd, args, conn),
          closed: (conn) => this.teamSide?.closed(conn),
        },
        this.o.sockPath,
        this.o.sockBases,
      );
      try {
        await server.start();
        this.server = server;
      } catch (e) {
        this.out(
          `Baoboo runs, but other commands can't talk to it directly (${(e as Error).message}). Your AI still works; status is read from files instead.`,
        );
        try {
          writeNoSocket(this.o.home, (e as Error).message);
        } catch {
        }
      }
    }
    try {
      this.watcher = fs.watch(this.o.home, (_ev, name) => {
        if (name === null || name === "config.yaml" || name === PAUSED_FILE) this.soon();
      });
      this.watcher.on("error", () => undefined);
    } catch {
    }
    this.interval = setInterval(() => this.reconcile(), this.o.reconcileMs ?? 30_000);
    this.filesSeen = this.filesNow();
    this.filesTimer = setInterval(() => {
      const now = this.filesNow();
      if (now === this.filesSeen) return;
      this.filesSeen = now;
      this.soon();
    }, this.o.filesMs ?? 1000);
    this.filesTimer.unref?.();
    this.reconcile();
    const every = this.o.pendingRevokeMs ?? 10 * 60_000;
    if (every > 0) {
      void this.retryRemovals();
      this.revokeTimer = setInterval(() => void this.retryRemovals(), every);
      this.revokeTimer.unref?.();
    }
  }

  private revokeTimer: NodeJS.Timeout | undefined;
  private revoking = false;
  private readonly saidLeft = new Set<string>();
  private async retryRemovals(): Promise<void> {
    if (this.revoking || this.stopping) return;
    this.revoking = true;
    try {
      const fin = await finishInterrupted(this.o.home, {
        fetch: this.o.pendingRevokeFetch,
        clientName: `baoboo-daemon/${this.o.version}`,
      });
      for (const h of fin.removed)
        this.out(
          `Finished removing ${formatBaobooId(h)} from this computer: its local data is gone.`,
        );
      for (const x of fin.left)
        if (!this.saidLeft.has(x.handle)) {
          this.saidLeft.add(x.handle);
          this.out(
            stillThereLine(x.handle ? formatBaobooId(x.handle) : "an AI you removed", x.paths),
          );
        }
      const r = await flushPendingRevokes(this.o.home, {
        fetch: this.o.pendingRevokeFetch,
        clientName: `baoboo-daemon/${this.o.version}`,
      });
      for (const x of r)
        if (x.result.done)
          this.out(
            `Baoboo now knows that ${formatBaobooId(x.entry.handle)} was removed from this computer.`,
          );
        else if ("final" in x.result)
          this.out(`${formatBaobooId(x.entry.handle)}: ${finalRevokeLine(x.result.final)}`);
    } catch {
    } finally {
      this.revoking = false;
    }
  }

  private soon(ms = 200): void {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.reconcile(), ms);
  }

  busy(): boolean {
    return [...this.slots.values()].some((s) => s.busy > 0);
  }


  private adapters: Config["adapters"] = {};
  private readDesired():
    { agents: AgentConfig[]; stopped: Set<string>; paused: boolean } | undefined {
    const store = new ConfigStore(this.o.home);
    const read = () => {
      const cfg = store.load();
      this.adapters = cfg.adapters;
      const stopped = new Set(
        cfg.agents.filter((a) => desiredOf(a) === "stopped").map((a) => a.device_id),
      );
      return { agents: cfg.agents, stopped };
    };
    let r: { agents: AgentConfig[]; stopped: Set<string> };
    try {
      r = withFileLock(path.join(this.o.home, "config.lock"), read, 0);
    } catch (e) {
      if (e instanceof LockBusyError) return undefined;
      if (e instanceof LockUnsupportedError) r = read();
      else {
        const said =
          e instanceof ConfigError
            ? `${e.message} Your AIs stay offline until the file can be used; Baoboo checks it again when it changes.`
            : `Baoboo could not read its settings (${(e as Error).message}); it tries again.`;
        if (this.readFailure?.said !== said) this.out(said);
        this.readFailure = { said, count: (this.readFailure?.count ?? 0) + 1 };
        return undefined;
      }
    }
    this.readFailure = undefined;
    return { ...r, paused: fs.existsSync(path.join(this.o.home, PAUSED_FILE)) };
  }

  private filesNow(): string {
    return [path.join(this.o.home, "config.yaml"), path.join(this.o.home, PAUSED_FILE)]
      .map((f) => {
        try {
          const st = fs.statSync(f);
          return `${st.ino}:${st.size}:${st.mtimeMs}`;
        } catch {
          return "-";
        }
      })
      .join("|");
  }

  reconcile(): void {
    if (this.stopping) return;
    const d = this.readDesired();
    if (!d)
      return this.soon(
        this.readFailure ? Math.min(30_000, 1000 * 2 ** (this.readFailure.count - 1)) : 100,
      );
    this.paused = d.paused;
    const want = new Map(d.agents.map((a) => [a.device_id, a]));
    for (const [id, s] of this.slots) {
      if (want.has(id)) continue;
      if (s.child) this.end(s, "remove");
      else {
        clearTimeout(s.timer);
        this.set(s, "removed");
        this.slots.delete(id);
      }
    }
    for (const agent of d.agents) {
      const key = JSON.stringify([
        agent,
        adapterSettings({ adapters: this.adapters }, agent) ?? null,
      ]);
      let s = this.slots.get(agent.device_id);
      if (!s) {
        s = {
          agent,
          key,
          actual: "offline",
          since: new Date().toISOString(),
          desired: "running",
          busy: 0,
          failures: 0,
          restarts: 0,
          ...(this.reconciledOnce ? { added: "pending" as const } : {}),
        };
        this.slots.set(agent.device_id, s);
      }
      const changed = s.key !== key;
      s.agent = agent;
      s.key = key;
      if (changed) {
        s.failures = 0;
        s.endedKey = undefined;
      }
      const run = !d.paused && !d.stopped.has(agent.device_id);
      s.desired = d.stopped.has(agent.device_id) ? "stopped" : "running";
      if (!run) {
        clearTimeout(s.timer);
        s.timer = undefined;
        s.retryAt = undefined;
        if (s.child) {
          if (!s.ending) this.end(s, d.paused ? "pause" : "stop");
        } else this.set(s, d.paused ? "paused" : "stopped", d.paused ? "paused" : "owner");
        continue;
      }
      if (s.child) {
        if (s.ending === "pause" || s.ending === "stop")
          s.ending = "restart";
        else if (changed && !s.ending) this.end(s, "restart");
        continue;
      }
      if (s.endedKey === key) continue;
      if (s.timer) continue;
      if (s.added) {
        this.addedAi(s);
        continue;
      }
      this.startEngine(s);
    }
    this.reconciledOnce = true;
    this.changed();
  }

  private reconciledOnce = false;
  private addedAi(s: Slot): void {
    if (s.added !== "pending") return;
    s.added = "running";
    const hook =
      this.o.onAddedAi ??
      (() => migrateAddedAi({ home: this.o.home, env: this.env, out: this.out }));
    let ran = false;
    void Promise.resolve()
      .then(() => hook(s.agent))
      .then((r) => void (ran = r !== undefined))
      .catch((e: unknown) =>
        this.out(`Baoboo could not prepare the new AI: ${(e as Error).message}`),
      )
      .finally(() => {
        s.added = undefined;
        if (this.stopping) return;
        if (ran)
          for (const o of this.slots.values())
            if (o !== s && o.child && !o.ending) this.end(o, "restart");
        this.reconcile();
      });
  }


  private startEngine(s: Slot): void {
    clearTimeout(s.timer);
    s.timer = undefined;
    s.retryAt = undefined;
    const h = readLock(path.join(this.o.home, "agents", s.agent.device_id, "engine.lock"));
    if (h) return this.heldElsewhere(s, h);
    s.heldChecks = 0;
    s.heldOld = false;
    let child: EngineChild;
    try {
      child = this.spawnEngine(s.agent);
    } catch (e) {
      this.set(s, "failed", "not_started", (e as Error).message);
      return this.retry(s, this.backoff(s));
    }
    s.child = child;
    s.pid = child.pid;
    s.startedAt = Date.now();
    s.busy = 0;
    s.boundMs = undefined;
    s.ending = undefined;
    this.set(s, "connecting");
    let gone = false;
    const exit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (gone) return;
      gone = true;
      this.engineExited(s, child, code, signal);
    };
    child.on("exit", exit);
    child.on("error", () => {
      if (child.pid === undefined) {
        this.out(
          `${formatBaobooId(s.agent.handle)}: could not start, so it stays offline for now; Baoboo tries again. If this keeps happening, run:\n  baoboo doctor`,
        );
        exit(1, null);
      }
    });
    child.on("message", (m: unknown) => this.fromEngine(s, child, m));
  }

  private fromEngine(s: Slot, child: EngineChild, raw: unknown): void {
    if (s.child !== child || !raw || typeof raw !== "object") return;
    const m = raw as Record<string, unknown>;
    switch (m.t) {
      case "up":
        if (typeof m.boundMs === "number" && m.boundMs >= 0) s.boundMs = m.boundMs;
        return;
      case "rt": {
        const st = m.state;
        const actual: Actual =
          st === "online" ? "online" : st === "idle" || st === "stopped" ? "offline" : "connecting";
        if (this.stopping === "restart") return;
        if (s.actual !== actual || s.reason) this.set(s, actual);
        return;
      }
      case "busy":
        if (typeof m.n === "number" && m.n >= 0 && m.n !== s.busy) {
          s.busy = m.n;
          this.changed();
        }
        return;
      case "working":
        if (typeof m.n === "number" && m.n >= 0 && m.n !== s.working) {
          s.working = m.n;
          this.changed();
        }
        return;
      case "window":
        if (m.kind === "roster" || m.kind === "approval") {
          const w = (s.windows ??= { roster: 0, approval: 0 });
          w[m.kind] = m.open === true ? w[m.kind] + 1 : Math.max(0, w[m.kind] - 1);
          s.window = w.approval > 0 ? "approval" : w.roster > 0 ? "roster" : undefined;
        }
        return this.changed();
      default:
        if (TEAM_FOR_RELEASE && isTeamMessage(m)) this.team().fromEngine(s.agent, m);
        return;
    }
  }

  private end(s: Slot, why: NonNullable<Slot["ending"]>): void {
    const child = s.child;
    if (!child) return;
    s.ending = why;
    const bound =
      why === "pause"
        ? PAUSE_DRAIN_MS
        : this.stopping === "restart"
          ? Math.min(s.boundMs ?? UPDATE_DRAIN_MS, UPDATE_DRAIN_MS)
          : undefined;
    try {
      if (child.connected)
        child.send({ t: "drain", ...(bound === undefined ? {} : { boundMs: bound }) });
      else child.kill("SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
    clearTimeout(s.killTimer);
    const limit = (bound ?? s.boundMs ?? 30 * 60_000) + (this.o.killGraceMs ?? 30_000);
    s.killTimer = setTimeout(() => {
      if (s.child !== child) return;
      this.out(
        `${formatBaobooId(s.agent.handle)}: did not finish its work within ${Math.ceil(limit / 60_000)} min of being asked to stop, so it was stopped; what it was doing did not finish.`,
      );
      child.kill("SIGKILL");
    }, limit);
    s.killTimer.unref();
    this.changed();
  }

  private engineExited(
    s: Slot,
    child: EngineChild,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (s.child !== child) return;
    clearTimeout(s.killTimer);
    s.child = undefined;
    s.pid = undefined;
    s.busy = 0;
    s.working = undefined;
    s.window = undefined;
    s.windows = undefined;
    this.teamSide?.engineGone(s.agent);
    const ending = s.ending;
    s.ending = undefined;
    const lived = s.startedAt ? Date.now() - s.startedAt : 0;
    if (this.stopping) {
      this.set(s, "stopped", this.stopping === "restart" ? "updating" : "background_stopped");
      return this.maybeFinished();
    }
    if (ending === "remove" || !this.slots.has(s.agent.device_id)) {
      this.set(s, "removed");
      this.slots.delete(s.agent.device_id);
      this.changed();
      return this.soon();
    }
    if (ending === "pause") return this.set(s, "paused", "paused");
    if (ending === "stop") return this.set(s, "stopped", "owner");
    if (ending === "restart") {
      s.restarts++;
      return this.reconcileOne(s);
    }
    switch (code) {
      case ENGINE_EXIT.held: {
        const h = readLock(path.join(this.o.home, "agents", s.agent.device_id, "engine.lock"));
        return this.heldElsewhere(s, h);
      }
      case ENGINE_EXIT.ended:
        s.endedKey = s.key;
        return this.set(s, "failed", "ended");
      case ENGINE_EXIT.tooOld:
        s.endedKey = s.key;
        this.o.onTooOld?.();
        return this.set(s, "failed", "client_too_old");
      case ENGINE_EXIT.upgradeRequired:
        s.endedKey = s.key;
        this.o.onTooOld?.();
        return this.set(s, "failed", "upgrade_required");
      case ENGINE_EXIT.refused:
        s.endedKey = s.key;
        return this.set(s, "failed", "refused");
      case ENGINE_EXIT.replaced:
        s.endedKey = s.key;
        this.out(`${formatBaobooId(s.agent.handle)}: ${REPLACED_OWNER_LINE}`);
        return this.set(s, "failed", "replaced");
      case ENGINE_EXIT.accountDeleted:
        s.endedKey = s.key;
        return this.set(s, "failed", "account_deleted");
      case ENGINE_EXIT.unusable:
        s.endedKey = s.key;
        return this.set(
          s,
          "failed",
          "adapter_unknown",
          adapterProblem({ adapters: this.adapters }, s.agent)?.replace(
            /^\S+ \S+ (is|has) /,
            (_m, v: string) => (v === "has" ? "has " : ""),
          ),
        );
      case ENGINE_EXIT.unsupported:
        this.set(s, "failed", "lock_unsupported");
        return this.retry(s, 60_000);
      case ENGINE_EXIT.notFound:
        this.set(s, "offline");
        return this.soon();
      case ENGINE_EXIT.drained:
        if (signal === null) {
          const h = readLock(path.join(this.o.home, "agents", s.agent.device_id, "engine.lock"));
          if (h) return this.heldElsewhere(s, h);
        }
      default: {
        s.failures = lived >= (this.o.stableMs ?? 10 * 60_000) ? 1 : s.failures + 1;
        s.restarts++;
        try {
          this.o.onEngineCrash?.();
        } catch {
        }
        const how = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
        this.set(s, "failed", "crashed", `stopped unexpectedly (${how}); Baoboo will try again`);
        this.out(
          `${formatBaobooId(s.agent.handle)}: stopped unexpectedly. Baoboo will try again. If it keeps stopping, run:\n  baoboo doctor\n  Detail: ${how}.`,
        );
        return this.retry(s, this.backoff(s));
      }
    }
  }

  private heldElsewhere(s: Slot, h: LockInfo | undefined): void {
    s.heldChecks = (s.heldChecks ?? 0) + 1;
    s.heldOld = !!h && !h.kernel && h.pid > 0;
    this.set(s, "offline", "kept_elsewhere", holderLabel(h?.role, h?.pid));
    const base = this.o.heldRetryMs ?? 5000;
    this.retry(s, Math.min(base * 2 ** Math.min(s.heldChecks - 1, 10), 60_000));
  }

  private backoff(s: Slot): number {
    const b = this.o.backoffMs ?? BACKOFF;
    return b[Math.min(Math.max(s.failures, 1) - 1, b.length - 1)] ?? 1000;
  }

  private retry(s: Slot, ms: number): void {
    clearTimeout(s.timer);
    s.retryAt = Date.now() + ms;
    s.timer = setTimeout(() => {
      s.timer = undefined;
      s.retryAt = undefined;
      this.reconcileOne(s);
    }, ms);
    this.changed();
  }

  private reconcileOne(s: Slot): void {
    if (this.stopping) return;
    if (this.slots.get(s.agent.device_id) !== s) return;
    if (this.paused || s.desired === "stopped") return this.reconcile();
    if (!s.child) this.startEngine(s);
    this.changed();
  }


  private firstOnlineSaid = false;
  private set(s: Slot, actual: Actual, reason?: string, detail?: string): void {
    if (actual === "online" && !this.firstOnlineSaid) {
      this.firstOnlineSaid = true;
      try {
        this.o.onFirstOnline?.();
      } catch {
      }
    }
    if (s.actual !== actual) s.since = new Date().toISOString();
    s.actual = actual;
    s.reason = reason;
    s.detail = detail;
    this.writeState(s);
    this.changed();
  }

  private fileOf(s: Slot): AiStateFile {
    return {
      desired: s.desired,
      actual: s.actual,
      ...(s.reason ? { reason: s.reason } : {}),
      ...(s.detail ? { detail: s.detail } : {}),
      since: s.since,
      host: hostOf(s.agent),
      ...(s.pid ? { engine_pid: s.pid } : {}),
      supervisor_pid: process.pid,
    };
  }

  private writeState(s: Slot): void {
    const dir = path.join(this.o.home, "agents", s.agent.device_id);
    if (!fs.existsSync(dir)) return;
    const file = stateFile(this.o.home, s.agent.device_id);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.fileOf(s), null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(tmp, { force: true });
    }
  }

  status(): RunnerStatus {
    return {
      proto: 1,
      version: this.o.version,
      pid: process.pid,
      since: this.since,
      started_by: this.o.startedBy,
      service: !!this.o.service,
      stopping: this.stopping,
      paused: this.paused,
      ais: [...this.slots.values()].map((s) => ({
        ...this.fileOf(s),
        handle: s.agent.handle,
        actor_id: s.agent.actor_id,
        device_id: s.agent.device_id,
        busy: s.busy,
        restarts: s.restarts,
        ...(s.ending ? { finishing: s.ending } : {}),
        ...(s.ending && s.working !== undefined ? { working: s.working } : {}),
        ...(s.retryAt ? { retry_at: new Date(s.retryAt).toISOString() } : {}),
        ...(s.heldOld && s.reason === "kept_elsewhere" ? { held_old: true as const } : {}),
        ...(s.window ? { window_open: s.window } : {}),
      })),
    };
  }

  private changed(): void {
    if (!this.server || this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = undefined;
      this.server?.broadcast("status", this.status());
    }, 50);
  }


  private async request(cmd: string, args: unknown, conn: RunnerConn): Promise<unknown> {
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    switch (cmd) {
      case "status":
        return this.status();
      case "subscribe":
        if (a.windows !== undefined)
          throw new RunnerError(
            "no_windows",
            "prompts are shown only by the approval window on this computer's screen, never through this program",
          );
        conn.subscribed = true;
        return this.status();
      case "reload":
        this.reconcile();
        return this.status();
      case "team_register":
      case "team_taint":
      case "team_handover":
      case "team_result":
        if (!TEAM_FOR_RELEASE) throw new RunnerError(TEAM_OFF_CODE, TEAM_NOT_AVAILABLE);
        if (this.stopping) throw new RunnerError("stopping", "the background program is stopping");
        return this.team().request(cmd, args, conn);
      case "stop":
        void this.stop("stop");
        return { stopping: true };
      case "stop_now":
        void this.stop("stop");
        for (const s of this.slots.values())
          try {
            if (s.child?.connected) s.child.send({ t: "stop_now" });
          } catch {
          }
        return { stopping: true };
      case "restart":
        if (!this.o.service)
          throw new RunnerError(
            "no_service",
            "this copy was not started by the login item, so nothing would start it again",
          );
        void this.stop("restart");
        return { restarting: true };
      default:
        throw new RunnerError("unknown_command", `unknown command: ${cmd}`);
    }
  }

  stop(mode: "stop" | "restart"): Promise<number> {
    if (this.stopping) {
      if (mode === "stop" && this.stopping === "restart") {
        this.stopping = "stop";
        for (const s of this.slots.values())
          if (!s.child && s.actual === "stopped" && s.reason === "updating")
            this.set(s, "stopped", "background_stopped");
        this.changed();
      }
      return this.done;
    }
    this.stopping = mode;
    this.teamSide?.close();
    clearInterval(this.interval);
    clearInterval(this.filesTimer);
    clearInterval(this.revokeTimer);
    clearTimeout(this.debounce);
    this.watcher?.close();
    for (const s of this.slots.values()) {
      clearTimeout(s.timer);
      s.timer = undefined;
      s.retryAt = undefined;
      if (s.child) {
        this.end(s, "stop");
        if (mode === "restart") this.set(s, "stopped", "updating");
      } else if (s.actual !== "removed")
        this.set(s, "stopped", mode === "restart" ? "updating" : "background_stopped");
    }
    this.changed();
    this.maybeFinished();
    return this.done;
  }

  private finished = false;
  private maybeFinished(): void {
    if (!this.stopping || this.finished) return;
    if ([...this.slots.values()].some((s) => s.child)) return;
    this.finished = true;
    clearTimeout(this.broadcastTimer);
    const code = this.stopping === "restart" ? RESTART_EXIT : 0;
    void (async () => {
      this.server?.broadcast("status", this.status());
      await new Promise((r) => setTimeout(r, 100));
      await this.server?.close().catch(() => undefined);
      clearNoSocket(this.o.home);
      this.release?.();
      this.release = undefined;
      this.resolveDone(code);
    })();
  }
}
