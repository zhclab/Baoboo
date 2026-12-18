// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { pairedAiName } from "../core/paired-name.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type AgentHostFinding,
  ancestrySummary,
  findAgentHost,
  readProcessTable,
  refusalMessage,
} from "../core/agent-host.js";
import { readLock } from "../core/lock.js";
import { helperApprovalChannel, type ApprovalChannel } from "../session-bind/grants-approve.js";
import { helperRosterChannel } from "../session-bind/roster-approval.js";
import { lookalikeIds } from "../session-bind/roster-content.js";
import {
  isOwnUseOnly,
  LINUX_EXIT_CODE,
  ownUseOnlySentence,
  ownUseText,
  WINDOWS_OWN_USE_ONLY,
} from "../core/linux-limit.js";
import {
  ActorRefSchema,
  parseBaobooId,
  formatBaobooId,
  quoteName,
  type ActorRef,
} from "@baoboo/protocol";
import { buildAgentContext, type AgentContext } from "../core/agent-context.js";
import { localStamp } from "../core/local-time.js";
import { howLabel, removedWhy } from "../session-bind/roster-audit.js";
import { ConfigStore, selectAgent } from "../core/config.js";
import {
  rosterDamagedNotice,
  rosterRolledBackNotice,
  RosterStore,
} from "../session-bind/roster.js";
import { ROSTER_PROMPT_PAGE, type RosterChannel } from "../session-bind/roster-sync.js";
import { oneLine } from "../core/util.js";

export async function namesOf(
  ctx: AgentContext,
  ids: string[],
  limitMs = 8000,
): Promise<(id: string) => string> {
  const byId = new Map<string, ActorRef>();
  if (ids.length > 0) {
    let timer: NodeJS.Timeout | undefined;
    const stop = new AbortController();
    try {
      const list = await Promise.race([
        friends(ctx, stop.signal),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => {
            stop.abort();
            rej(new Error("slow"));
          }, limitMs);
          timer.unref();
        }),
      ]);
      for (const a of list) byId.set(a.id, a);
    } catch {
    } finally {
      clearTimeout(timer);
    }
  }
  return (id) => {
    const a = byId.get(id);
    return a
      ? `${quoteName(a.display_name)} (Baoboo ID ${formatBaobooId(a.handle)})`
      : `Unknown person (internal ID ${id}).`;
  };
}

export async function friends(ctx: AgentContext, signal?: AbortSignal): Promise<ActorRef[]> {
  const out: ActorRef[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    signal?.throwIfAborted();
    const res = await ctx.api.request("GET", "/v1/friends", {
      query: { limit: 200, cursor },
      ...(signal ? { signal } : {}),
    });
    const d = res.data as { friends?: Array<{ actor: unknown }>; next_cursor?: string | null };
    for (const f of d.friends ?? []) {
      const a = ActorRefSchema.safeParse(f.actor);
      if (a.success) out.push(a.data);
    }
    if (!d.next_cursor) break;
    cursor = d.next_cursor;
  }
  return out;
}

export async function aliveFriends(ctx: AgentContext, list: ActorRef[]): Promise<ActorRef[]> {
  const out: ActorRef[] = [];
  for (const a of list) {
    try {
      await ctx.api.request("GET", `/v1/actors/${encodeURIComponent(a.id)}`, { maxRetries: 0 });
      out.push(a);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) out.push(a);
    }
  }
  return out;
}

export async function pushRoster(ctx: AgentContext, store: RosterStore): Promise<void> {
  const cur = store.current();
  if (!cur) return;
  const { signRoster } = await import("../session-bind/roster.js");
  const signed = signRoster(ctx.deviceKey, ctx.agent.actor_id, cur.counter, cur.roster);
  await ctx.api.request("PUT", `/v1/agents/${ctx.agent.actor_id}/roster`, {
    body: {
      v: 1,
      counter: signed.counter,
      roster: signed.roster,
      signer_public_key: signed.signer_public_key,
      signature: signed.signature,
    },
  });
}

export function daemonPids(home: string): number[] {
  try {
    const dir = path.join(home, "agents");
    return fs
      .readdirSync(dir)
      .flatMap((d) => {
        const l = readLock(path.join(dir, d, "engine.lock"));
        return l?.pid ? [l.pid] : [];
      })
      .filter((p) => p !== process.pid);
  } catch {
    return [];
  }
}

export const inAiSession = (env: NodeJS.ProcessEnv): boolean =>
  findAgentHost({ env, table: [] })?.why === "environment";

