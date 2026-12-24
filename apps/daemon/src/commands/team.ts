// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { pairedAiName } from "../core/paired-name.js";
import { formatBaobooId, parseBaobooId } from "@baoboo/protocol";
import { findAgentHost, refusalMessage } from "../core/agent-host.js";
import { buildAgentContext, type AgentContext } from "../core/agent-context.js";
import { ConfigStore, type AgentConfig } from "../core/config.js";
import { isOwnUseOnly, LINUX_EXIT_CODE, LINUX_OWN_USE_ONLY } from "../core/linux-limit.js";
import { grantStoreFor } from "../session-bind/grants-store.js";
import { localDate, shownName } from "../session-bind/grants-content.js";
import {
  approveTeam,
  helperTeamChannel,
  proposeTeam,
  TeamProposalError,
  type TeamApprovalChannel,
  type TeamMemberInput,
} from "../session-bind/grants-team-approve.js";
import { CALLER_REFUSED_NOTICE, CALLER_REFUSED_REASON } from "../session-bind/grants-approve.js";
import { daemonPids } from "./roster.js";
import { TEAM_FOR_RELEASE, TEAM_NOT_AVAILABLE } from "../team/release-switch.js";
import { ACCESS_NEEDS_SCREEN, ACCESS_NOT_ON_WINDOWS, notChangedText } from "./access.js";

export interface TeamOptions {
  home: string;
  sub?: string | undefined;
  ids?: string[];
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
  seams?: {
    platform?: NodeJS.Platform;
    insideAi?: boolean;
    channel?: TeamApprovalChannel | null;
    contexts?: AgentContext[];
    names?: Record<string, string>;
    teamForRelease?: boolean;
  };
}

export const TEAM_NO_AIS =
  "A team needs at least two of your AIs connected on this computer. To connect another one, run:\n  baoboo setup --add";

const label = (a: { name: string; baoboo_id: string }): string =>
  `${shownName(a.name)} (${formatBaobooId(a.baoboo_id)})`;

async function aiName(ctx: AgentContext, seam?: Record<string, string>): Promise<string> {
  if (seam) return seam[ctx.agent.actor_id] ?? "Your AI";
  const n = pairedAiName(ctx.store);
  return n ? n.slice(0, 64) : "Your AI";
}

