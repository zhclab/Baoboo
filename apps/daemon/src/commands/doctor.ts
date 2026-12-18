// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ownerLine } from "../status/host-failure.js";
import { CONNECT_SAME_AI } from "../core/reconnect.js";
import type { LoginState } from "../tasks/preflight/gates.js";
import { adapterProblem } from "../adapters/select.js";
import { findApproveHelper } from "../session-bind/grants-approve.js";
import { serverSays } from "../api/errors.js";
import { permissionFix } from "../core/platform.js";
import { resolveExecutable, userHome, whichExecutable } from "../core/host-paths.js";
import { realClaudeLogin, sharedClaudeDir } from "../status/claude-login-line.js";
import { locateHostConfig } from "../core/host-config.js";
import { connectCommandFor, hostConnections, type HostConnection } from "./host-connections.js";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "../core/host-spawn.js";
import { CLI, formatBaobooId } from "@baoboo/protocol";
import {
  agentHost,
  claudeProgram,
  ConfigError,
  ConfigStore,
  DEFAULT_SERVER,
  desiredOf,
  selectAgent,
  serverUrl,
  type AgentConfig,
  type Config,
  serverAddress,
} from "../core/config.js";
import { hostBinaryFor, hostTitle } from "./ai.js";
import { buildAgentContext } from "../core/agent-context.js";
import { errorMessage } from "../core/util.js";
import { BindStore } from "../session-bind/bind-store.js";
import {
  rosterDamagedNotice,
  rosterRolledBackNotice,
  type RosterState,
  RosterStore,
} from "../session-bind/roster.js";
import {
  BUILTIN_HOST_RULES,
  HostRulesStore,
  claudeVersionMeasured,
  type HostRules,
} from "../session-bind/host-rules.js";
import { canReadProcessStart } from "../core/proc.js";
import { readWaiting, waitingSentence, type WaitingFriend } from "../session-bind/waiting.js";
import { ADDITIONS_HINT, recentAdditions } from "../session-bind/roster-audit.js";
import {
  isOwnUseOnly,
  LINUX_SANDBOX_NOT_SET_UP,
  ownUseOnlySentence,
  ownUseText,
} from "../core/linux-limit.js";
import { unofficialServerNote } from "../core/server-note.js";
import { officialServerOnly } from "../core/buildflags.js";
import {
  checkLoginService,
  installedServicePath,
  plistPath,
  programStatus,
  readServiceFile,
  SERVICE_LABEL,
  unitPath,
  type ServiceCheck,
} from "./service.js";
import { resolveClaudeProgram } from "./claude-bin.js";
import { describeStatus, readLiveStatus } from "../status/local.js";
import {
  blockingHostFailure,
  headlessReadiness,
  readHostHealth,
  type HostHealthEntry,
} from "../status/host-health.js";
import { fingerprintForHost } from "../status/host-fingerprint.js";
import {
  backedUpFiles,
  backupChecks,
  cleanBackups,
  codexModelCheck,
  backgroundHostKey,
  hostFailureChecks,
  readinessCheck,
} from "./doctor-hosts.js";
import { versionLine } from "../version.js";
import { GateRefusal, gateFix, startGateNotice } from "../core/migrate/gate.js";
import { DeviceKeyError, lostKeyStep } from "../core/keys.js";
import {
  aiRunState,
  engineLockOf,
  readBackground,
  type Background,
  startFix,
  type RunView,
} from "./status-background.js";

export type Level = "ok" | "warn" | "problem";
export interface Check {
  id: string;
  level: Level;
  title: string;
  detail?: string;
  fix?: string;
}

export const CODEX_VERIFIED_VERSIONS = ["0.160.0", "0.167.1"] as const;
export const MIN_NODE_MAJOR = 22;

export interface BindingSummary {
  bound: boolean;
  pending: boolean;
  rosterSize: number | undefined;
  rosterState?: RosterState;
  recentAdditions?: string[];
  waiting?: WaitingFriend[];
}

export interface DoctorDeps {
  platform?: NodeJS.Platform;
  hostRules?: () => HostRules;
  env: NodeJS.ProcessEnv;
  home: string;
  userHome: string;
  nodeVersion: string;
  fetch: typeof fetch;
  which: (bin: string) => string | undefined;
  run: (cmd: string, args: string[]) => Promise<string>;
  readText: (file: string) => string | undefined;
  hostConnections?: (app: "claude-code" | "codex") => HostConnection[];
  daemonRunning: (agent: AgentConfig) => boolean;
  runState?: (agent: AgentConfig) => Promise<RunView>;
  authenticate: (agent: AgentConfig) => Promise<void>;
  bindingOf: (agent: AgentConfig) => BindingSummary;
  liveStatus: (agent: AgentConfig) => Array<{ phase: string; reason?: string; detail?: string }>;
  serviceInstalled: () => boolean | undefined;
  serviceFindsClaude?: () => boolean | undefined;
  runningBy?: () => "run" | "desktop" | undefined;
  loginService?: () => Promise<ServiceCheck>;
  serviceWhich?: () => ((bin: string) => string | undefined) | undefined;
  canReadProcessStart?: () => boolean;
  approvalHelper?: () => string | undefined;
  hostHealth?: (agent: AgentConfig) => Array<HostHealthEntry & { blocking?: boolean }>;
  backgroundReadiness?: (agent: AgentConfig) => ReturnType<typeof headlessReadiness>;
  backupFiles?: () => string[];
  aiData?: (agent: AgentConfig) => unknown;
  startGate?: () => ReturnType<typeof startGateNotice>;
  claudeLogin?: (claudeBin: string, hostDir?: string) => Promise<LoginState>;
  sharedClaudeDir?: (agent: AgentConfig) => string | undefined;
}

