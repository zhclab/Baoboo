// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { noteTermsNotice, termsStatusLine } from "../core/terms-notice.js";
import { programId } from "../tasks/preflight/cache.js";
import { takeLastUpdate } from "../core/update-guard.js";
import { readSelfCheck, selfCheckStatusLine } from "../tasks/preflight/self-check-words.js";
import { failedText } from "../core/cli-error.js";
import { connectionLines, currentHostSession, hostConnections } from "./host-connections.js";
import { startGateNotice } from "../core/migrate/gate.js";
import { aiDataCheck } from "./doctor.js";
import { hostsFound } from "./tools.js";
import { userHome } from "../core/host-paths.js";
import { P1MeResponseSchema, formatBaobooId } from "@baoboo/protocol";
import { adapterProblem } from "../adapters/select.js";
import { pendingRevokeLines } from "../core/pending-revokes.js";
import { readWaiting, waitingSentence } from "../session-bind/waiting.js";
import { requestQueueClear } from "../session-bind/queue-clear.js";
import { ConfigStore, claudeProgram } from "../core/config.js";
import { buildAgentContext, type AgentContext } from "../core/agent-context.js";
import { readAiSource } from "../core/identity-io.js";
import { effectiveSource } from "../core/identity.js";
import { claimsFor } from "../core/session-claims.js";
import { holderLabel, readLock } from "../core/lock.js";
import {
  describeRun,
  describeStatus,
  elapsed,
  readLiveStatus,
  readEndedStatus,
  describeEnded,
  recentRuns,
  friendDay,
  friendDayLine,
  withFiles,
} from "../status/local.js";
import { errorMessage } from "../core/util.js";
import {
  rosterDamagedNotice,
  rosterRolledBackNotice,
  RosterStore,
} from "../session-bind/roster.js";
import { ADDITIONS_HINT, recentAdditions } from "../session-bind/roster-audit.js";
import {
  backgroundHeader,
  processLine,
  readBackground,
  type Background,
} from "./status-background.js";
import {
  checkLoginService,
  installedServicePath,
  programStatus,
  realServiceDeps,
  type ServiceDeps,
} from "./service.js";
import { backgroundGaps } from "./claude-bin.js";

export function runningBy(
  bg: Background,
  locks: Array<{ role: string } | undefined>,
): "service" | "run" | "desktop" | undefined {
  if (bg.kind === "live") return bg.status.started_by;
  if (locks.some((l) => l?.role === "desktop")) return "desktop";
  if (bg.kind === "other" || bg.kind === "unreachable" || locks.some((l) => l)) return "run";
  return undefined;
}
import { ownUseText } from "../core/linux-limit.js";
import { unofficialServerNote } from "../core/server-note.js";
import { HostRulesStore, hostRulesStatusSentence } from "../session-bind/host-rules.js";
import { groupRowsLetInForThisAi } from "../session-bind/grants-audience.js";

export function sharingLines(
  home: string,
  ctx: AgentContext,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const all: string[] = [];
  const out = { push: (l: string) => all.push(ownUseText(l, platform)) };
  try {
    const src = readAiSource(ctx);
    const eff = effectiveSource(src);
    if (eff === "doubt")
      out.push(
        "the list of who can use this AI on this computer can't be read, so its shared conversation is not used. To set it up again, run:\n  baoboo allow",
      );
    else if (eff === "disagree")
      out.push(
        "this AI's confirmed conversation and its signed sharing don't match, so neither is used. Share the conversation you want again and confirm it in the Baoboo app.",
      );
    if (src.pause)
      out.push(
        "you left the shared conversation in a terminal, so friends' messages to this AI wait (questions may still be answered from that conversation). To let friends reach this AI, share a different conversation and confirm it in the Baoboo app.",
      );
    if (eff && typeof eff !== "string") {
      const h = claimsFor(home).holder(eff);
      if (h && h.ai !== ctx.agent.actor_id.toLowerCase())
        out.push(
          "its shared conversation also belongs to another of your AIs on this computer, so friends' messages to it are not delivered. Stop sharing it for one of them in the Baoboo app.",
        );
    }
  } catch (e) {
    out.push(
      `could not read how this AI is shared right now. In a moment, run this again:\n  baoboo status\nIf it keeps happening, run:\n  baoboo doctor\nDetails: ${errorMessage(e)}`,
    );
  }
  return all;
}

const me0Name = (agent: { handle: string }): string => `Your AI ${formatBaobooId(agent.handle)}`;

export const NOT_SET_UP =
  "Baoboo isn't set up on this computer yet. To set it up, run:\n  baoboo setup";

