// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readLock } from "../core/lock.js";
import { TaskStore, type AskUsage } from "../tasks/task-store.js";
import { pairedAiName } from "../core/paired-name.js";
import { IdPins } from "../session-bind/id-pins.js";
import fs from "node:fs";
import { namesOf } from "./roster.js";
import { localStamp } from "../core/local-time.js";
import { userHome } from "../core/host-paths.js";
import {
  formatBaobooId,
  parseBaobooId,
  type ActorRef,
  type BudgetPreset,
  type Grant,
  type GrantLevel,
} from "@baoboo/protocol";
import { ancestrySummary, readProcessTable, refusalMessage } from "../core/agent-host.js";
import { buildAgentContext, type AgentContext } from "../core/agent-context.js";
import { ConfigStore, selectAgent } from "../core/config.js";
import { expandHome } from "../core/paths.js";
import { BindStore } from "../session-bind/bind-store.js";
import {
  listOwnerDevices,
  ownerDeviceOffLine,
  takeOwnerDeviceOff,
} from "../session-bind/owner-turn.js";
import { indexReportLines, readIndexReport } from "../session-bind/index-report-status.js";
import { stopIsOfEarlierShare } from "../session-bind/grants-eval.js";
import { claimsFor, type SessionClaims } from "../core/session-claims.js";
import {
  APPROVAL_TIMEOUT_S,
  approveProposal,
  CALLER_REFUSED_NOTICE,
  CALLER_REFUSED_REASON,
  helperApprovalChannel,
  type ApprovalChannel,
  type ApprovalRequest,
  type ApprovalResponse,
} from "../session-bind/grants-approve.js";
import {
  BUDGET_LABEL,
  LEVEL_LABEL,
  localDate,
  shownName,
  type CardHints,
} from "../session-bind/grants-content.js";
import {
  ProposalError,
  proposeAddAtAsk,
  proposeAudiences,
  proposeChange,
  type Installation,
  type Person,
} from "../session-bind/grants-propose.js";
import { askRuleOn } from "../ask-rule/index.js";
import { grantStoreFor, type GrantStoreView } from "../session-bind/grants-store.js";
import type { AudienceRow } from "@baoboo/protocol";
import {
  AudienceMemory,
  FRIENDS_SCOPE,
  audiencesInForce,
  friendsRowInForce,
  groupRowsLetInForThisAi,
  accessAudienceLines,
} from "../session-bind/grants-audience.js";
export { grantStoreFor };
import { lookalikeIds } from "../session-bind/roster-content.js";
import { RosterStore } from "../session-bind/roster.js";
import {
  isOwnUseOnly,
  LINUX_EXIT_CODE,
  ownUseOnlySentence,
  ownUseText,
} from "../core/linux-limit.js";
import {
  aliveFriends,
  daemonPids,
  friends,
  YES_REMOVED_MESSAGE,
  type AgentHostGuard,
} from "./roster.js";
import { findAgentHost } from "../core/agent-host.js";
import {
  CODRIVE_MEASURED,
  codriveSupport,
  levelNotOfferedText,
  levelOffered,
} from "../tasks/admission.js";
import {
  OWNER_UNKNOWN_NOTICE,
  ownerCardHints,
  ownerStateNotice,
  pinnedOwner,
} from "../core/owner-pin.js";
import { approverKeyId } from "../session-bind/grants-crypto.js";
import { RepinRequestSchema } from "../session-bind/helper-protocol-repin.js";
import { kernelTerminalOrigin, type KernelOrigin } from "../core/identity-io.js";
import crypto from "node:crypto";
import {
  APPROVER_STATUS_TEXT,
  approverPinFor,
  approverStatus,
  readApproverPin,
  repinApprover,
  repinDoc,
  verifyRepinAnswer,
  type ApproverStatus,
} from "../session-bind/approver-pin.js";

export const ACCESS_NEEDS_SCREEN =
  "Giving someone access needs your click on a Baoboo window on this computer, and that window can't open here: there is no screen (for example over SSH), or Baoboo's window is missing. Nothing was changed. Run this while sitting at the computer; if it still says this, run:\n  baoboo doctor";
export const ACCESS_NOT_ON_WINDOWS =
  "Sharing levels are not available on Windows yet. Nothing was changed.";
export const ACCESS_NO_PROJECT =
  "This AI has no shared conversation on this computer, so nobody can be added yet. To share one, run this inside the conversation:\n  baoboo share";
export const ACCESS_DAMAGED =
  "The list of who can use this AI on this computer is damaged, so delivery to the shared conversation is blocked. To allow people again, run this on this computer:\n  baoboo allow";
export const ACCESS_OLDER_PROGRAM =
  "This copy of Baoboo is older than your sharing settings, so it can't read them. To update it, run:\n  baoboo update";
const damagedText = (v: GrantStoreView): string =>
  v.reason === "document_unsupported_version" ? ACCESS_OLDER_PROGRAM : ACCESS_DAMAGED;
export const ACCESS_ROLLED_BACK =
  "The list of who can use this AI on this computer doesn't match the one you last confirmed (maybe a backup was restored, or another program changed it). Delivery to the shared conversation is blocked. To allow people again, run:\n  baoboo allow";

const WINDOW_RAN_OUT_LINE =
  "The window ran out before anyone answered, so nothing was changed. Run the command again when you're ready.";

export const notChangedText = (lead: string, reason: string | undefined): string =>
  reason === "anchor_write_failed"
    ? `${lead} Baoboo could not save the change on this computer. Check that the disk is not full, then try again. If it still fails, run this to see what is wrong:\n  baoboo doctor`
    : `${lead} Try again; if it happens again, run this to see what is wrong:\n  baoboo doctor`;

const LEVELS: Record<string, GrantLevel> = {
  ask: "ask",
  sandbox: "sandbox",
  codrive: "codrive",
  "co-drive": "codrive",
};
const BUDGETS: Record<string, BudgetPreset> = {
  low: "light",
  light: "light",
  standard: "standard",
  high: "heavy",
  heavy: "heavy",
};