export function realDeps(home: string, env: NodeJS.ProcessEnv = process.env): DoctorDeps {
  const serviceFilesInstalled = (): boolean | undefined =>
    process.platform === "darwin"
      ? fs.existsSync(plistPath(userHome()))
      : process.platform === "linux"
        ? fs.existsSync(unitPath(userHome(), env))
        : undefined;
  let bg: Promise<Background> | undefined;
  return {
    startGate: () => startGateNotice(home),
    aiData: (agent) => {
      try {
        buildAgentContext(home, agent, { logName: "doctor", stderr: false, env }).close();
        return undefined;
      } catch (e) {
        return e;
      }
    },
    runState: async (agent) =>
      aiRunState(
        home,
        { device_id: agent.device_id, handle: agent.handle, desired: desiredOf(agent) },
        await (bg ??= readBackground(home)),
        engineLockOf(home, agent.device_id),
        Date.now(),
        { serviceInstalled: serviceFilesInstalled() },
      ),
    approvalHelper: () => findApproveHelper(),
    claudeLogin: (bin, dir) => realClaudeLogin(env, bin, dir),
    sharedClaudeDir: (agent) => {
      const ctx = buildAgentContext(home, agent, { logName: "doctor", stderr: false, env });
      try {
        return sharedClaudeDir(ctx.store);
      } finally {
        ctx.close();
      }
    },
    env,
    home,
    userHome: userHome(),
    nodeVersion: process.versions.node,
    fetch,
    which: (bin) => whichExecutable(bin, env),
    run: (cmd, args) =>
      new Promise((resolve, reject) => {
        execFile(cmd, args, { timeout: 8000, env }, (err, stdout) =>
          err ? reject(err) : resolve(String(stdout)),
        );
      }),
    readText: (file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
    daemonRunning: (agent) => !!engineLockOf(home, agent.device_id),
    authenticate: async (agent) => {
      const ctx = buildAgentContext(home, agent, { logName: "doctor", stderr: false, env });
      try {
        await ctx.api.request("GET", "/v1/me", { maxRetries: 0 });
      } finally {
        ctx.close();
      }
    },
    liveStatus: (agent) => {
      const ctx = buildAgentContext(home, agent, { logName: "doctor", stderr: false, env });
      try {
        return Object.values(readLiveStatus(ctx.store));
      } finally {
        ctx.close();
      }
    },
    serviceInstalled: serviceFilesInstalled,
    serviceFindsClaude: () => {
      const p = installedServicePath(undefined, env);
      return p ? resolveClaudeProgram("claude", { ...env, PATH: p }) !== undefined : undefined;
    },
    canReadProcessStart: () => canReadProcessStart(),
    backgroundReadiness: (agent) => {
      const ctx = buildAgentContext(home, agent, { logName: "doctor", stderr: false, env });
      try {
        const host = backgroundHostKey(agent);
        return headlessReadiness(ctx.store, [host], {
          [host]: fingerprintForHost({ host, env, home: userHome(), agent }),
        });
      } finally {
        ctx.close();
      }
    },
    hostHealth: (agent) => {
      const ctx = buildAgentContext(home, agent, { logName: "doctor", stderr: false, env });
      try {
        return Object.values(readHostHealth(ctx.store)).map((e) => ({
          ...e,
          blocking:
            !e.host.includes(":") &&
            blockingHostFailure(
              ctx.store,
              e.host,
              fingerprintForHost({
                host: e.host,
                env,
                home: userHome(),
                agent,
              }),
            ) !== undefined,
        }));
      } finally {
        ctx.close();
      }
    },
    loginService: () => checkLoginService({ home, env }),
    serviceWhich: () => {
      const darwin = process.platform === "darwin";
      if (!darwin && process.platform !== "linux") return undefined;
      const file = darwin ? plistPath(userHome()) : unitPath(userHome(), env);
      const f = readServiceFile(file, darwin ? "plist" : "unit", SERVICE_LABEL);
      if (f.kind !== "ours") return undefined;
      const saved = f.shape.env.find(([k]) => k === "PATH")?.[1];
      const svcEnv = { PATH: saved ?? "/usr/local/bin:/usr/bin:/bin" };
      return (bin) => resolveExecutable(bin, svcEnv);
    },
    runningBy: () => {
      const cfg = new ConfigStore(home).load();
      let any = false;
      for (const a of cfg.agents) {
        const l = engineLockOf(home, a.device_id);
        if (l?.role === "desktop") return "desktop";
        if (l) any = true;
      }
      return any ? "run" : undefined;
    },
    bindingOf: (agent) => {
      const ctx = buildAgentContext(home, agent, { logName: "doctor", stderr: false, env });
      try {
        const bs = new BindStore(ctx.store);
        const rs = new RosterStore(ctx.store, agent.actor_id, ctx.deviceKey.publicKeyB64, {
          key: ctx.deviceKey,
        });
        const r = rs.current();
        return {
          bound: !!bs.getBinding()?.confirmed,
          pending: !!bs.getPending(),
          rosterSize: r ? r.roster.length : undefined,
          rosterState: rs.state(),
          recentAdditions: recentAdditions(rs.history()),
          waiting: readWaiting(ctx.store),
        };
      } finally {
        ctx.close();
      }
    },
  };
}

const firstVersion = (s: string): string | undefined => /\b(\d+\.\d+\.\d+)\b/.exec(s)?.[1];

export function checkNode(d: DoctorDeps): Check {
  const major = Number.parseInt(d.nodeVersion.split(".")[0] ?? "0", 10);
  return major >= MIN_NODE_MAJOR
    ? { id: "node", level: "ok", title: "Node.js is new enough" }
    : {
        id: "node",
        level: "problem",
        title: "The Node.js on this computer is too old",
        detail: `Baoboo needs Node.js ${MIN_NODE_MAJOR} or newer.`,
        fix: "Install a current Node.js from https://nodejs.org, then install Baoboo again with the command you were given.",
      };
}

export function checkConfigDir(d: DoctorDeps): { check: Check; config?: Config } {
  const store = new ConfigStore(d.home);
  if (!fs.existsSync(d.home))
    return {
      check: {
        id: "config",
        level: "ok",
        title: `Settings folder ${d.home} does not exist yet`,
        detail: "It is created when you pair this computer.",
      },
      config: store.load(),
    };
  try {
    fs.accessSync(d.home, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    return {
      check: {
        id: "config",
        level: "problem",
        title: `Settings folder ${d.home} is not readable and writable by you`,
        fix: permissionFix(d.home, "dir"),
      },
    };
  }
  try {
    const config = store.load();
    return { check: { id: "config", level: "ok", title: `Settings folder ${d.home}` }, config };
  } catch (e) {
    const newer = e instanceof ConfigError && e.reason === "newer";
    return {
      check: {
        id: "config",
        level: "problem",
        title: newer
          ? "The settings file is from a newer version of Baoboo"
          : "The settings file cannot be read",
        detail: e instanceof ConfigError ? e.message : `${store.paths.config}: ${errorMessage(e)}`,
        fix: newer
          ? "baoboo update"
          : "Repair that file, then check again:\n  baoboo doctor\nIf you move it away instead, connect each AI again: open it in My AIs in the Baoboo app, choose Settings, then Connect another computer.",
      },
    };
  }
}

const ONLINE = "Check that this computer is online (and any proxy or firewall)";
export const CHECK_CONNECTION = `${ONLINE}, then check again:\n  baoboo doctor`;
const REINSTALL_APP = (app: string): string =>
  `If it does not start when you open it, install ${app} again, then check again:\n  baoboo doctor`;
export const AGAIN_LATER = "Wait a few minutes, then check again:\n  baoboo doctor";
const sentence = (t: string): string => {
  const u = t.trim().charAt(0).toUpperCase() + t.trim().slice(1);
  return /[.!?]$/.test(u) ? u : `${u}.`;
};

export async function checkServer(d: DoctorDeps, asked: string): Promise<Check> {
  const server = serverAddress(asked);
  try {
    const res = await d.fetch(`${server}/healthz`, { signal: AbortSignal.timeout(6000) });
    if (res.ok) return { id: "server", level: "ok", title: `Server ${server} is reachable` };
    return {
      id: "server",
      level: "problem",
      title: `Server ${server} answered with an error`,
      detail: `It may be down for maintenance (status ${res.status}).`,
      fix: AGAIN_LATER,
    };
  } catch (e) {
    return {
      id: "server",
      level: "problem",
      title: `Cannot reach the server ${server}`,
      detail: `Baoboo couldn't reach the server. More: ${sentence(errorMessage(e))}`,
      fix: officialServerOnly()
        ? CHECK_CONNECTION
        :
          `${ONLINE}. If you use a different server, set BAOBOO_SERVER to its address. Then check again:\n  baoboo doctor`,
    };
  }
}

export async function checkPairing(
  d: DoctorDeps,
  config: Config,
  serverUp: boolean,
  unopened: ReadonlySet<string> = new Set(),
): Promise<Check[]> {
  if (config.agents.length === 0)
    return [
      {
        id: "pairing",
        level: "problem",
        title: "This computer is not paired with a Baoboo AI yet",
        fix: "baoboo setup",
      },
    ];
  const out: Check[] = [];
  let serviceFix: Promise<string | undefined> | undefined;
  for (const a of config.agents) {
    const name = formatBaobooId(a.handle);
    let refused = false;
    if (unopened.has(a.device_id)) {
    } else if (!serverUp) {
      out.push({
        id: "pairing",
        level: "warn",
        title: `${name}: paired (not checked: server unreachable)`,
        detail: "It is checked once the server above can be reached.",
      });
    } else
      try {
        await d.authenticate(a);
        out.push({
          id: "pairing",
          level: "ok",
          title: `${name}: paired, and the server accepts this computer`,
        });
      } catch (e) {
        const answer = signInRefusal(name, a.handle, e);
        refused = answer.refused;
        out.push(answer.check);
      }
    if (desiredOf(a) === "stopped") continue;
    let start = startFix(d.serviceInstalled() === true);
    if (d.serviceInstalled() === true && d.loginService) {
      serviceFix ??= d
        .loginService()
        .then((c) =>
          c.state === "starts"
            ? undefined
            : programStatus(c, undefined, d.platform ?? process.platform).fix,
        )
        .catch(() => undefined);
      start = (await serviceFix) ?? start;
    }
    const line = runCheck(
      name,
      d.runState ? await d.runState(a) : fallbackView(d.daemonRunning(a), start),
      start,
    );
    if (refused) delete line.fix;
    out.push(line);
  }
  return out;
}

function signInRefusal(
  name: string,
  handle: string,
  e: unknown,
): { check: Check; refused: boolean } {
  const base = { id: "pairing" } as const;
  if (serverSays(e, "device_revoked", "unauthorized", "not_found"))
    return {
      refused: true,
      check: {
        ...base,
        level: "problem",
        title: `${name}: the server no longer accepts this computer`,
        detail: "The device was removed or the AI deleted in the app.",
        fix: `To use the same AI here again, ${CONNECT_SAME_AI}\nIf the AI was deleted, take it off this computer:\n  baoboo ai remove ${handle}`,
      },
    };
  if (serverSays(e, "device_not_confirmed"))
    return {
      refused: true,
      check: {
        ...base,
        level: "problem",
        title: `${name}: waiting for you to confirm this computer`,
        fix: "Confirm it on your AI's page in the Baoboo app, then check again:\n  baoboo doctor",
      },
    };
  if (serverSays(e, "forbidden"))
    return {
      refused: true,
      check: {
        ...base,
        level: "problem",
        title: `${name}: Baoboo does not let this AI sign in right now`,
        detail: "Your Baoboo account cannot be used at the moment.",
        fix: "Open the Baoboo app to check your account, then check again:\n  baoboo doctor",
      },
    };
  return {
    refused: false,
    check: {
      ...base,
      level: "warn",
      title: `${name}: could not confirm the pairing`,
      detail: `Baoboo couldn't confirm the pairing. More: ${sentence(errorMessage(e))}`,
      fix: serverSays(e, "unauthenticated")
        ? `${AGAIN_LATER}\nIf it still cannot sign in, ${CONNECT_SAME_AI}`
        : AGAIN_LATER,
    },
  };
}

export function aiDataCheck(a: Pick<AgentConfig, "handle">, e: unknown): Check {
  const name = formatBaobooId(a.handle);
  const reconnect = lostKeyStep(a.handle);
  if (e instanceof DeviceKeyError) {
    if (e.reason === "insecure")
      return {
        id: "ai-key",
        level: "problem",
        title: `${name}: this computer's key for this AI can be read by other users`,
        detail: "Baoboo does not use it until only you can read it.",
        ...(e.fix ? { fix: e.fix } : {}),
      };
    if (e.reason === "unreadable")
      return {
        id: "ai-key",
        level: "problem",
        title: `${name}: this computer's key for this AI could not be read`,
        detail: "The key file is there; Baoboo was not allowed to read it, or the read failed.",
        fix: `Make it readable (${e.fix ?? "so that only you can read it"}), then check again:\n  baoboo doctor`,
      };
    return {
      id: "ai-key",
      level: "problem",
      title:
        e.reason === "missing"
          ? `${name}: this computer's key for this AI is missing`
          : `${name}: this computer's key for this AI is damaged`,
      detail: "Without it this AI cannot connect from this computer.",
      fix: reconnect,
    };
  }
  if (e instanceof GateRefusal)
    return {
      id: "ai-data",
      level: "problem",
      title: `${name}: ${e.message}`,
      fix: gateFix(e),
    };
  if (
    (e as { code?: unknown } | undefined)?.code === "ENOSPC" ||
    /ENOSPC|no space left/i.test(errorMessage(e))
  )
    return {
      id: "ai-data",
      level: "problem",
      title: `${name}: this computer's disk is full, so its data could not be opened`,
      detail: "Baoboo needs a little free room to work.",
      fix: "Free some disk space (empty the Trash, remove big files you don't need), then check again:\n  baoboo doctor",
    };
  return {
    id: "ai-data",
    level: "problem",
    title: `${name}: its data on this computer could not be opened`,
    detail: `Baoboo couldn't open this AI's data. More: ${sentence(errorMessage(e))}`,
    fix: "Try again in a minute:\n  baoboo doctor\nIf it keeps saying this, send these lines to info@heybaoboo.com and we'll take a look.",
  };
}

const fallbackView = (running: boolean, start: string): RunView =>
  running
    ? { state: "running_elsewhere", words: "running", line: "running" }
    : { state: "not_running", words: "not running", fix: start, line: "not running" };

export function runCheck(name: string, v: RunView, start: string = startFix()): Check {
  const DELIVERED = "Friends' messages are only delivered while it runs.";
  switch (v.state) {
    case "online":
      return { id: "daemon", level: "ok", title: `${name}: your AI is online` };
    case "running_elsewhere":
    case "paused":
      return { id: "daemon", level: "ok", title: `${name}: ${v.words}` };
    case "connecting":
    case "offline":
      return {
        id: "daemon",
        level: "warn",
        title: `${name}: not online yet: ${v.words}`,
        detail: "Baoboo keeps trying by itself. If this stays, check the server line above.",
      };
    case "failed":
      return {
        id: "daemon",
        level: "warn",
        title: `${name}: ${v.words}`,
        detail: DELIVERED,
        ...(v.fix ? { fix: v.fix } : {}),
      };
    case "stopped_unexpectedly":
      return {
        id: "daemon",
        level: "warn",
        title: `${name}: Baoboo stopped unexpectedly, so your AI is not running`,
        detail: DELIVERED,
        fix: v.fix ?? start,
      };
    case "unknown":
      return {
        id: "daemon",
        level: "warn",
        title: `${name}: ${v.words}`,
        fix: v.fix ?? "baoboo status",
      };
    case "stopped_by_you":
      return {
        id: "daemon",
        level: "ok",
        title: `${name}: ${v.words}`,
        ...(v.fix ? { detail: `To start it: ${v.fix}` } : {}),
      };
    case "no_key":
      return { id: "daemon", level: "warn", title: `${name}: ${v.words}`, detail: DELIVERED };
    case "removed":
      return { id: "daemon", level: "warn", title: `${name}: ${v.words}`, detail: DELIVERED };
    case "not_running":
      return {
        id: "daemon",
        level: "warn",
        title: `${name}: your AI is offline`,
        detail: v.words === "not running" ? DELIVERED : `${sentence(v.words)} ${DELIVERED}`,
        fix: v.fix ?? start,
      };
  }
}

function claudePrograms(d: DoctorDeps, agents: readonly AgentConfig[]): Array<string | undefined> {
  const named = agents
    .filter((a) => agentHost(a) === "claude-code")
    .map((a) => claudeProgram(a, d.env));
  const names = [...new Set(named.length > 0 ? named : [claudeProgram({}, d.env)])];
  return names.map((n) => (n === "claude" ? d.which("claude") : n));
}

function sharedDirOf(d: DoctorDeps, a: AgentConfig): string | undefined {
  try {
    return d.sharedClaudeDir?.(a);
  } catch {
    return undefined;
  }
}

export function serviceHostChecks(d: DoctorDeps, agents: readonly AgentConfig[]): Check[] {
  const look = d.serviceWhich?.();
  if (!look) return [];
  const wanted = new Set<string>();
  for (const a of agents) {
    const h = agentHost(a);
    if (h === "claude-code" && claudeProgram(a, d.env) === "claude") wanted.add("claude");
    if (h === "codex") wanted.add("codex");
  }
  const out: Check[] = [];
  for (const bin of wanted) {
    const here = d.which(bin);
    if (!here || look(bin)) continue;
    out.push({
      id: "service-path",
      level: "warn",
      title: `${bin} is found in this window, but not by the background job that starts at login`,
      detail: `The background job only looks in the folders it saved when it was set up, so your AI cannot use ${bin} (found at ${here}) and stays silent. Set it up again from this window:\n  baoboo service install`,
      fix: "baoboo service install",
    });
  }
  return out;
}

export async function checkHosts(
  d: DoctorDeps,
  agents: readonly AgentConfig[] = [],
): Promise<Check[]> {
  const out: Check[] = [];
  const programs = claudePrograms(d, agents);
  const found = programs.filter((p): p is string => !!p);
  if (programs.some((p) => !p)) {
    out.push({
      id: "claude",
      level: "warn",
      title: "Claude Code is not installed on this computer",
      detail:
        "Your AI needs it if it runs in Claude Code, and it's needed to share a Claude Code conversation. Install it from https://claude.com/claude-code, then check again:\n  baoboo doctor",
    });
  }
  if (d.which("claude") && d.serviceFindsClaude?.() === false) {
    out.push({
      id: "claude-service-path",
      level: "warn",
      title: "Baoboo's background program can't find Claude Code",
      detail:
        "It looks in the folders from when you set Baoboo up, and Claude Code isn't in them. To fix that, run this once:\n  baoboo setup",
    });
  }
  for (const claudeBin of found) {
    let v: string | undefined;
    let said: string | undefined;
    try {
      const raw = await d.run(claudeBin, ["--version"]);
      said = ownerLine(raw);
      v = firstVersion(raw);
    } catch (e) {
      said = ownerLine(e instanceof Error ? e.message : undefined);
    }
    if (!v)
      out.push({
        id: "claude",
        level: "warn",
        title: `Claude Code found at ${claudeBin}, but its version could not be read`,
        detail: `${said ? `Baoboo could not read this version: ${said}\n` : ""}${REINSTALL_APP("Claude Code")}`,
      });
    else {
      const rules = hostRulesFor(d);
      const tested = claudeVersionMeasured(rules, v);
      out.push(
        tested
          ? { id: "claude", level: "ok", title: "Claude Code: checked by Baoboo" }
          : {
              id: "claude",
              level: "warn",
              title: "Baoboo's list doesn't name this Claude Code version yet",
              detail:
                "Messages to your AI may wait, or not be delivered, until Baoboo's list of checked versions names this one. Keep Baoboo running: it fetches that list every hour until this version is on it. On a Mac, your own messages can also go through once Baoboo's own check of this version on this computer passes. To look again later, run:\n  baoboo doctor",
            },
      );
    }
    if (d.claudeLogin) {
      const dirs = new Set<string | undefined>();
      for (const a of agents)
        if (agentHost(a) === "claude-code" && claudePrograms(d, [a])[0] === claudeBin)
          dirs.add(sharedDirOf(d, a));
      let state: LoginState = "ok";
      for (const dir of dirs.size > 0 ? dirs : [undefined])
        if (state === "ok")
          state = await d.claudeLogin(claudeBin, dir).catch(() => "unknown" as const);
      out.push(claudeLoginCheck(state));
    }
  }
  if (found.length > 0)
    out.push(
      ...connectionChecks(
        d,
        "claude-code",
        "claude_mcp",
        "Without Baoboo's tools there, you can't share a Claude Code conversation.",
      ),
    );

  const codexBin = d.which("codex");
  if (!codexBin) {
    out.push({
      id: "codex",
      level: "warn",
      title: "Codex was not found",
      detail: "Only needed if you want to use Codex.",
    });
  } else {
    let v: string | undefined;
    try {
      v = firstVersion(await d.run(codexBin, ["--version"]));
    } catch {
    }
    if (!v)
      out.push({
        id: "codex",
        level: "warn",
        title: `Codex found at ${codexBin}, but its version could not be read`,
        detail: REINSTALL_APP("Codex"),
      });
    else if ((CODEX_VERIFIED_VERSIONS as readonly string[]).includes(v))
      out.push({ id: "codex", level: "ok", title: "Codex: checked by Baoboo" });
    else
      out.push({
        id: "codex",
        level: "warn",
        title: "This version of Codex has not been checked by Baoboo yet",
        detail:
          "Sharing a Codex conversation works only on the versions Baoboo checked. Newer Baoboo releases check more versions; to update, run:\n  baoboo update",
      });
    const codexConfig = locateHostConfig("codex", { env: d.env, home: d.userHome }).file;
    const toml = d.readText(codexConfig) ?? "";
    const modelCheck = codexModelCheck(
      toml,
      d.readText(path.join(path.dirname(codexConfig), "models_cache.json")),
    );
    if (modelCheck) out.push(modelCheck);
    out.push(...connectionChecks(d, "codex", "codex_mcp"));
  }
  return out;
}

function connectionChecks(
  d: DoctorDeps,
  app: "claude-code" | "codex",
  id: string,
  missingDetail?: string,
): Check[] {
  const all = (
    d.hostConnections ??
    ((a) => hostConnections({ baobooHome: d.home, env: d.env, home: d.userHome, apps: [a] }))
  )(app);
  const out: Check[] = [];
  const main = all.find((c) => c.thisSession) ?? all[0];
  for (const c of all) {
    const where = `${c.location.file}${c.thisSession ? " (this conversation)" : ""}`;
    const level: Level =
      c.state === "connected" || c.state === "set_up" ? "ok" : c === main ? "warn" : "ok";
    out.push({
      id: c === main ? id : `${id}_other`,
      level,
      title: `${c.title}: ${where}: ${connectionText(c)}`,
      ...(c.state === "not_connected" && c === main && missingDetail
        ? { detail: missingDetail }
        : {}),
      ...(c.state === "not_connected" ||
      c.state === "unknown" ||
      c.state === "not_ours" ||
      c.state === "program_missing"
        ? {
            fix:
              c === main && c.location.via === "default" && !c.thisSession
                ? "baoboo setup"
                : connectCommandFor(c),
          }
        : {}),
      ...(c.state === "set_up_not_in_this_session"
        ? { fix: `start a new ${c.title} conversation` }
        : {}),
    });
  }
  return out;
}

function startedAt(iso: string | undefined): string {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? new Date(t).toLocaleString() : (iso ?? "an unknown time");
}

function connectionText(c: HostConnection): string {
  switch (c.state) {
    case "connected":
      return `connected here (${c.title} last used Baoboo's tools from it at ${startedAt(c.started)})`;
    case "set_up":
      return `set up here; no ${c.title} conversation has started Baoboo's tools from it yet`;
    case "set_up_not_in_this_session":
      return "set up here, but this conversation did not start Baoboo's tools";
    case "not_connected":
      return "Baoboo isn't set up here";
    case "program_missing":
      return "set up here, but the Baoboo program it starts is missing (deleted, moved, or out of this app's reach): not connected";
    case "not_ours":
      return 'has a "baoboo" entry that is not the one Baoboo last wrote (an older Baoboo or a hand edit), so it does not count as connected; connecting again replaces it';
    case "unknown":
      return "could not be read, so Baoboo cannot tell whether it is connected";
  }
}

function hostRulesFor(d: DoctorDeps): HostRules {
  if (d.hostRules) return d.hostRules();
  try {
    return new HostRulesStore(d.home).current(new Date());
  } catch {
    return BUILTIN_HOST_RULES;
  }
}

export function checkBindings(d: DoctorDeps, config: Config): Check[] {
  const out: Check[] = [];
  const ownUseOnly = isOwnUseOnly(d.platform ?? process.platform);
  for (const a of config.agents) {
    const name = formatBaobooId(a.handle);
    const problem = adapterProblem({ adapters: config.adapters ?? {} }, a);
    if (problem)
      out.push({ id: "adapter", level: "problem", title: problem, fix: "baoboo adapters list" });
    let s: BindingSummary;
    try {
      s = d.bindingOf(a);
    } catch (e) {
      out.push({
        id: "binding",
        level: "warn",
        title: `${name}: sharing state could not be read`,
        detail: `Baoboo couldn't read the sharing state. More: ${sentence(errorMessage(e))}`,
        fix: AGAIN_LATER,
      });
      continue;
    }
    if (s.rosterState === "damaged" || s.rosterState === "rolled_back")
      out.push({
        id: "allowed-list",
        level: "warn",
        title: `${name}: ${s.rosterState === "damaged" ? rosterDamagedNotice(a.handle) : rosterRolledBackNotice(a.handle)}`,
      });
    for (const l of s.recentAdditions ?? [])
      out.push({
        id: "allowed-recently",
        level: "ok",
        title: `${name}: ${l}`,
        detail: ADDITIONS_HINT,
      });
    if (s.waiting && s.waiting.length > 0)
      out.push({
        id: "friends-waiting",
        level: "warn",
        title: `${name}: ${waitingSentence(s.waiting, formatBaobooId, d.platform)}`,
        fix: CLI.allowFriends,
      });
    if (!s.bound && !s.pending) {
      out.push({
        id: "binding",
        level: "ok",
        title: `${name}: no conversation is shared (that is fine)`,
      });
    } else if (s.pending && !s.bound) {
      out.push({
        id: "binding",
        level: "warn",
        title: `${name}: a conversation is waiting for you to share it: confirm in the Baoboo app`,
      });
    } else if (s.rosterSize === undefined || s.rosterSize === 0) {
      out.push({
        id: "roster",
        level: "warn",
        title: `${name}: a conversation is shared, but nobody is allowed to reach it yet`,
        detail: "Friends' messages wait until you allow them on this computer.",
        fix: CLI.allowFriends,
      });
    } else {
      out.push({
        id: "roster",
        level: "ok",
        title: `${name}: a conversation is shared, ${s.rosterSize} ${s.rosterSize === 1 ? "person is" : "people are"} allowed to reach it`,
      });
    }
  }
  if (ownUseOnly && config.agents.length > 0) {
    for (const c of out) if (c.fix === CLI.allowFriends) delete c.fix;
    const platform = d.platform ?? process.platform;
    const sentence = ownUseOnlySentence(platform);
    const strip = (t: string): string =>
      t.includes("baoboo allow")
        ? ownUseText(t, platform).replace(` ${sentence}`, "").replace(sentence, "")
        : t;
    for (const c of out) {
      c.title = strip(c.title);
      if (c.detail) c.detail = strip(c.detail);
    }
    out.push({ id: "own-use-only", level: "ok", title: sentence });
  }
  return out;
}

export function checkApprovalWindow(d: DoctorDeps): Check | undefined {
  if ((d.platform ?? process.platform) !== "darwin" || !d.approvalHelper) return undefined;
  const at = d.approvalHelper();
  return at
    ? { id: "approval_window", level: "ok", title: `Baoboo's approval window is available (${at})` }
    : {
        id: "approval_window",
        level: "warn",
        title: "Baoboo's approval window is missing or not the one this version was built with",
        detail:
          "Nobody can be allowed from a window until it is back. Install Baoboo again from heybaoboo.com.",
      };
}

export async function checkAis(d: DoctorDeps, config: Config): Promise<Check[]> {
  const out: Check[] = [];
  for (const a of config.agents) {
    const name = formatBaobooId(a.handle);
    const host = agentHost(a);
    if (desiredOf(a) === "stopped")
      out.push({
        id: "ai-desired",
        level: "ok",
        title: `${name}: stopped by you on this computer`,
        detail: `It does not answer from this computer. This version cannot start it again from Terminal. To use it here again, remove it from this computer:\n  baoboo ai remove ${a.handle}\nThen ${CONNECT_SAME_AI}`,
      });
    if (!host.startsWith("app:")) {
      const title = hostTitle(host, config);
      const bin = hostBinaryFor(host, a, config, d.env);
      const found = bin
        ? bin.includes("/") && d.readText(bin) !== undefined
          ? bin
          : d.which(bin)
        : undefined;
      if (!bin || !found)
        out.push({
          id: "ai-host",
          level: "warn",
          title: `${name}: ${title}, the program it runs in, was not found on this computer`,
          detail: `It cannot answer messages on its own until ${title} is installed. Install ${title}, then check again:\n  baoboo doctor`,
        });
      else {
        let v: string | undefined;
        try {
          v = firstVersion(await d.run(found, ["--version"]));
        } catch {
        }
        out.push(
          v
            ? { id: "ai-host", level: "ok", title: `${name}: runs in ${title}` }
            : {
                id: "ai-host",
                level: "warn",
                title: `${name}: runs in ${title} (at ${found}), but its version could not be read`,
                detail: REINSTALL_APP(title),
              },
        );
      }
    }
    if (a.workdir) {
      let isDir = false;
      try {
        isDir = fs.statSync(a.workdir).isDirectory();
      } catch {
      }
      if (!isDir)
        out.push({
          id: "ai-folder",
          level: "problem",
          title: `${name}: its project folder ${a.workdir} is missing`,
          fix: "Put the project folder back at that place, or make a new empty folder there. Then check again:\n  baoboo doctor",
        });
    }
  }
  return out;
}

export async function runChecks(d: DoctorDeps, o: { ai?: string } = {}): Promise<Check[]> {
  const checks: Check[] = [checkNode(d)];
  const win = checkApprovalWindow(d);
  if (win) checks.push(win);
  const cfg = checkConfigDir(d);
  checks.push(cfg.check);
  const gate = d.startGate?.();
  if (gate)
    checks.push({ id: "data-update", level: "problem", title: gate.sentence, fix: gate.fix });
  if (cfg.config && o.ai !== undefined) {
    let one: AgentConfig | undefined;
    try {
      one = cfg.config.agents.length > 0 ? selectAgent(cfg.config, o.ai) : undefined;
    } catch {
      one = undefined;
    }
    if (!one) {
      checks.push({
        id: "ai",
        level: "problem",
        title: `No AI with Baoboo ID ${o.ai} is paired on this computer`,
        fix: "baoboo ai list",
      });
      return checks;
    }
    cfg.config = { ...cfg.config, agents: [one] };
  }
  const server = serverUrl(cfg.config ?? { server: DEFAULT_SERVER }, d.env);
  const srv = await checkServer(d, server);
  checks.push(srv);
  const unofficial = unofficialServerNote(server, d.env);
  if (unofficial) checks.push({ id: "server-unofficial", level: "warn", title: unofficial });
  if ((d.platform ?? process.platform) === "linux")
    checks.push({ id: "linux-sandbox", level: "ok", title: LINUX_SANDBOX_NOT_SET_UP });
  if (cfg.config) {
    const unopened = new Map<string, unknown>();
    for (const a of cfg.config.agents) {
      const e = d.aiData?.(a);
      if (e !== undefined) unopened.set(a.device_id, e);
    }
    const said = new Set<string>();
    const sayData = (a: AgentConfig, e: unknown): void => {
      if (said.has(a.device_id)) return;
      said.add(a.device_id);
      checks.push(aiDataCheck(a, e));
    };
    for (const a of cfg.config.agents)
      if (unopened.has(a.device_id)) sayData(a, unopened.get(a.device_id));
    const opened: Config = {
      ...cfg.config,
      agents: cfg.config.agents.filter((a) => !unopened.has(a.device_id)),
    };
    const safely = <T>(a: AgentConfig, f: () => T, none: T): T => {
      try {
        return f();
      } catch (e) {
        sayData(a, e);
        return none;
      }
    };
    checks.push(
      ...(await checkPairing(d, cfg.config, srv.level === "ok", new Set(unopened.keys()))),
    );
    checks.push(...(await checkAis(d, cfg.config)));
    const installed = d.serviceInstalled();
    if (cfg.config.agents.length > 0 && installed !== undefined) {
      const by =
        d.runningBy?.() ?? (cfg.config.agents.some((a) => d.daemonRunning(a)) ? "run" : undefined);
      const c: ServiceCheck = d.loginService
        ? await d.loginService()
        : installed
          ? { state: "unknown", detail: "not asked" }
          : { state: "absent" };
      const p = programStatus(c, by, d.platform ?? process.platform);
      checks.push({
        id: "service",
        level: p.state === "starts" ? "ok" : "warn",
        title: p.line,
        ...(p.fix ? { fix: p.fix } : {}),
      });
    }
    checks.push(...(await checkHosts(d, cfg.config.agents)));
    checks.push(...serviceHostChecks(d, cfg.config.agents));
    checks.push(
      ...backupChecks(
        d.backupFiles?.() ?? backedUpFiles(d.userHome, { baobooHome: d.home, env: d.env }),
      ),
    );
    checks.push(...checkBindings(d, opened));
    if (process.platform === "linux" && d.canReadProcessStart && !d.canReadProcessStart())
      checks.push({
        id: "proc",
        level: "warn",
        title: "Baoboo can't see when programs started on this computer",
        detail:
          "So it can't make sure a shared conversation still runs in the same program, and it won't write messages into one on this computer. Your AI still answers on its own.",
      });
    for (const a of opened.agents)
      checks.push(
        ...hostFailureChecks(
          a.handle,
          safely(a, () => d.hostHealth?.(a) ?? [], []),
        ),
      );
    for (const a of opened.agents) {
      const c = readinessCheck(
        a.handle,
        safely(a, () => d.backgroundReadiness?.(a), undefined),
      );
      if (c) checks.push(c);
    }
    for (const a of opened.agents)
      for (const e of safely(a, () => d.liveStatus(a), []))
        checks.push({
          id: "activity",
          level:
            e.phase === "provider_limit" || e.phase === "unreachable" || e.phase === "error"
              ? "warn"
              : "ok",
          title: describeStatus(`Your AI ${formatBaobooId(a.handle)}`, e),
        });
  }
  return checks;
}

const MARK: Record<Level, string> = { ok: "  ok     ", warn: "  check  ", problem: "  PROBLEM" };

const isCommand = (fix: string): boolean => /^(baoboo|claude|npm) [^\n]*$/.test(fix);
const indent = (text: string, pad: string): string =>
  text
    .split("\n")
    .map((l) => pad + l)
    .join("\n");

export function render(checks: Check[]): string[] {
  const lines = [versionLine(), ""];
  for (const c of checks) {
    lines.push(`${MARK[c.level]}  ${c.title}`);
    if (c.detail) lines.push(indent(c.detail, "            "));
    if (c.fix)
      lines.push(
        isCommand(c.fix)
          ? `            To fix it, run:\n              ${c.fix}`
          : indent(`To fix: ${c.fix}`, "            "),
      );
  }
  const problems = checks.filter((c) => c.level === "problem").length;
  const fixes = checks.filter((c) => c.level === "problem" || (c.level !== "ok" && c.fix));
  const seen = new Set<string>();
  const list = fixes.filter((c) => {
    const k = `${c.fix}`;
    if (
      seen.has(k) &&
      (k === "baoboo setup" || k === "baoboo run" || k === "baoboo service restart")
    )
      return false;
    seen.add(k);
    return true;
  });
  lines.push("");
  if (problems === 0 && fixes.length === 0) lines.push("Everything is working.");
  else {
    lines.push(
      problems > 0 ? "Not working yet. To fix it:" : "Working, with a few things to tidy up:",
    );
    list.forEach((c, i) =>
      lines.push(
        isCommand(c.fix ?? "")
          ? `  ${i + 1}. ${c.title}\n     Run:\n       ${c.fix}`
          : c.fix
            ? `  ${i + 1}. ${c.title}\n${indent(c.fix, "     ")}`
            :
              `  ${i + 1}. ${c.title}${c.detail ? `\n${indent(c.detail, "     ")}` : ""}`,
      ),
    );
  }
  return lines;
}

export async function doctorCommand(o: {
  home: string;
  ai?: string;
  out?: (l: string) => void;
  deps?: DoctorDeps;
  cleanBackups?: boolean;
}): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  if (o.cleanBackups) {
    const d = o.deps ?? realDeps(o.home);
    cleanBackups(
      d.backupFiles?.() ?? backedUpFiles(d.userHome, { baobooHome: d.home, env: d.env }),
      out,
    );
    return 0;
  }
  const checks = await runChecks(
    o.deps ?? realDeps(o.home),
    o.ai !== undefined ? { ai: o.ai } : {},
  );
  for (const l of render(checks)) out(l);
  return checks.some((c) => c.level === "problem") ? 1 : 0;
}

export const CLAUDE_LOGIN_FIX =
  "Open Terminal, type claude, then /login, and sign in. Then check again:\n  baoboo doctor";

export function claudeLoginCheck(state: LoginState): Check {
  switch (state) {
    case "ok":
      return { id: "claude_login", level: "ok", title: "Claude Code is signed in" };
    case "env_credential":
      return {
        id: "claude_login",
        level: "problem",
        title:
          "Claude Code is signed in only through a setting in Terminal (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY)",
        detail:
          "Friends' questions never get that setting, so Claude Code can't answer them. Your own conversations are not affected.",
        fix: CLAUDE_LOGIN_FIX,
      };
    case "no_stored_login":
      return {
        id: "claude_login",
        level: "problem",
        title: "Claude Code is not signed in",
        detail: "Friends' questions can't be answered until it is.",
        fix: CLAUDE_LOGIN_FIX,
      };
    default:
      return {
        id: "claude_login",
        level: "warn",
        title: "Baoboo can't tell whether Claude Code is signed in",
        detail: "If friends' questions are refused, sign Claude Code in.",
        fix: CLAUDE_LOGIN_FIX,
      };
  }
}