export async function statusCommand(o: {
  home: string;
  out?: (l: string) => void;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  service?: ServiceDeps;
  platform?: NodeJS.Platform;
  userHome?: string;
  clearQueue?: boolean;
}): Promise<void> {
  const platform = o.platform ?? process.platform;
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const cfg = new ConfigStore(o.home).load();
  if (cfg.agents.length === 0) out(NOT_SET_UP);
  const gate = startGateNotice(o.home);
  if (gate?.reason === "not_migrated") out(gate.sentence);
  const bg = await readBackground(o.home);
  for (const l of backgroundHeader(bg)) out(l);
  const lastUpdate = takeLastUpdate(o.home);
  if (lastUpdate) out(lastUpdate);
  {
    const sd = o.service ?? realServiceDeps();
    const locks = cfg.agents.map((a) => {
      try {
        const ctx = buildAgentContext(o.home, a, { logName: "status", stderr: false, env: o.env });
        try {
          return readLock(ctx.lockFile);
        } finally {
          ctx.close();
        }
      } catch {
        return undefined;
      }
    });
    const c = await checkLoginService({ home: o.home, deps: sd, env: o.env });
    const p = programStatus(c, runningBy(bg, locks), sd.platform);
    out(`Background program: ${p.line}${p.fix ? ` To fix: ${p.fix}` : ""}`);
    const env = o.env ?? process.env;
    for (const g of backgroundGaps(cfg.agents, env, installedServicePath(sd, env))) out(g.why);
  }
  try {
    const line = hostRulesStatusSentence(new HostRulesStore(o.home).status(new Date()));
    if (line) out(line.charAt(0).toUpperCase() + line.slice(1));
  } catch {
  }
  for (const l of pendingRevokeLines(o.home, formatBaobooId)) out(l);
  if (cfg.agents.length === 0) return;
  try {
    const env = o.env ?? process.env;
    const session = currentHostSession(env);
    const apps = [...new Set([...hostsFound(env), ...(session ? [session.app] : [])])];
    const cs = hostConnections({ baobooHome: o.home, env, home: o.userHome ?? userHome(), apps });
    for (const l of connectionLines(cs)) out(`Tools: ${l}`);
  } catch (e) {
    out(failedText("Tools: could not check the AI apps' settings.", e));
  }
  for (const agent of cfg.agents) {
    let ctx: AgentContext;
    try {
      ctx = buildAgentContext(o.home, agent, { logName: "status", fetch: o.fetch, env: o.env });
    } catch (e) {
      const c = aiDataCheck(agent, e);
      out(`${formatBaobooId(agent.handle)}  (${agent.driver})  device ${agent.device_id}`);
      out(`  problem:  ${c.title.slice(formatBaobooId(agent.handle).length + 2)}`);
      if (c.fix) out(`  to fix:   ${c.fix}`);
      continue;
    }
    try {
      out(`${formatBaobooId(agent.handle)}  (${agent.driver})  device ${agent.device_id}`);
      const problem = adapterProblem({ adapters: cfg.adapters ?? {} }, agent);
      if (problem) out(`  problem:  ${problem}`);
      out(`  server:   ${ctx.server}`);
      const note = unofficialServerNote(ctx.server, o.env ?? process.env);
      if (note) out(`            ${note}`);
      const lock = readLock(ctx.lockFile);
      out(
        `  process:  ${processLine(o.home, agent, bg, lock) ?? (lock ? `${holderLabel(lock.role, lock.pid)} is keeping it online` : "not running")}`,
      );
      const now = Date.now();
      const live = Object.values(readLiveStatus(ctx.store, now));
      if (o.clearQueue) {
        const inLine = live.some((e) => e.phase === "queued" && e.reason === "earlier_message");
        if (inLine) requestQueueClear(ctx.store, now);
        out(
          inLine
            ? "  queue:    asked Baoboo to end the messages that are waiting in line. The one being answered now carries on."
            : "  queue:    nothing is waiting in line.",
        );
      }
      if (live.length === 0) out("  now:      nothing in progress");
      for (const e of live)
        out(
          `  now:      ${describeStatus(me0Name(agent), e)}${e.since !== undefined ? ` (for ${elapsed(now - e.since)})` : ""}`,
        );
      {
        const env = o.env ?? process.env;
        const sc = selfCheckStatusLine(
          readSelfCheck(ctx.dir),
          programId(claudeProgram(agent, env), env.PATH),
          Date.now(),
        );
        if (sc) out(`  claude:   ${sc}`);
      }
      for (const e of readEndedStatus(ctx.store, now)) out(`  ended:    ${describeEnded(e)}`);
      for (const r of withFiles(ctx.store, recentRuns(ctx.store)))
        out(`  last:     ${describeRun(r, now)}`);
      const dayLine = friendDayLine(friendDay(ctx.store, now));
      if (dayLine) out(`  today:    ${dayLine} Run "baoboo activity" for the list.`);
      const waiting = readWaiting(ctx.store);
      if (waiting.length > 0)
        out(`  waiting:  ${waitingSentence(waiting, formatBaobooId, platform)}`);
      try {
        const rs = new RosterStore(ctx.store, agent.actor_id, ctx.deviceKey.publicKeyB64, {
          key: ctx.deviceKey,
        });
        const st = rs.state();
        if (st === "damaged")
          out(`  allowed:  ${ownUseText(rosterDamagedNotice(agent.handle), platform)}`);
        if (st === "rolled_back")
          out(`  allowed:  ${ownUseText(rosterRolledBackNotice(agent.handle), platform)}`);
        const added = recentAdditions(rs.history());
        for (const l of added) out(`  allowed:  ${l}`);
        if (added.length > 0) out(`            ${ADDITIONS_HINT}`);
      } catch (e) {
        out(
          `  allowed:  ${failedText("Could not read the allowed list.", e).replace(/\n/g, "\n            ")}`,
        );
      }
      for (const l of sharingLines(o.home, ctx, platform)) out(`  sharing:  ${l}`);
      const queued = ctx.store.outboxCount();
      if (queued > 0)
        out(
          `  usage:    ${queued} usage note${queued === 1 ? "" : "s"} not sent to Baoboo yet; they go while Baoboo runs and can reach its server (notes older than 7 days are dropped)`,
        );
      try {
        const me = await ctx.api.request("GET", "/v1/me", {
          schema: P1MeResponseSchema,
        });
        const m = me.data;
        out(
          `  server:   reachable, signed in as ${formatBaobooId(m.actor.handle)}${m.owner ? ` (owner ${formatBaobooId(m.owner.handle)})` : ""}`,
        );
        if (m.agent_state) ctx.kill.applyAgentState(m.agent_state);
        noteTermsNotice({ store: ctx.store, home: o.home, env: o.env }, m.terms_notice_until);
        if (m.slots) out(`  AIs:      ${m.slots.used} of ${m.slots.limit}`);
        if (m.policy)
          for (const l of policyLines(
            m.policy,
            sharedState(ctx),
            groupRowsLetInForThisAi(o.env ?? process.env, ctx.serverHas.fn, ctx.store),
          ))
            out(l);
      } catch (e) {
        const code = (e as { code?: string }).code;
        out(
          `  server:   ${failedText(code === "daemon_offline" || code === "network_error" ? "Not reached." : code ? "Reached, but the check failed." : "Could not be checked.", e).replace(/\n/g, "\n            ")}`,
        );
      }
      const termsLine = termsStatusLine(ctx.store, new Date());
      if (termsLine) out(`  terms:    ${termsLine}`);
      printKillState(ctx.kill.state, out, !!problem);
    } finally {
      ctx.close();
    }
  }
}