export function safeProjectDir(dir: string, home: string = userHome()): string | undefined {
  try {
    const real = fs.realpathSync(dir);
    if (!fs.statSync(real).isDirectory()) return undefined;
    const h = fs.realpathSync(home);
    if (real === "/" || real === h || (h + "/").startsWith(real + "/")) return undefined;
    return real;
  } catch {
    return undefined;
  }
}

export function installationFor(ctx: AgentContext, ownerId: string): Installation | undefined {
  const b = new BindStore(ctx.store).getBinding();
  if (b?.confirmed && !b.stopped) {
    const dir = safeProjectDir(b.workdir);
    if (dir && /^[\x21-\x7e]{1,200}$/.test(b.nativeSessionId))
      return {
        ai_id: ctx.agent.actor_id,
        device_id: ctx.agent.device_id,
        owner_id: ownerId,
        source: { host: b.host, native_session_id: b.nativeSessionId, project_dir: dir },
        project_dir: dir,
      };
  }
  const wd = ctx.agent.workdir ? safeProjectDir(expandHome(ctx.agent.workdir)) : undefined;
  if (!wd) return undefined;
  return {
    ai_id: ctx.agent.actor_id,
    device_id: ctx.agent.device_id,
    owner_id: ownerId,
    project_dir: wd,
  };
}

export function ownerDevicesLines(list: ReturnType<typeof listOwnerDevices>): string[] {
  if (list.length === 0)
    return ["No Baoboo app of yours is allowed to give this AI instructions on this computer."];
  return [
    "Devices that can give this AI instructions as you:",
    ...list.map((d) =>
      d.on ? `  ${d.name}  (code ${d.code})` : `  ${d.name}  (code ${d.code}), taken away`,
    ),
    "Lost or sold one? To take it away, run:\n  baoboo access remove-device <code>",
  ];
}

export const ACCESS_SESSION_HELD =
  "This AI's shared conversation is already shared as another of your AIs on this computer, and a conversation can only be one AI at a time. Nothing was changed. First stop sharing it as one of them, in the Baoboo app or by running this inside that conversation:\n  baoboo stop-sharing\nThen try again.";
export const ACCESS_CLAIMS_BUSY =
  "Baoboo couldn't check which of your AIs this conversation belongs to, so no window is shown. Nothing was changed. Try again in a moment; if it says this again, run:\n  baoboo doctor";

export function claimedInstallationFor(
  ctx: AgentContext,
  ownerId: string,
  claims: SessionClaims = claimsFor(ctx.cfgStore.paths.home),
): { inst?: Installation; refusal?: string } {
  const inst = installationFor(ctx, ownerId);
  if (!inst?.source) return inst ? { inst } : {};
  const ai = ctx.agent.actor_id.toLowerCase();
  const key = { host: inst.source.host, sessionId: inst.source.native_session_id };
  try {
    const h = claims.holder(key);
    if (h && h.ai !== ai) return { refusal: ACCESS_SESSION_HELD };
    if (h?.state === "confirmed") return { inst };
    return claims.adopt(ai, key).ok ? { inst } : { refusal: ACCESS_SESSION_HELD };
  } catch (e) {
    if (e instanceof Error && e.name === "ClaimsUnavailable")
      return { refusal: ACCESS_CLAIMS_BUSY };
    throw e;
  }
}

interface Me {
  ownerId: string;
  owner: Person;
  aiName?: string;
}
async function whoAmI(ctx: AgentContext, view: GrantStoreView): Promise<Me> {
  const me = await ctx.api.request("GET", "/v1/me");
  const d = me.data as { owner?: { id?: string; handle?: string; display_name?: string } };
  const roster = new RosterStore(ctx.store, ctx.agent.actor_id, ctx.deviceKey.publicKeyB64);
  const pinned = view.top?.owner_id ?? roster.ownerId();
  const ownerId = pinned;
  if (!ownerId) throw new Error(ownerStateNotice(ctx.store) ?? OWNER_UNKNOWN_NOTICE);
  const sameOwner = d.owner?.id?.toLowerCase() === ownerId.toLowerCase();
  const shown = ownerCardHints(ownerId, ctx.agent.owner, d.owner);
  return {
    ownerId,
    owner: {
      actor_id: ownerId,
      baoboo_id: shown.owner_baoboo_id ?? (sameOwner ? (d.owner?.handle ?? "") : ""),
      name: shown.owner_name ?? (sameOwner ? (d.owner?.display_name ?? "You") : "You"),
    },
    ...((n) => (n ? { aiName: n } : {}))(pairedAiName(ctx.store)),
  };
}

const personOf = (a: ActorRef): Person => ({
  actor_id: a.id.toLowerCase(),
  baoboo_id: a.handle,
  name: a.display_name,
});

export interface AccessOptions {
  home: string;
  agent?: string;
  sub?: string;
  arg?: string;
  level?: string;
  budget?: string;
  chat?: string;
  until?: string;
  me?: boolean;
  yes?: boolean;
  history?: boolean;
  repairKey?: boolean;
  out?: (l: string) => void;
  env?: NodeJS.ProcessEnv;
  seams?: {
    guard?: AgentHostGuard;
    channel?: ApprovalChannel | undefined;
    platform?: NodeJS.Platform;
    ctx?: AgentContext;
    codrive?: { state: string; reason?: string };
    origin?: KernelOrigin;
  };
}

export const REPAIR_ORIGIN_REFUSAL =
  "Run this yourself in a terminal app on this computer (Terminal, iTerm2 and the like), not from a conversation with an AI, an editor or a background program:\n  baoboo allow --repair-key";

export const CODRIVE_NOT_ACTIVE =
  "not active: Co-drive has not been tested with this app version on this computer yet";