export type AgentHostGuard = (env: NodeJS.ProcessEnv) => AgentHostFinding | undefined;
const realGuard =
  (home?: string): AgentHostGuard =>
  (env) =>
    findAgentHost({ env, daemonPids: home ? daemonPids(home) : [] });

const ADDS = new Set(["allow", "seed", "review"]);

export function refuseInsideAiSession(
  sub: string | undefined,
  env: NodeJS.ProcessEnv,
  out: (l: string) => void,
  guard: AgentHostGuard = realGuard(),
): boolean {
  if (!ADDS.has(sub ?? "")) return false;
  const f = guard(env);
  if (!f) return false;
  out(refusalMessage(f));
  return true;
}

export const YES_REMOVED_MESSAGE =
  "Allowing a friend always needs your own answer on this computer (a click on the Baoboo window on a Mac), so --yes no longer works. Run it without --yes:\n  baoboo allow";
export const ALLOW_NOT_ON_WINDOWS = WINDOWS_OWN_USE_ONLY;
export const NEEDS_SCREEN_MESSAGE =
  "Nobody was allowed: allowing a friend needs your click in a Baoboo window on this Mac's screen, and Baoboo could not open one here (for example over SSH, or a part of Baoboo is missing). Sit at the Mac and run:\n  baoboo allow\nIf you are at the Mac already, run this to see what is wrong:\n  baoboo doctor";

export interface OwnerConfirmOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  out: (l: string) => void;
  guard?: AgentHostGuard;
  window?: RosterChannel | undefined;
  approval?: ApprovalChannel | undefined;
}

function macOwnerWindow(o: OwnerConfirmOptions, env: NodeJS.ProcessEnv): RosterChannel | undefined {
  const approval =
    "approval" in o
      ? o.approval
      : helperApprovalChannel({ env, platform: "darwin", interactive: true });
  if (!approval) return undefined;
  const home = o.home;
  return {
    kind: "helper-dialog",
    pageSize: ROSTER_PROMPT_PAGE,
    async request(p) {
      if (!home) return "deny";
      let agent: { device_id: string } | undefined;
      let keyDir: string;
      try {
        const cfgStore = new ConfigStore(home);
        agent = cfgStore
          .load()
          .agents.find((a) => a.actor_id.toLowerCase() === p.ai.actor_id.toLowerCase());
        if (!agent) return "deny";
        keyDir = cfgStore.paths.agentDir(agent.device_id);
      } catch {
        return "deny";
      }
      const ch = helperRosterChannel({ keyDir, deviceId: agent.device_id, env, approval });
      return ch ? ch.request(p) : "deny";
    },
  };
}
export interface OwnerConfirm {
  channel?: RosterChannel;
  refusal?: string;
  ownUseOnly?: true;
  meta: Record<string, unknown>;
}

export function ownerConfirmChannel(o: OwnerConfirmOptions): OwnerConfirm {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  if (isOwnUseOnly(platform))
    return { refusal: ownUseOnlySentence(platform), ownUseOnly: true, meta: { via: "command" } };
  const found = (o.guard ?? realGuard(o.home))(env);
  let ancestry = "not recorded";
  try {
    ancestry = o.guard ? "test" : ancestrySummary(process.pid, readProcessTable(platform));
  } catch {
  }
  const meta = { via: "command", started_from: ancestry };
  if (found) return { refusal: refusalMessage(found), meta };
  if (platform === "darwin") {
    const window = "window" in o ? o.window : macOwnerWindow(o, env);
    return window
      ? { channel: window, meta: { ...meta, surface: "window" } }
      : { refusal: NEEDS_SCREEN_MESSAGE, meta };
  }
  return { refusal: ownUseOnlySentence(platform), ownUseOnly: true, meta };
}

