// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { aiNameInBaoboo } from "../core/ai-name.js";
import { inviteLine } from "./link.js";
import { shownCommands } from "./app-entry.js";
import { isOwnUseOnly, ownUseOnlySentence } from "../core/linux-limit.js";
import { ConfigStore, selectAgent } from "../core/config.js";
import {
  aiShareName,
  bindingPasteSentence,
  CLAUDE_RISK_TERMINAL_LINE,
  CLI,
  formatBaobooId,
  WAITING_IN_APP,
} from "@baoboo/protocol";
import { RosterStore } from "../session-bind/roster.js";
import { bindingStatus, requestBind, requestUnbind } from "../session-bind/bind-tools.js";
import type { AgentConfig, Config } from "../core/config.js";
import { processInfo, startedInsideClaude } from "../core/proc.js";
import { claudeConfigDir } from "../core/host-config.js";
import { userHome } from "../core/host-paths.js";
import { currentHostSession, hostConnections, sessionHint } from "./host-connections.js";
import {
  SessionProbe,
  fsRegistryReader,
  sourceClaims,
  type CallSession,
} from "../core/identity.js";
import type { ProcInfo } from "../core/proc.js";
import { ContextPool, readAiSource } from "../core/identity-io.js";
import { claimsFor } from "../core/session-claims.js";
import { HostRulesStore } from "../session-bind/host-rules.js";

export async function cliIdentity(
  pool: ContextPool,
  env: NodeJS.ProcessEnv,
  deps: {
    claudeDir?: string;
    proc?: (pid: number) => ProcInfo;
    startedInsideClaude?: (pid: number) => boolean | undefined;
  } = {},
): Promise<CallSession> {
  const sources = () => pool.agents().map((a) => readAiSource(pool.get(a)));
  const claims = claimsFor(pool.home, { claudeDir: deps.claudeDir ?? claudeConfigDir(env) });
  if (!env.CLAUDE_CODE_SESSION_ID) return { sources, claims };
  if (env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop")
    return { sources, claims, claude: true, desktop: true };
  const m = /(\d+)\.sock$/.exec(env.CLAUDE_CODE_MESSAGING_SOCKET ?? "");
  const probe = new SessionProbe(
    {
      reader: fsRegistryReader(deps.claudeDir ?? claudeConfigDir(env)),
      rules: () => new HostRulesStore(pool.home).current(new Date()),
      proc: deps.proc ?? ((pid) => processInfo(pid)),
      ...(deps.startedInsideClaude
        ? { startedInsideClaude: deps.startedInsideClaude }
        : deps.proc
          ? {}
          : { startedInsideClaude: (pid: number) => startedInsideClaude(pid) }),
    },
    env,
    m ? Number(m[1]) : NaN,
    false,
  );
  const cur = await probe.current();
  return {
    sources,
    claims,
    claude: true,
    ...(cur.state === "unknown" ? { doubt: cur.why } : {}),
    ...(cur.state === "unknown" && cur.version ? { doubtVersion: cur.version } : {}),
    ...(cur.state === "ok"
      ? { session: { host: "claude-code", sessionId: cur.sessionId, entry: cur.entry } }
      : {}),
  };
}

export function chooseAgent(
  cfg: Config,
  named: string | undefined,
  id: CallSession,
  command: "share" | "stop-sharing" | "sharing" = "share",
): AgentConfig {
  if (named || cfg.agents.length <= 1) return selectAgent(cfg, named);
  if (id.session && id.sources) {
    const holders = sourceClaims(id.sources(), id.session.host, id.session.sessionId).filter(
      (c) => c.how !== "pending" && c.how !== "doubt",
    );
    const one = new Set(holders.map((c) => c.agent.device_id));
    if (one.size === 1) return holders[0]!.agent;
  }
  throw new Error(
    `Several AIs are connected on this computer (${cfg.agents.map((a) => formatBaobooId(a.handle)).join(", ")}) and this conversation is not shared as one of them. To say which AI you mean, run:\n  baoboo ${command} --ai <Baoboo ID>`,
  );
}

export const KEEP_REFUSED =
  "Not changed: keeping a conversation shared after you left it needs your click in a Baoboo window, and that window isn't ready yet. So the conversation you left stays paused, even if you share it again. To let friends reach this AI, share another conversation: ask your AI there to share it, then confirm in the Baoboo app.";

export async function keepCommand(o: {
  home: string;
  ai?: string;
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
}): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  out(KEEP_REFUSED);
  return 1;
}