export const LEVEL_COMING_SOON = (
  level: GrantLevel,
  baobooId: string,
  aiBaobooId: string,
  conversationId?: string | null,
): string =>
  conversationId
    ? `not active: ${LEVEL_LABEL[level]} isn't available on this AI. If Ask isn't available either, run this on this computer:\n  baoboo doctor\nIf Ask is available, this lowers just this chat's permission to Ask:\n  baoboo access lower ${baobooId} --chat ${conversationId} --level ask --agent ${aiBaobooId}`
    : `not active: ${LEVEL_LABEL[level]} isn't available on this AI. If Ask isn't available either, run this on this computer:\n  baoboo doctor\nIf Ask is available, this lowers this person to Ask in every chat:\n  baoboo access lower ${baobooId} --level ask --agent ${aiBaobooId}`;

export function approvalChannelFor(o: AccessOptions): {
  channel?: ApprovalChannel;
  refusal?: string;
  meta: Record<string, unknown>;
} {
  const env = o.env ?? process.env;
  const platform = o.seams?.platform ?? process.platform;
  const found = (
    o.seams?.guard ?? ((e) => findAgentHost({ env: e, daemonPids: daemonPids(o.home) }))
  )(env);
  let started = "not recorded";
  try {
    started = o.seams?.guard ? "test" : ancestrySummary(process.pid, readProcessTable(platform));
  } catch {
  }
  const meta = { via: "command", started_from: started };
  if (found) return { refusal: refusalMessage(found), meta };
  if (platform === "win32") return { refusal: ACCESS_NOT_ON_WINDOWS, meta };
  if (o.seams && "channel" in o.seams)
    return o.seams.channel
      ? { channel: o.seams.channel, meta }
      : { refusal: ACCESS_NEEDS_SCREEN, meta };
  if (platform === "darwin") {
    const c = helperApprovalChannel({ env, platform, interactive: true });
    return c ? { channel: c, meta } : { refusal: ACCESS_NEEDS_SCREEN, meta };
  }
  return { refusal: ownUseOnlySentence(platform), meta };
}

export function parseUntil(s: string | undefined): string | undefined | null {
  if (s === undefined) return undefined;
  if (s === "never") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m)
    throw new Error("The date after --until must look like 2026-12-31, or be the word never.");
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 0);
  if (!Number.isFinite(t.getTime()) || localDate(t) !== s.trim())
    throw new Error(
      "That is not a real date. Write the date after --until like 2026-12-31, or the word never.",
    );
  if (t.getTime() <= Date.now())
    throw new Error(
      "The date after --until has to be in the future (for example 2026-12-31), or the word never.",
    );
  return t.toISOString();
}

export const ASK_USAGE_WINDOW_MS = 7 * 24 * 3600_000;

export function askUsageLine(u: AskUsage): string | undefined {
  if (u.questions === 0) return undefined;
  const n = (x: number): string => Math.round(x).toLocaleString("en-US");
  const q = `${u.questions} question${u.questions === 1 ? "" : "s"}`;
  const measured = u.questions - u.unknown;
  const parts = [`    Ask only, last 7 days: ${q}`];
  if (measured > 0) {
    parts.push(`${n(u.fresh)} new bits of text and ${n(u.cacheRead)} reused ones, which cost less`);
    if (u.costUsd > 0)
      parts.push(
        "about $" +
          (u.costUsd < 0.01 ? "0.01" : u.costUsd.toFixed(2)) +
          " (Claude's estimate, not your plan share)",
      );
  }
  const line = parts.join(" · ");
  return u.unknown > 0 ? `${line} (${u.unknown} not measured)` : line;
}

export function grantLine(
  g: Grant,
  ownerId: string,
  aiBaobooId: string,
  now = Date.now(),
  codrive?: { state: string },
  tag = "",
): string {
  const id = `Baoboo ID ${formatBaobooId(g.grantee_baoboo_id)}`;
  const who =
    g.grantee === ownerId
      ? `${id} · You, from your other devices`
      : `${id} · ${shownName(g.grantee_name)}`;
  const scope = g.conversation_id ? ", one chat only" : "";
  const until = g.expires_at
    ? Date.parse(g.expires_at) <= now
      ? ", ended"
      : `, until ${localDate(new Date(g.expires_at))}`
    : "";
  const inactive = !levelOffered(g.level)
    ? `, ${LEVEL_COMING_SOON(g.level, g.grantee_baoboo_id, aiBaobooId, g.conversation_id)}`
    :
      g.level === "codrive" && g.grantee !== ownerId && codrive && codrive.state !== "supported"
      ? `, ${CODRIVE_NOT_ACTIVE}`
      : "";
  return `  ${who}: ${LEVEL_LABEL[g.level]}, ${BUDGET_LABEL[g.budget]}${scope}${until}${tag}${inactive}`;
}

export function stopEveryRow<T>(
  rows: readonly T[],
  end: (r: T) => boolean,
  groupsLetIn = true,
  letsIn: (r: T) => boolean = () => true,
): { text: string; code: 0 | 1 } {
  const results = rows.map((r) => ({ r, ok: end(r) }));
  const stopped = results.filter((x) => x.ok).length;
  const left = groupsLetIn
    ? rows.length - stopped
    : results.filter((x) => !x.ok && letsIn(x.r)).length;
  if (left === 0)
    return {
      text: "Individual confirmation is on for this conversation.",
      code: 0,
    };
  return {
    text: !groupsLetIn
      ? "Individual confirmation is on for this conversation, but some friends may still be able to ask without individual approval. Run the same command again."
      : stopped === 0
        ? "Baoboo couldn't clear the sharing entries. Try again."
        : `Stopped ${stopped} of ${rows.length} sharing entries. Run the same command to retry the rest.`,
    code: 1,
  };
}

export const FRIENDS_ROW_NOTE =
  "They get answers while Baoboo is running on this computer. If answering is not available here yet, they are told so. To check this computer, run:\n  baoboo doctor";

const ACCESS_SUBS = new Set([
  "show",
  "allow",
  "lower",
  "remove",
  "stop",
  "devices",
  "remove-device",
  "stop-group",
  "stop-friends",
  "only-confirmed",
]);
const ACCESS_USAGE =
  "usage: baoboo access [--history] | lower <Baoboo ID> | remove <Baoboo ID> | devices | remove-device <code> | stop | stop-group <group id> | stop-friends | only-confirmed on|off";