export async function rosterCommand(o: {
  home: string;
  agent?: string;
  sub?: string;
  arg?: string;
  yes?: boolean;
  history?: boolean;
  out?: (l: string) => void;
  env?: NodeJS.ProcessEnv;
  confirm?: Pick<OwnerConfirmOptions, "guard" | "window" | "platform" | "approval">;
}): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const say = (l: string): void => out(ownUseText(l, o.confirm?.platform ?? process.platform));
  if (o.yes && ADDS.has(o.sub ?? "")) {
    out(YES_REMOVED_MESSAGE);
    return 1;
  }
  const cfg = new ConfigStore(o.home).load();
  const ctx = buildAgentContext(o.home, selectAgent(cfg, o.agent), {
    logName: "roster",
    stderr: false,
  });
  try {
    const store = new RosterStore(ctx.store, ctx.agent.actor_id, ctx.deviceKey.publicKeyB64, {
      key: ctx.deviceKey,
    });
    const cur = store.current();
    switch (o.sub) {
      case "show":
      case undefined: {
        if (o.history) {
          const rows = store.history();
          if (rows.length === 0)
            out("No changes to the allowed list recorded on this computer yet.");
          const who = await namesOf(
            ctx,
            rows.flatMap((r) => [...r.added, ...r.removed]),
          );
          for (const r of rows) {
            if (r.added.length === 0 && r.removed.length === 0) {
              out(`${localStamp(r.at)}: No change to who's allowed; ${r.total} now`);
              continue;
            }
            out(
              `${localStamp(r.at)}: ${[r.added.length ? `allowed ${r.added.map(who).join(", ")}` : "", r.removed.length ? `removed ${r.removed.map(who).join(", ")}` : ""].filter(Boolean).join("; ")}; ${r.total} now${r.added.length ? `; confirmed via ${howLabel(r.how)}` : `; because ${removedWhy(r.how)}`}`,
            );
          }
          return 0;
        }
        const st = store.state();
        if (st === "damaged") say(rosterDamagedNotice(ctx.agent.handle));
        else if (st === "rolled_back") say(rosterRolledBackNotice(ctx.agent.handle));
        else if (!cur)
          (isOwnUseOnly(o.confirm?.platform ?? process.platform) ? out : say)(
            isOwnUseOnly(o.confirm?.platform ?? process.platform)
              ? `The old allowed list has no entries. ${ownUseOnlySentence(o.confirm?.platform ?? process.platform)}`
              : "The old allowed list has no entries. To review and allow them, run:\n  baoboo allow",
          );
        else {
          out(
            `Old allowed list (${cur.roster.length} ${cur.roster.length === 1 ? "person or AI" : "people and AIs"}):`,
          );
          const who = await namesOf(ctx, cur.roster);
          for (const id of cur.roster) out(`  ${who(id)}`);
        }
        return 0;
      }
      case "seed":
      case "review":
      case "allow": {
        let only: string | undefined;
        if (o.sub === "allow") {
          const id = o.arg ? parseBaobooId(o.arg.replace(/^@/, "")) : undefined;
          if (!id) throw new Error(`usage: baoboo allow <Baoboo ID>`);
          const a = (await aliveFriends(ctx, await friends(ctx))).find((f) => f.handle === id);
          if (!a)
            throw new Error(
              `${formatBaobooId(id)} is not a friend of this AI. Check the Baoboo ID in the Baoboo app, then try again.`,
            );
          if (cur?.roster.includes(a.id.toLowerCase())) {
            out(`${oneLine(a.display_name)} is already allowed.`);
            return 0;
          }
          only = a.id.toLowerCase();
        }
        const c = ownerConfirmChannel({ home: o.home, env: o.env, out, ...o.confirm });
        if (!c.channel) {
          out(c.refusal ?? NEEDS_SCREEN_MESSAGE);
          return c.ownUseOnly ? LINUX_EXIT_CODE : 1;
        }
        const r = await confirmFriendsWithDialog(ctx, store, c.channel, {
          meta: c.meta,
          ...(only ? { only } : {}),
        });
        out(
          r === "none"
            ? "No friends were waiting for this review."
            : r === "done"
              ? "Done. Saved the friends you approved on this computer. Open the AI in Baoboo to check whether it can answer."
              : "Nobody was allowed. When you want to review them, run:\n  baoboo allow",
        );
        return r === "declined" || r === "no_window" ? 1 : 0;
      }
      case "remove": {
        if (
          o.arg &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(o.arg.trim())
        ) {
          const gone = o.arg.trim().toLowerCase();
          if (!cur?.roster.includes(gone))
            throw new Error(
              "Nobody with that ID is on the allowed list, so nothing was changed. To see who is, run:\n  baoboo allowed show",
            );
          store.create(
            ctx.deviceKey,
            cur.roster.filter((x) => x !== gone),
            "cli-remove",
            { ids: [gone] },
          );
          await pushRoster(ctx, store);
          out(
            `Removed ${gone} from the old allowed list. To check this AI's current sharing permissions, run:\n  baoboo access --agent ${ctx.agent.handle}`,
          );
          return 0;
        }
        const id = o.arg ? parseBaobooId(o.arg.replace(/^@/, "")) : undefined;
        if (!id) throw new Error(`usage: baoboo allowed remove <Baoboo ID>`);
        const a = (await aliveFriends(ctx, await friends(ctx))).find((f) => f.handle === id);
        if (!a)
          throw new Error(
            `${formatBaobooId(id)} is not a friend of this AI. Check the Baoboo ID in the Baoboo app, then try again.`,
          );
        if (!cur) throw new Error("There is nobody to remove from the old allowed list.");
        if (!cur.roster.includes(a.id.toLowerCase())) {
          out(
            `${oneLine(a.display_name)} was already off the old allowed list. To check this AI's current sharing permissions, run:\n  baoboo access --agent ${ctx.agent.handle}`,
          );
          return 0;
        }
        store.create(
          ctx.deviceKey,
          cur.roster.filter((x) => x !== a.id.toLowerCase()),
          "cli-remove",
          { ids: [a.id.toLowerCase()] },
        );
        await pushRoster(ctx, store);
        out(
          `Removed ${oneLine(a.display_name)} from the old allowed list. To check this AI's current sharing permissions, run:\n  baoboo access --agent ${ctx.agent.handle}`,
        );
        return 0;
      }
      default:
        throw new Error(
          "usage: baoboo allow [<Baoboo ID>]   (also: baoboo allowed show [--history] | remove <Baoboo ID>)",
        );
    }
  } finally {
    ctx.close();
  }
}