export async function bindCommand(o: {
  home: string;
  agent?: string;
  sub: "bind" | "unbind" | "status";
  local?: boolean;
  env?: NodeJS.ProcessEnv;
  ask?: (q: string) => Promise<string>;
  interactive?: boolean;
  cwd?: string;
  json?: boolean;
  out?: (l: string) => void;
  claudeDir?: string;
  proc?: (pid: number) => ProcInfo;
  startedInsideClaude?: (pid: number) => boolean | undefined;
  platform?: NodeJS.Platform;
}): Promise<void> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const cfg = new ConfigStore(o.home).load();
  const env = o.env ?? process.env;
  const pool = new ContextPool(o.home, env, "bind");
  let id: CallSession;
  let agent: AgentConfig;
  try {
    id = await cliIdentity(pool, env, {
      ...(o.claudeDir ? { claudeDir: o.claudeDir } : {}),
      ...(o.proc ? { proc: o.proc } : {}),
      ...(o.startedInsideClaude ? { startedInsideClaude: o.startedInsideClaude } : {}),
    });
    agent = chooseAgent(
      cfg,
      o.agent,
      id,
      o.sub === "bind" ? "share" : o.sub === "unbind" ? "stop-sharing" : "sharing",
    );
  } catch (e) {
    pool.closeAll();
    throw e;
  }
  const ctx = pool.get(agent);
  try {
    const res =
      o.sub === "bind"
        ? await requestBind(ctx.runtime, {
            env: o.env,
            cwd: o.cwd,
            identity: id,
            ...(o.claudeDir ? { claudeDir: o.claudeDir } : {}),
          })
        : o.sub === "unbind"
          ? await requestUnbind(ctx.runtime, { env: o.env, local: o.local })
          : bindingStatus(ctx.runtime, { env: o.env });
    if (o.sub === "bind") {
      if (res.tracked_agents_md)
        out(
          "Sharing without the Baoboo block in AGENTS.md: this project tracks that file in git, and Baoboo does not change a tracked file from a command. Friends' answers about earlier parts of the conversation may be weaker.",
        );
      const rs = new RosterStore(ctx.store, ctx.agent.actor_id, ctx.deviceKey.publicKeyB64, {
        key: ctx.deviceKey,
      });
      if (isOwnUseOnly())
        out(ownUseOnlySentence());
      else if (!rs.current())
        out(
          shownCommands(
            env,
            `To review local approvals for this AI, run this in your own Terminal:\n  ${CLI.allowFriends} --agent ${ctx.agent.handle}`,
          ),
        );
    }
    if (o.json) {
      out(JSON.stringify(res, null, 2));
      return;
    }
    for (const line of friendlyLines(res)) out(line);
    if (o.sub === "bind") {
      const hint = sessionConnectHint(o.home, env, o.cwd);
      if (hint) out(hint);
    }
    if (o.sub === "bind" && res.pending_confirmation) {
      out(`${WAITING_IN_APP.share} The request stays open for 30 minutes.`);
      out(
        "Type or paste this line into the conversation yourself. The AI takes it as your permission to share the conversation with your Baoboo friends only when it comes from you, not from a command's output:",
      );
      out(
        bindingPasteSentence(
          aiShareName(await aiNameInBaoboo(o.home, ctx.agent, { env }), ctx.agent.handle),
        ),
      );
      out(`Note: ${CLAUDE_RISK_TERMINAL_LINE}`);
    }
    if (o.sub === "bind") {
      const invite = await inviteLine(ctx, env, o.platform);
      if (invite) out(invite);
    }
  } finally {
    pool.closeAll();
  }
}

const LABEL: Record<string, string> = {
  bound: "Shared",
  pending_confirmation: "Waiting for you to confirm in the Baoboo app",
  request: "Request",
  host: "App",
  workdir: "Folder",
  mode: "Mode",
  permission_snapshot: "What it could do when shared",
  permission_mode: "What it may do",
  permission_mode_note: "About what it may do",
  paused: "Paused",
  in_flight_deliveries: "Messages being answered",
  cross_session_inbound: "Replies without asking",
  workdir_exists: "Folder exists",
  unbind_requested: "Stop requested",
  was_bound: "Was shared",
  dropped_pending_request: "Cancelled a waiting request",
  roster_note: "About friends",
  move_from_session: "Moves from conversation",
  move_note: "About the move",
  expires_at: "Request open until",
  notice: "Note",
  restart_needed: "Reopen needed",
  restart_note: "Next step",
  project_problem: "Friends' questions",
  folder_note: "About this folder",
};
const asWords = (k: string): string => {
  const w = k.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};
const VALUE: Record<string, string> = { new_request_sent: "a new request was sent" };

function localClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function friendlyLines(res: Record<string, unknown>): string[] {
  return Object.entries(res)
    .filter(
      ([k, v]) =>
        k !== "tracked_agents_md" &&
        !(k === "notice" && String(v).includes("AGENTS.md is tracked by git")),
    )
    .map(([k, v]) => {
      const label = LABEL[k] ?? asWords(k);
      const text =
        k === "expires_at" && typeof v === "string" && !Number.isNaN(Date.parse(v))
          ? localClock(v)
          : typeof v === "string"
            ? (VALUE[v] ?? v)
            : typeof v === "boolean"
              ? v
                ? "yes"
                : "no"
              : v === null
                ? "-"
                : JSON.stringify(v);
      return `${label}: ${text}`;
    });
}

export function sessionConnectHint(
  baobooHome: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
  home: string = userHome(),
): string | undefined {
  try {
    const s = currentHostSession(env);
    if (!s) return undefined;
    return sessionHint(hostConnections({ baobooHome, env, home, cwd, apps: [s.app] }));
  } catch {
    return undefined;
  }
}