export async function accessCommand(o: AccessOptions): Promise<number> {
  const out = o.out ?? ((l: string) => process.stdout.write(l + "\n"));
  const say = (l: string): void => out(ownUseText(l, o.seams?.platform ?? process.platform));
  if (o.sub !== undefined && !ACCESS_SUBS.has(o.sub)) throw new Error(ACCESS_USAGE);
  const widening = o.sub === "allow";
  if (widening && isOwnUseOnly(o.seams?.platform ?? process.platform) && !o.seams?.channel) {
    out(ownUseOnlySentence(o.seams?.platform ?? process.platform));
    return LINUX_EXIT_CODE;
  }
  if (o.yes && widening) {
    out(YES_REMOVED_MESSAGE);
    return 1;
  }
  if (o.repairKey) {
    const origin = o.seams?.origin ?? kernelTerminalOrigin();
    if (!origin.ok) {
      out(REPAIR_ORIGIN_REFUSAL);
      return 1;
    }
    const channel =
      o.seams?.channel ?? helperApprovalChannel({ env: o.env ?? process.env, interactive: true });
    const rctx =
      o.seams?.ctx ??
      buildAgentContext(o.home, selectAgent(new ConfigStore(o.home).load(), o.agent), {
        logName: "access",
        stderr: false,
      });
    try {
      return await repairApproverKey(rctx, approverStatus(rctx.dir), channel, out);
    } finally {
      if (!o.seams?.ctx) rctx.close();
    }
  }
  const confirm = widening ? approvalChannelFor(o) : undefined;
  if (confirm && !confirm.channel) {
    out(confirm.refusal ?? ACCESS_NEEDS_SCREEN);
    return 1;
  }
  if (widening && o.level !== undefined) {
    const want = LEVELS[o.level.toLowerCase()];
    if (want && !levelOffered(want)) {
      out(levelNotOfferedText(want));
      return 1;
    }
  }
  const ctx =
    o.seams?.ctx ??
    buildAgentContext(o.home, selectAgent(new ConfigStore(o.home).load(), o.agent), {
      logName: "access",
      stderr: false,
    });
  const codrive =
    o.seams?.codrive ??
    (CODRIVE_MEASURED.length === 0
      ? codriveSupport(
          ctx.agent.cli === "codex" ? "codex" : "claude-code",
          o.seams?.platform ?? process.platform,
          undefined,
        )
      : undefined);
  const keyState = approverStatus(ctx.dir);
  if (keyState !== "ok" && keyState !== "unpinned") {
    out(APPROVER_STATUS_TEXT[keyState]);
    if (widening) return 1;
  }
  try {
    const store = grantStoreFor(ctx);
    let view = store.open();
    const level = o.level !== undefined ? LEVELS[o.level.toLowerCase()] : undefined;
    if (o.level !== undefined && !level)
      throw new Error("The level after --level can only be ask for now.");
    const budget = o.budget !== undefined ? BUDGETS[o.budget.toLowerCase()] : undefined;
    if (o.budget !== undefined && !budget)
      throw new Error("The budget after --budget can be low, standard or high.");
    const until = parseUntil(o.until);
    const chat = o.chat?.toLowerCase();

    if (o.sub === "devices") {
      if (view.state !== "ok" && view.state !== "missing") {
        say(view.state === "damaged" ? damagedText(view) : ACCESS_ROLLED_BACK);
        return 1;
      }
      for (const l of ownerDevicesLines(listOwnerDevices(view))) out(l);
      return 0;
    }
    if (o.sub === "remove-device") {
      const arg = (o.arg ?? "").replace(/\s+/g, "").toLowerCase();
      const found = listOwnerDevices(view).find((d) =>
        /^[0-9a-f]{32}$/.test(arg) ? d.key_id === arg : d.code.replace(" ", "") === arg,
      );
      if (!arg)
        throw new Error(
          "Give the device's code, for example:\n  baoboo access remove-device 123456",
        );
      if (!found) {
        out(
          view.state === "ok" || view.state === "missing"
            ? "This computer has no such device of yours, so nothing changed. To see them, run:\n  baoboo access devices"
            : ownerDeviceOffLine({ state: "store_not_ok" }),
        );
        return 1;
      }
      const r = takeOwnerDeviceOff(store, ctx.deviceKey, found.key_id, {
        via: "command",
        surface: "none",
      });
      out(ownerDeviceOffLine(r));
      return r.state === "removed" || r.state === "already" ? 0 : 1;
    }

    if (o.sub === undefined || o.sub === "show") {
      if (o.history) {
        const rows = store.history();
        if (!rows.length) out("No changes recorded on this computer yet.");
        const ids = rows.flatMap((r) => historyIds(r.detail));
        const who = await namesOf(ctx, ids);
        for (const r of rows) out(accessHistoryLine(r, who));
        return 0;
      }
      if (view.state === "missing")
        say(
          "Nobody has a sharing level for this AI on this computer yet. To allow people, run:\n  baoboo allow --level ask",
        );
      else if (view.state === "damaged") say(damagedText(view));
      else if (view.state === "rolled_back") say(ACCESS_ROLLED_BACK);
      else if (view.effective?.stopped)
        out(
          stopIsOfEarlierShare(view, new BindStore(ctx.store).getBinding())
            ? "This new share has no individual approvals yet."
            : "Sharing is stopped on this computer.",
        );
      else {
        const gs = view.effective!.grants;
        out(gs.length ? "Individual approvals:" : "No individual approvals are listed.");
        const usage = new TaskStore(ctx.store);
        for (const g of gs) {
          out(
            grantLine(
              g,
              view.document!.owner_id,
              ctx.agent.handle,
              Date.now(),
              codrive,
              `  (permission ${g.grant_id})`,
            ),
          );
          const line =
            g.grantee === view.document!.owner_id
              ? undefined
              : askUsageLine(usage.askUsage(g.grantee, Date.now() - ASK_USAGE_WINDOW_MS));
          if (line) out(line);
        }
        if (listOwnerDevices(view).length > 0)
          for (const l of ownerDevicesLines(listOwnerDevices(view))) out(l);
        for (const l of accessAudienceLines(
          o.env ?? process.env,
          view,
          new AudienceMemory(ctx.store).stoppedGroups(),
          ctx.serverHas.fn,
        ))
          out(l);
        if (!readLock(ctx.lockFile))
          out(
            "Baoboo isn't running for this AI right now, so the lines about who can ask in groups and among friends come from what it last heard. They may be out of date. To see the current ones, run:\n  baoboo run",
          );
      }
      if (askRuleOn(o.env ?? process.env, ctx.serverHas.fn))
        for (const l of indexReportLines(readIndexReport(ctx.store), Date.now())) out(l);
      return 0;
    }

    if (o.sub === "stop-group" || o.sub === "stop-friends" || o.sub === "only-confirmed") {
      const memory = new AudienceMemory(ctx.store);
      const rows = audiencesInForce(view);
      const end = (r: AudienceRow): boolean => {
        const done = store.narrow(
          ctx.deviceKey,
          { kind: "audience_off", audience_id: r.audience_id },
          { via: "command", surface: "none" },
        );
        if (done.ok && r.kind === "group") memory.stopped(r.conversation_id);
        return done.ok;
      };
      if (o.sub === "only-confirmed") {
        const session = new BindStore(ctx.store).getBinding()?.nativeSessionId;
        if (o.arg !== "on" && o.arg !== "off")
          throw new Error("Say on or off, for example:\n  baoboo access only-confirmed on");
        if (!session) {
          out(
            "No conversation is shared from this computer yet. To share one, run this inside the conversation you want to share:\n  baoboo share",
          );
          return 1;
        }
        memory.setOnlyConfirmed(session, o.arg === "on");
        if (o.arg === "off") {
          say(
            groupRowsLetInForThisAi(o.env ?? process.env, ctx.serverHas.fn, ctx.store)
              ? "The individual-confirmation setting is off for this conversation."
              : friendsRowInForce(view)
                ? "Turned off. Local stops and individual link approvals still apply."
                : isOwnUseOnly(o.seams?.platform ?? process.platform)
                  ? `Turned off for this conversation. ${ownUseOnlySentence(o.seams?.platform ?? process.platform)}`
                  : `Turned off for this conversation. To see current approvals on this Mac, run:\n  baoboo access --agent ${ctx.agent.handle}`,
          );
          return 0;
        }
        const r = stopEveryRow(
          rows,
          end,
          groupRowsLetInForThisAi(o.env ?? process.env, ctx.serverHas.fn, ctx.store),
          (r) => r.kind !== "group",
        );
        out(r.text);
        return r.code;
      }
      const target = rows.find((r) =>
        o.sub === "stop-friends"
          ? r.kind === "friends"
          : r.kind === "group" &&
            (r.conversation_id === o.arg?.toLowerCase() || r.audience_id === o.arg?.toLowerCase()),
      );
      if (!target && o.sub === "stop-friends") {
        out("Friends-wide access is already off.");
        return 0;
      }
      if (!target)
        throw new Error(
          "This computer has no sharing entry for that group. To see the local sharing entries, run:\n  baoboo access",
        );
      const ok = end(target);
      out(
        !ok
          ? "Nothing was changed. Try again."
          : o.sub === "stop-friends"
            ? "Friends-wide access is off."
            : "Stopped this group's sharing on this computer.",
      );
      return ok ? 0 : 1;
    }

    if (
      o.sub === "remove" &&
      chat === undefined &&
      view.state !== "damaged" &&
      view.state !== "rolled_back"
    )
      return await removeFromAi(ctx, store, view, o.arg, out, o.env ?? process.env);

    if (o.sub === "remove" || o.sub === "lower" || o.sub === "stop") {
      if (view.state !== "ok") {
        say(
          view.state === "missing"
            ? "Nobody has a sharing level for this AI on this computer, so there is nothing to lower or stop here. To see who else may ask it, run:\n  baoboo allowed"
            : view.state === "damaged"
              ? damagedText(view)
              : ACCESS_ROLLED_BACK,
        );
        return view.state === "missing" ? 0 : 1;
      }
      const meta = { via: "command", surface: "none" };
      if (o.sub === "stop") {
        const r = store.narrow(ctx.deviceKey, { kind: "stop" }, meta);
        out(
          r.ok
            ? "Sharing is stopped on this computer."
            : notChangedText("Nothing was changed.", r.reason),
        );
        return r.ok ? 0 : 1;
      }
      const isId = !!o.arg && /^[0-9a-f-]{36}$/i.test(o.arg);
      const typed = !isId && o.arg ? parseBaobooId(o.arg.replace(/^@/, "")) : undefined;
      if (!isId && !typed)
        throw new Error(`Give a Baoboo ID, for example:\n  baoboo access ${o.sub} 12345678`);
      const mine = (view.effective?.stopped ? [] : view.effective!.grants).filter(
        (g) =>
          (isId
            ? g.grantee === o.arg!.toLowerCase() || g.grant_id === o.arg!.toLowerCase()
            : g.grantee_baoboo_id === typed) &&
          (chat === undefined || g.conversation_id === chat),
      );
      if (mine.length === 0) throw new Error("No matching individual approval was found.");
      let failed: string | undefined;
      for (const g of mine) {
        const r =
          o.sub === "remove"
            ? store.narrow(ctx.deviceKey, { kind: "revoke", grant_id: g.grant_id }, meta)
            : store.narrow(
                ctx.deviceKey,
                {
                  kind: "lower",
                  grant_id: g.grant_id,
                  ...(level ? { level } : {}),
                  ...(budget ? { budget } : {}),
                  ...(until ? { expires_at: until } : {}),
                  ...(level && level !== "sandbox" ? { tool_network: false as const } : {}),
                },
                meta,
              );
        if (!r.ok) failed ??= r.reason;
      }
      say(
        !failed
          ? "Done. This took effect at once."
          : failed === "revocation_widening"
            ? "That would give more, not less, so it was not changed. To give more, run allow with their Baoboo ID, for example:\n  baoboo allow 12345678 --budget high"
            : notChangedText("Not everything was changed.", failed),
      );
      return failed ? 1 : 0;
    }

    const me = await whoAmI(ctx, view);
    const claimed = claimedInstallationFor(ctx, me.ownerId);
    if (claimed.refusal) {
      out(claimed.refusal);
      return 1;
    }
    const inst = claimed.inst;
    if (!inst) {
      out(ACCESS_NO_PROJECT);
      return 0;
    }
    const all = await aliveFriends(ctx, await friends(ctx));
    const find = (arg: string | undefined): ActorRef => {
      const id = arg ? parseBaobooId(arg.replace(/^@/, "")) : undefined;
      if (!id) throw new Error("Give a Baoboo ID, for example:\n  baoboo allow 12345678");
      const a = all.find((f) => f.handle === id);
      if (!a)
        throw new Error(
          `${formatBaobooId(id)} is not a friend of this AI. Check the Baoboo ID in the Baoboo app, then try again.`,
        );
      return a;
    };
    const grantFor = (actor: string): Grant | undefined =>
      view.state === "ok" && !view.effective?.stopped
        ? view.effective!.grants.find((g) => g.grantee === actor && g.conversation_id === chat)
        : undefined;

    if (o.sub !== "allow") throw new Error(ACCESS_USAGE);

    const channel = confirm!.channel!;
    const ownAis = (a: ActorRef) =>
      a.type === "agent" && a.owner_actor_id?.toLowerCase() === me.ownerId;
    const targets: ActorRef[] = o.me
      ? []
      : o.arg
        ? [find(o.arg)]
        : all.filter((a) => a.id.toLowerCase() !== me.ownerId && !ownAis(a));
    const pinCheck = new IdPins(ctx.dir).see(all.map((a) => ({ actorId: a.id, handle: a.handle })));
    const badPin = targets.find((t) => !pinCheck[all.indexOf(t)]!.ok);
    const badWhy = badPin ? pinCheck[all.indexOf(badPin)] : undefined;
    if (badWhy && !badWhy.ok && badWhy.why === "pins_unreadable")
      throw new Error(
        `This computer cannot read its list of your friends' Baoboo IDs, so nobody can be allowed. Nothing was changed. If you did not touch that list, keep a copy so it can be checked. To start the list again, move the file whose name starts with baoboo-id-pins out of this folder; this computer then trusts the Baoboo IDs it sees next:\n  ${ctx.dir}`,
      );
    if (badPin)
      throw new Error(
        `the Baoboo ID ${formatBaobooId(badPin.handle ?? "")} now belongs to a different account than when this computer last saw it, so it cannot be allowed. Nothing was changed. Someone may be pretending to be ${shownName(badPin.display_name ?? "your friend")}: ask them for their Baoboo ID in person or on a call.`,
      );
    const people: Person[] = o.me ? [me.owner] : targets.map(personOf);
    if (people.some((p) => !/^[1-9][0-9]{7,11}$/.test(p.baoboo_id)))
      throw new Error(
        "Baoboo doesn't know that account's Baoboo ID yet, so nobody was allowed. Nothing was changed. Try again in a few minutes; if it says this again, run:\n  baoboo doctor",
      );
    const alike = lookalikeIds(all.map((a) => ({ id: a.id.toLowerCase(), name: a.display_name })));
    const hints: CardHints = {
      ...(me.aiName ? { ai_name: me.aiName } : {}),
      owner_name: me.owner.name,
      owner_baoboo_id: me.owner.baoboo_id,
      kinds: Object.fromEntries(
        all
          .filter((a) => a.type === "agent")
          .map((a) => [a.id.toLowerCase(), ownAis(a) ? "own_ai" : "ai"] as const),
      ),
      lookalike: [...alike],
    };
    const keyDir = ctx.dir;
    const run = async (
      p: ReturnType<typeof proposeChange> | undefined,
    ): Promise<"allowed" | "declined" | "none" | string> => {
      if (!p) return "none";
      const r = await approveProposal({
        store,
        proposal: p,
        channel,
        deviceKey: ctx.deviceKey,
        keyDir,
        hints,
        meta: confirm!.meta,
      });
      view = store.read();
      if (r.result === "declined" && r.unanswered) return "unanswered";
      return r.result === "failed" ? `failed: ${r.reason}` : r.result;
    };
    const fresh = people.filter((p) => !grantFor(p.actor_id));
    let result: string = "none";
    if (fresh.length) {
      result = await run(
        proposeAddAtAsk(view, inst, fresh, {
          ...(chat ? { conversation_id: chat } : {}),
          ...(budget ? { budget } : {}),
          ...(until ? { expires_at: until } : {}),
        }),
      );
      if (result !== "allowed") {
        out(
          result === "declined"
            ? "Nobody was allowed."
            : result === "unanswered"
              ? WINDOW_RAN_OUT_LINE
              : result === `failed: ${CALLER_REFUSED_REASON}`
                ? CALLER_REFUSED_NOTICE
                : notChangedText("Nothing was changed.", result.replace(/^failed: /, "")),
        );
        return 1;
      }
    }
    if (people.length === 1 && view.state === "ok") {
      const g = grantFor(people[0]!.actor_id);
      const want = {
        ...(level && g && level !== g.level ? { level } : {}),
        ...(budget && g && budget !== g.budget && !fresh.length ? { budget } : {}),
        ...(until !== undefined && g && !fresh.length && (until ?? undefined) !== g.expires_at
          ? { expires_at: until }
          : {}),
      };
      if (g && Object.keys(want).length) {
        try {
          result = await run(
            proposeChange(view, inst, g.grantee, {
              ...want,
              ...(chat ? { scope_conversation_id: chat } : {}),
            }),
          );
        } catch (e) {
          if (!(e instanceof ProposalError)) throw e;
          out(e.message);
          return 1;
        }
        if (result !== "allowed") {
          out(
            result === "declined"
              ? "Nothing was changed."
              : result === "unanswered"
                ? WINDOW_RAN_OUT_LINE
                : result === `failed: ${CALLER_REFUSED_REASON}`
                  ? CALLER_REFUSED_NOTICE
                  : notChangedText("Nothing was changed.", result.replace(/^failed: /, "")),
          );
          return 1;
        }
      }
    }
    let friendsOpened = false;
    let onlyConfirmedTurnedOff = false;
    if (
      !o.arg &&
      !o.me &&
      !chat &&
      !level &&
      !budget &&
      until === undefined &&
      !friendsRowInForce(view)
    ) {
      let p: ReturnType<typeof proposeAudiences>;
      try {
        p = proposeAudiences(view, inst, { friends: true });
      } catch (e) {
        if (!(e instanceof ProposalError)) throw e;
        p = undefined;
      }
      const r = await run(p);
      const memory = new AudienceMemory(ctx.store);
      if (r === "allowed") {
        friendsOpened = true;
        if (inst.source && memory.onlyConfirmed(inst.source.native_session_id)) {
          memory.setOnlyConfirmed(inst.source.native_session_id, false);
          onlyConfirmedTurnedOff = true;
        }
      } else if (r !== "none") {
        if (r === "declined") memory.notNow(FRIENDS_SCOPE);
        out(
          r === "declined"
            ? "No friends-wide approval was added on this computer."
            : r === "unanswered"
              ? WINDOW_RAN_OUT_LINE
              : r === `failed: ${CALLER_REFUSED_REASON}`
                ? CALLER_REFUSED_NOTICE
                : notChangedText("Nothing was changed.", r.replace(/^failed: /, "")),
        );
        return 1;
      }
    }
    const sayOnlyConfirmedOff = (): void => {
      if (onlyConfirmedTurnedOff)
        out(
          `Only people I confirm is off for this shared conversation. Check this AI's sharing settings in Baoboo. To turn the restriction back on, run:\n  baoboo access --agent ${ctx.agent.handle} only-confirmed on`,
        );
    };
    if (friendsOpened && result === "none") {
      out(`Done. You allowed friends of this AI to ask it on this computer. ${FRIENDS_ROW_NOTE}`);
      sayOnlyConfirmedOff();
      return 0;
    }
    if (result === "none") {
      out(
        fresh.length === 0 && people.length
          ? "They already have that."
          : "No approvals were ready for review.",
      );
      return 0;
    }
    out("Saved. Individual approvals on this computer:");
    for (const g of store.read().effective?.grants ?? [])
      out(grantLine(g, me.ownerId, ctx.agent.handle, Date.now(), codrive));
    if (friendsOpened) out(`Friends of this AI · Ask. ${FRIENDS_ROW_NOTE}`);
    sayOnlyConfirmedOff();
    return 0;
  } finally {
    if (!o.seams?.ctx) ctx.close();
  }
}