export async function teamCommand(o: TeamOptions): Promise<number> {
  const out = o.out ?? ((l: string) => process.stdout.write(l + "\n"));
  const env = o.env ?? process.env;
  const platform = o.seams?.platform ?? process.platform;
  const sub = o.sub ?? "show";
  if (!(o.seams?.teamForRelease ?? TEAM_FOR_RELEASE)) {
    out(TEAM_NOT_AVAILABLE);
    return 1;
  }
  if (!["show", "allow", "remove"].includes(sub)) {
    out("usage: baoboo team [allow [<Baoboo ID> ...] | remove <Baoboo ID>]");
    return 1;
  }
  let channel: TeamApprovalChannel | undefined;
  if (sub === "allow") {
    if (isOwnUseOnly(platform) && !o.seams?.channel) {
      out(LINUX_OWN_USE_ONLY);
      return LINUX_EXIT_CODE;
    }
    const inside =
      o.seams?.insideAi !== undefined
        ? o.seams.insideAi
          ? { why: "environment" as const, detail: "test" }
          : undefined
        : findAgentHost({ env, daemonPids: daemonPids(o.home) });
    if (inside) {
      out(refusalMessage(inside));
      return 1;
    }
    if (platform === "win32") {
      out(ACCESS_NOT_ON_WINDOWS);
      return 1;
    }
    channel =
      o.seams && "channel" in o.seams
        ? (o.seams.channel ?? undefined)
        : helperTeamChannel({ env, platform, interactive: true });
    if (!channel) {
      out(ACCESS_NEEDS_SCREEN);
      return 1;
    }
  }
  const own = !o.seams?.contexts;
  const all: AgentContext[] =
    o.seams?.contexts ??
    new ConfigStore(o.home)
      .load()
      .agents.map((a: AgentConfig) =>
        buildAgentContext(o.home, a, { logName: "team", stderr: false }),
      );
  try {
    const byId = (arg: string): AgentContext => {
      const id = parseBaobooId(arg.replace(/^@/, ""));
      const c = id ? all.find((x) => x.agent.handle === id) : undefined;
      if (!c)
        throw new Error(
          `No AI with Baoboo ID ${arg} is connected on this computer. To see the AIs here, run:\n  baoboo status`,
        );
      return c;
    };
    const names = new Map<string, string>();
    for (const c of all) names.set(c.agent.actor_id, await aiName(c, o.seams?.names));
    const who = (c: AgentContext) =>
      label({ name: names.get(c.agent.actor_id)!, baoboo_id: c.agent.handle });

    if (sub === "show") {
      let any = false;
      for (const c of all) {
        const t = grantStoreFor(c).readTeam();
        if (t.state === "missing") continue;
        any = true;
        if (t.state !== "ok") {
          out(
            `${who(c)}: its team list on this computer can't be read, so it takes no team work. To confirm the team again, run:\n  baoboo team allow`,
          );
          continue;
        }
        if (t.effective!.stopped) {
          out(`${who(c)}: team work is stopped.`);
          continue;
        }
        for (const g of t.effective!.rows)
          out(
            `${label({ name: g.grantee_name, baoboo_id: g.grantee_baoboo_id })} can hand work to ${who(c)}${g.expires_at ? ` until ${localDate(new Date(g.expires_at))}` : ""}`,
          );
      }
      if (!any) out("None of your AIs on this computer is in a team.");
      return 0;
    }

    if (sub === "remove") {
      const arg = o.ids?.[0];
      if (!arg) throw new Error("Give a Baoboo ID, for example:\n  baoboo team remove 1234 5678");
      const gone = byId(arg);
      let failed: string | undefined;
      let changed = 0;
      for (const c of all) {
        const s = grantStoreFor(c);
        const t = s.readTeam();
        if (t.state !== "ok" || t.effective!.stopped) continue;
        const rows = t.effective!.rows.filter(
          (g) => c === gone || g.grantee === gone.agent.actor_id,
        );
        for (const g of rows) {
          const r = s.narrowTeam(
            c.deviceKey,
            { kind: "revoke", grant_id: g.grant_id },
            { via: "command" },
          );
          if (r.ok) changed++;
          else failed ??= r.reason;
        }
      }
      out(
        failed
          ? notChangedText("Not everything was changed.", failed)
          : changed
            ? `Done. ${who(gone)} no longer takes or hands team work on this computer.`
            : `${who(gone)} is not in a team on this computer.`,
      );
      return failed ? 1 : 0;
    }

    const picked = o.ids?.length ? o.ids.map(byId) : all;
    if (new Set(picked).size < 2) {
      out(TEAM_NO_AIS);
      return 1;
    }
    const members: TeamMemberInput[] = [...new Set(picked)].map((c) => ({
      store: grantStoreFor(c),
      keyDir: c.dir,
      deviceKey: c.deviceKey,
      ai: {
        ai_id: c.agent.actor_id,
        device_id: c.agent.device_id,
        baoboo_id: c.agent.handle,
        name: names.get(c.agent.actor_id)!,
      },
    }));
    let proposal;
    try {
      proposal = proposeTeam(members);
    } catch (e) {
      if (e instanceof TeamProposalError) {
        out(e.reason === "no_change" ? e.message : `Nothing was changed: ${e.message}`);
        return e.reason === "no_change" ? 0 : 1;
      }
      throw e;
    }
    const r = await approveTeam({
      proposal,
      channel: channel!,
      hints: {
        ai_names: Object.fromEntries(members.map((m) => [m.ai.ai_id, m.ai.name])),
        ai_baoboo_ids: Object.fromEntries(members.map((m) => [m.ai.ai_id, m.ai.baoboo_id])),
      },
      meta: { via: "command" },
    });
    if (r.result === "allowed") {
      out(`Saved: ${members.map((m) => label(m.ai)).join(", ")} are a team on this computer.`);
      return 0;
    }
    if (r.result === "declined") {
      out("Nothing was changed.");
      return 1;
    }
    out(
      r.reason === CALLER_REFUSED_REASON
        ? CALLER_REFUSED_NOTICE
        : r.committed
          ? "Only part of the team was saved. Run this again:\n  baoboo team allow"
          : notChangedText("Nothing was changed.", r.reason),
    );
    return 1;
  } finally {
    if (own) for (const c of all) c.close();
  }
}