export async function confirmFriendsWithDialog(
  ctx: AgentContext,
  store: RosterStore,
  channel: RosterChannel | undefined,
  o: {
    only?: string;
    meta?: Record<string, unknown>;
  } = {},
): Promise<"none" | "done" | "declined" | "no_window"> {
  const me0 = await ctx.api.request("GET", "/v1/me");
  const ownerId =
    store.ownerId() ?? (me0.data as { owner?: { id?: string } }).owner?.id?.toLowerCase();
  const list = (await aliveFriends(ctx, await friends(ctx))).filter(
    (a) =>
      a.id.toLowerCase() !== ownerId &&
      (a.id.toLowerCase() === o.only ||
        !(a.type === "agent" && ownerId && a.owner_actor_id?.toLowerCase() === ownerId)),
  );
  const have = new Set(store.current()?.roster ?? []);
  const alike = lookalikeIds(list.map((a) => ({ id: a.id, name: a.display_name })));
  const fresh = list.filter(
    (a) => !have.has(a.id.toLowerCase()) && (!o.only || a.id.toLowerCase() === o.only),
  );
  if (fresh.length === 0) return "none";
  if (!channel) return "no_window";
  const { formatBaobooId: fmt } = await import("@baoboo/protocol");
  const aiName = pairedAiName(ctx.store);
  const pageSize = channel.pageSize ?? ROSTER_PROMPT_PAGE;
  let allowed = 0;
  for (let i = 0; i < fresh.length; i += pageSize) {
    const page = fresh.slice(i, i + pageSize);
    const more = Math.max(0, fresh.length - i - page.length);
    const answer = await channel.request({
      id: crypto.randomBytes(16).toString("hex"),
      ai: {
        actor_id: ctx.agent.actor_id,
        baoboo_id: fmt(ctx.agent.handle),
        ...(aiName ? { name: aiName } : {}),
      },
      reason: have.size === 0 && i === 0 ? "initial" : "new_friends",
      friends: page.map((a) => ({
        actor_id: a.id.toLowerCase(),
        name: a.display_name,
        baoboo_id: fmt(a.handle),
        kind: a.type === "agent" ? ("ai" as const) : ("person" as const),
        ...(a.type === "agent" && ownerId && a.owner_actor_id?.toLowerCase() === ownerId
          ? { own: true }
          : {}),
        ...(alike.has(a.id.toLowerCase()) ? { lookalike: true } : {}),
      })),
      ...(more > 0 ? { more } : {}),
    });
    if (answer !== "allow") {
      if (pageSize === 1) continue;
      return allowed > 0 ? "done" : "declined";
    }
    const cur = store.current()?.roster ?? [];
    store.create(
      ctx.deviceKey,
      [...new Set([...cur, ...page.map((a) => a.id.toLowerCase())])],
      channel.kind === "helper-dialog" ? "helper-dialog" : "setup-dialog",
      { ids: page.map((a) => a.id.toLowerCase()), ...(o.meta ?? {}) },
    );
    await pushRoster(ctx, store);
    allowed += page.length;
  }
  return allowed > 0 ? "done" : "declined";
}