async function repairApproverKey(
  ctx: AgentContext,
  state: ApproverStatus,
  channel: ApprovalChannel | undefined,
  out: (l: string) => void,
): Promise<number> {
  if (state === "ok" || state === "unpinned") {
    out("Nothing to repair: this computer's approval key is the one Baoboo trusts.");
    return 0;
  }
  if (!channel) {
    out(ACCESS_NEEDS_SCREEN);
    return 1;
  }
  const doc = repinDoc({
    aiId: ctx.agent.actor_id,
    aiBaobooId: ctx.agent.handle,
    deviceId: ctx.agent.device_id,
    promptId: crypto.randomBytes(16).toString("hex"),
    reason: state,
    oldKeyId: (() => {
      const p = readApproverPin(approverPinFor(ctx.dir));
      return p.state === "pinned" ? approverKeyId(p.publicKey) : undefined;
    })(),
  });
  const nonce = crypto.randomBytes(16).toString("hex");
  const req = { v: 2, op: "repin", nonce, key_dir: ctx.dir, doc, timeout_s: APPROVAL_TIMEOUT_S };
  if (!RepinRequestSchema.safeParse(req).success) {
    out(
      "Nothing was changed. Try again; if it happens again, run this to see what is wrong:\n  baoboo doctor",
    );
    return 1;
  }
  let r: ApprovalResponse;
  try {
    r = await channel.request(req as unknown as ApprovalRequest);
  } catch {
    r = { decision: "deny" };
  }
  const pub = verifyRepinAnswer(r, doc);
  if (!pub) {
    out(
      r.decision === "refused"
        ? CALLER_REFUSED_NOTICE
        : "Nothing was changed. To try again, run:\n  baoboo allow --repair-key",
    );
    return 1;
  }
  if (!repinApprover(approverPinFor(ctx.dir), pub)) {
    out(
      "Baoboo couldn't save your approval settings. Run this again in Terminal.\n  baoboo allow --repair-key\nStill stuck? Run this.\n  baoboo doctor",
    );
    return 1;
  }
  out("Done. Baoboo trusts this computer's current approval key again.");
  return 0;
}

