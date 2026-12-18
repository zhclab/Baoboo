// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { AI_LINK_CAPABILITY, formatBaobooId } from "@baoboo/protocol";
import { buildAgentContext, type AgentContext } from "../core/agent-context.js";
import { ConfigStore, selectAgent } from "../core/config.js";
import { LINUX_EXIT_CODE, isOwnUseOnly, ownUseOnlySentence } from "../core/linux-limit.js";
import { approvalUrl } from "./setup.js";

export const NO_INVITE_LINKS =
  "Inviting friends by link is not available on this Baoboo server yet.";

export function aiPageUrl(
  server: string,
  aiId: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const pair = approvalUrl(server, env);
  return pair ? `${pair.slice(0, -"/pair".length)}/ai/${encodeURIComponent(aiId)}` : undefined;
}

export function inviteRefusal(
  ctx: AgentContext,
  platform: NodeJS.Platform = process.platform,
): { sentence: string; code: number } | undefined {
  if (isOwnUseOnly(platform))
    return { sentence: ownUseOnlySentence(platform), code: LINUX_EXIT_CODE };
  if (!ctx.serverHas.fn(AI_LINK_CAPABILITY)) return { sentence: NO_INVITE_LINKS, code: 1 };
  return undefined;
}

export async function inviteLine(
  ctx: AgentContext,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (inviteRefusal(ctx, platform)) return undefined;
  let ai = `Baoboo ID ${formatBaobooId(ctx.agent.handle)}`;
  try {
    const me = await ctx.api.request("GET", "/v1/me", { maxRetries: 0 });
    const n = (me.data as { actor?: { display_name?: string } }).actor?.display_name?.trim();
    if (n) ai = n;
  } catch {
  }
  const url = aiPageUrl(ctx.server, ctx.agent.actor_id, env);
  return url
    ? `Open ${ai}'s page and look for the invite options. ${url}`
    : `Open ${ai} in My AIs. Look under Who can use it for the invite options.`;
}

export async function linkCommand(o: {
  home: string;
  agent?: string;
  out?: (l: string) => void;
  env?: NodeJS.ProcessEnv;
  ctx?: AgentContext;
  platform?: NodeJS.Platform;
}): Promise<number> {
  const out = o.out ?? ((l: string) => process.stdout.write(l + "\n"));
  const ctx =
    o.ctx ??
    buildAgentContext(o.home, selectAgent(new ConfigStore(o.home).load(), o.agent), {
      logName: "link",
      stderr: false,
    });
  try {
    const refused = inviteRefusal(ctx, o.platform);
    if (refused) {
      out(refused.sentence);
      return refused.code;
    }
    out((await inviteLine(ctx, o.env ?? process.env, o.platform))!);
    return 0;
  } finally {
    if (!o.ctx) ctx.close();
  }
}