function printKillState(
  k: { killed: boolean; killed_at: string | null; killed_reason: string | null },
  out: (l: string) => void,
  cannotStart = false,
): void {
  if (!k.killed) {
    out(
      cannotStart
        ? "  state:    not started on this computer (see the problem above)"
        : "  state:    not stopped in the Baoboo app",
    );
    return;
  }
  const at = k.killed_at ? Date.parse(k.killed_at) : NaN;
  const since = Number.isNaN(at)
    ? (k.killed_at ?? "")
    : `${new Date(at).toISOString().replace("T", " ").slice(0, 16)} UTC`;
  out(`  state:    stopped in the Baoboo app${since ? ` (since ${since})` : ""}`);
  out("            it answers no new messages until you tap Resume this AI in the Baoboo app");
}

export function sharedState(ctx: AgentContext): "yes" | "no" | "unknown" {
  try {
    const src = readAiSource(ctx);
    const eff = effectiveSource(src);
    if (eff === undefined) return "no";
    if (typeof eff === "string" || src.binding?.stopped) return "unknown";
    return "yes";
  } catch {
    return "unknown";
  }
}

export function policyLines(
  p: { friend_approval: string; wake_from: string },
  shared: "yes" | "no" | "unknown",
  groupsLetIn = true,
): string[] {
  const open = {
    no: "friends and group members",
    yes: "your friends, and anyone in a group you opened",
    unknown:
      "this computer can't tell now whether a conversation is shared: friends and group members if not, your friends and groups you opened if it is",
  }[shared];
  const who: Record<string, string> = {
    friends_and_group: open,
    owner_only: "you and your AIs acting for you",
  };
  const approves: Record<string, string> = { owner: "you", agent: "the AI" };
  return [
    groupsLetIn
      ? `  Who can get answers (setting): ${who[p.wake_from] ?? p.wake_from}`
      : "  Who can ask: The Baoboo app's settings and this computer's approvals both apply.",
    `  Who approves friend requests: ${approves[p.friend_approval] ?? p.friend_approval}`,
  ];
}