export function hasGrantStore(home: string, agent?: string): boolean {
  try {
    const ctx = buildAgentContext(home, selectAgent(new ConfigStore(home).load(), agent), {
      logName: "access",
      stderr: false,
    });
    try {
      return grantStoreFor(ctx).read().state !== "missing";
    } finally {
      ctx.close();
    }
  } catch {
    return false;
  }
}

function unreachable(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  return !status || status >= 500 || status === 408 || status === 429;
}

async function removeFromAi(
  ctx: AgentContext,
  store: ReturnType<typeof grantStoreFor>,
  view: GrantStoreView,
  arg: string | undefined,
  out: (l: string) => void,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const isId = !!arg && /^[0-9a-f-]{36}$/i.test(arg);
  const typed = !isId && arg ? parseBaobooId(arg.replace(/^@/, "")) : undefined;
  if (!isId && !typed)
    throw new Error("Give a Baoboo ID, for example:\n  baoboo access remove 12345678");
  const key = arg!.toLowerCase();
  const grants = view.state === "ok" && !view.effective?.stopped ? view.effective!.grants : [];
  const mine = grants.filter((g) =>
    isId ? g.grantee === key || g.grant_id === key : g.grantee_baoboo_id === typed,
  );
  for (const g of mine) {
    const r = store.narrow(
      ctx.deviceKey,
      { kind: "revoke", grant_id: g.grant_id },
      { via: "command", surface: "none" },
    );
    if (!r.ok) {
      out(notChangedText("Not everything was changed.", r.reason));
      return 1;
    }
  }
  const personId = mine[0]?.grantee ?? (isId ? key : undefined);
  let name = mine[0]?.grantee_name;
  let aiName = "this AI";
  const inApp = (who: string) =>
    `To remove ${who} from ${aiName}'s friends too, open ${aiName} in the Baoboo app and choose Remove next to their name.`;
  const offline = (): number => {
    if (mine.length > 0) {
      const who = name ?? "That person";
      out(`${who}'s access on this computer is removed now. ${inApp(who)}`);
      return 0;
    }
    const rows = groupRowsLetInForThisAi(env, ctx.serverHas.fn, ctx.store)
      ? audiencesInForce(view)
      : [];
    out(
      friendsRowInForce(view)
        ? "Baoboo couldn't verify this person's access. Try again later. To turn off friends-wide access now, run:\n  baoboo access stop-friends"
        : rows.length
          ? "Baoboo couldn't verify this person's group access. Try again later. To see those groups and how to stop one, run:\n  baoboo access"
          : "Baoboo couldn't verify this person's access. Try again later.",
    );
    return 1;
  };
  const owner = pinnedOwner(ctx.store);
  if (!owner) {
    if (mine.length > 0) {
      const who = name ?? "That person";
      out(
        `${who}'s access on this computer is removed now. ${who} may still be listed as this AI's friend.`,
      );
    }
    out(ownerStateNotice(ctx.store) ?? OWNER_UNKNOWN_NOTICE);
    return 1;
  }
  const owners = new Set([owner, view.top?.owner_id?.toLowerCase()].filter(Boolean));
  let list: ActorRef[];
  try {
    list = await friends(ctx);
    const me = await ctx.api.request("GET", "/v1/me", { maxRetries: 0 });
    const n = (me.data as { actor?: { display_name?: string } }).actor?.display_name;
    if (n) aiName = n;
  } catch (e) {
    if (unreachable(e)) return offline();
    throw e;
  }
  const friend = list.find((a) =>
    personId ? a.id.toLowerCase() === personId : a.handle === typed,
  );
  if (owners.has(personId ?? friend?.id.toLowerCase())) {
    if (mine.length === 0) throw new Error("No matching individual approval was found.");
    out("Done. This took effect at once.");
    return 0;
  }
  if (!friend && mine.length === 0) {
    out(
      `Nobody with that Baoboo ID is a friend of ${aiName} or has an individual approval on this computer.`,
    );
    return 1;
  }
  if (friend) name = friend.display_name;
  const target = (personId ?? friend?.id)?.toLowerCase();
  const handle = typed ?? mine[0]?.grantee_baoboo_id ?? friend?.handle;
  const now = store.read();
  if (
    target &&
    handle &&
    now.state === "ok" &&
    !now.effective?.stopped &&
    (now.effective!.audiences.some((r) => !r.excluded.some((x) => x.actor_id === target)) ||
      (askRuleOn(env, ctx.serverHas.fn) && (now.mirrored_exclusions ?? []).includes(target)))
  ) {
    const r = store.narrow(
      ctx.deviceKey,
      { kind: "audience_exclude", actor_id: target, baoboo_id: handle },
      { via: "command", surface: "none" },
    );
    if (!r.ok) {
      out(notChangedText("Not everything was changed.", r.reason));
      return 1;
    }
  }
  const who = name ?? "That person";
  if (friend && now.state !== "ok") {
    out(
      `${who} is still ${aiName}'s friend. To remove them, open ${aiName} in the Baoboo app and choose Remove next to their name.`,
    );
    return 1;
  }
  if (friend) out(`${who} can no longer ask ${aiName} on this computer. ${inApp(who)}`);
  else out(`Removed. ${who} can no longer ask ${aiName}.`);
  return 0;
}

export { audienceRowLine } from "../session-bind/grants-audience.js";

type GrantDetail = {
  mode?: string;
  added?: { grantee: string; level: string }[];
  removed?: string[];
  changed?: { grantee: string; level: string }[];
  state?: string;
};

export function historyIds(detail: unknown): string[] {
  const d = (detail ?? {}) as GrantDetail;
  return [
    ...(d.added ?? []).map((x) => x.grantee),
    ...(d.removed ?? []),
    ...(d.changed ?? []).map((x) => x.grantee),
  ].filter((x): x is string => typeof x === "string");
}

export function accessHistoryLine(
  r: { at: string; what: string; detail: unknown; meta: Record<string, unknown> },
  who: (id: string) => string,
): string {
  const d = (r.detail ?? {}) as GrantDetail;
  let what: string;
  if (r.what === "document") {
    const parts = [
      ...(d.added ?? []).map((x) => `allowed ${who(x.grantee)} (level ${x.level})`),
      ...(d.removed ?? []).map((x) => `removed ${who(x)}`),
      ...(d.changed ?? []).map((x) => `changed ${who(x.grantee)} (level ${x.level})`),
    ];
    what = parts.length
      ? parts.join("; ")
      : `sharing list updated (${(d.mode ?? "change").replace(/_/g, " ")})`;
  } else if (r.what === "revocation") what = "an older sharing list was revoked";
  else if (r.what === "recovery")
    what =
      d.state === "ok"
        ? "the sharing list was checked and repaired"
        : "Baoboo tried to repair the sharing list";
  else what = r.what.replace(/_/g, " ");
  return `${localStamp(r.at)}: ${what}${r.meta.surface === "helper-window" ? "; confirmed in the Baoboo window" : ""}`;
}
