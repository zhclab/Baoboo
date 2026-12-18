// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ASK_EVERYONE_NOTE,
  AUDIENCE_LIMITS,
  computerConfirmFacts,
  gateLevel,
  grantRowFor,
  lowerBudget,
  type BudgetPreset,
  type Grant,
  resolveAudience,
  sanitizeGroupName,
  type AudienceAttestation,
  type AudienceRow,
  type HostLevels,
} from "@baoboo/protocol";
import { askRuleOn, ruleOnAsk, type ComputerAskFacts, type ServerHas } from "../ask-rule/index.js";
import { thisAiRule } from "../ask-rule/tickets.js";
import type { Store } from "../core/store.js";
import { matchProjectDir, type GrantEvaluation } from "./grants-eval.js";
import type { GrantStoreView } from "./grants-store.js";

export function audiencesInForce(view: GrantStoreView): AudienceRow[] {
  if (view.state !== "ok" || !view.effective || view.effective.stopped) return [];
  return view.effective.audiences;
}

const originSays = (
  o: { says: "admitted" | "refused" | "nothing" } | undefined,
): "admitted" | "refused" | "none" | undefined =>
  o === undefined ? undefined : o.says === "nothing" ? "none" : o.says;

export const ownerCarriedMark = (view: GrantStoreView): { grant_id: string; rev: number } => ({
  grant_id: view.document!.owner_id,
  rev: 0,
});

export function groupOpen(view: GrantStoreView, conversationId: string): boolean {
  const id = conversationId.toLowerCase();
  return audiencesInForce(view).some((r) => r.kind === "group" && r.conversation_id === id);
}

export const friendsRowInForce = (view: GrantStoreView): boolean =>
  audiencesInForce(view).some((r) => r.kind === "friends");

const listed = (ids: readonly string[] | undefined, id: string | null | undefined): boolean =>
  !!id && !!ids && ids.some((x) => x.toLowerCase() === id.toLowerCase());

export function attestationFor(o: {
  aiId: string;
  relation: string;
  groupAsk?: AudienceAttestation["group_ask"];
  originRelation?: string | null | undefined;
  localSibling?: boolean;
  originIsOwner?: boolean;
  mentions: readonly string[];
  mentionAll: boolean;
  repliesToThisAi?: boolean;
  wakeReason: string;
  host: string;
  nativeSessionId: string;
  groupStopped?: boolean;
  linkConfirmEach?: readonly string[] | undefined;
  senderId?: string;
  originHumanId?: string | null | undefined;
}): AudienceAttestation {
  const ai = o.aiId.toLowerCase();
  return {
    sender_relation: o.relation,
    ...(o.groupAsk ? { group_ask: o.groupAsk } : {}),
    ...(o.originRelation ? { origin_relation: o.originRelation } : {}),
    ...(o.localSibling ? { local_sibling: true } : {}),
    ...(o.originIsOwner ? { origin_is_owner: true } : {}),
    mentions_this_ai: o.mentions.some((m) => m.toLowerCase() === ai) || o.repliesToThisAi === true,
    ...(o.mentionAll ? { mention_all: true } : {}),
    default_responder:
      o.wakeReason === "default_responder" &&
      o.mentions.length === 0 &&
      !o.mentionAll &&
      o.repliesToThisAi !== true,
    ...(o.mentionAll ? { mention_all: true } : {}),
    ...(o.groupStopped ? { group_stopped: true } : {}),
    ...(listed(o.linkConfirmEach, o.senderId) ? { link_confirm_each: true } : {}),
    ...(listed(o.linkConfirmEach, o.originHumanId) ? { origin_link_confirm_each: true } : {}),
    host: o.host,
    native_session_id: o.nativeSessionId,
  };
}

export function evaluateAudience(
  view: GrantStoreView,
  x: {
    sender: { id: string; type: "human" | "agent" };
    origin_human_id?: string | undefined;
    conversation_id: string;
    conversation_type: "dm" | "group";
    project_dir: string;
    host_levels: HostLevels;
    allowed?: boolean | undefined;
    budget?: BudgetPreset | undefined;
    audience: AudienceAttestation;
    origin_person?:
      | { says: "admitted"; grants: Array<{ grant_id: string; rev: number }> }
      | { says: "refused" }
      | { says: "nothing" }
      | undefined;
  },
): GrantEvaluation | undefined {
  const refused: GrantEvaluation = { ok: false, reason: "not_allowed", store_state: "ok" };
  if (x.audience.host === "codex") return audiencesInForce(view).length > 0 ? refused : undefined;
  const d = resolveAudience({
    rows: audiencesInForce(view),
    sender: x.sender,
    origin_human_id: x.origin_human_id,
    conversation_id: x.conversation_id,
    conversation_type: x.conversation_type,
    project_dir: x.project_dir,
    origin_person: originSays(x.origin_person),
    attestation: x.audience,
  });
  if (!d.ok) return d.reason === "refused" ? refused : undefined;
  if (x.allowed === false) return refused;
  if (!gateLevel("ask", x.host_levels).ok)
    return { ok: false, reason: "level_unsupported", store_state: "ok" };
  return {
    ok: true,
    level: "ask",
    budget: x.budget ? lowerBudget("heavy", x.budget) : "heavy",
    tool_network: false,
    grants:
      d.via === "row"
        ? [{ grant_id: d.row!.audience_id, rev: d.row!.rev }]
        : d.via === "person" && x.origin_person?.says === "admitted"
          ? x.origin_person.grants
          : [ownerCarriedMark(view)],
    charged_actors:
      x.sender.type === "agent" && x.origin_human_id
        ? [x.sender.id, x.origin_human_id]
        : [x.sender.id],
    epoch: view.document!.epoch,
    share_epoch: view.document!.share_epoch,
    rev_seq: view.log_seq,
    store_state: "ok",
  };
}


export interface ComputerAskInput {
  sender: { id: string; type: "human" | "agent" };
  origin_human_id?: string | undefined;
  conversation_id: string;
  conversation_type: "dm" | "group";
  project_dir: string;
  host_levels: HostLevels;
  allowed?: boolean | undefined;
  budget?: BudgetPreset | undefined;
  only_confirmed: boolean;
  group_stopped: boolean;
  link_held?: boolean | undefined;
  now?: number | undefined;
}

export function groupsStoppedHere(view: GrantStoreView): Extract<AudienceRow, { kind: "group" }>[] {
  if (view.state !== "ok" || !view.document) return [];
  const off = new Set(
    (view.log?.body.entries ?? []).flatMap((e) =>
      e.kind === "audience_off" ? [e.audience_id] : [],
    ),
  );
  return (view.document.audiences ?? []).flatMap((r) =>
    r.kind === "group" && off.has(r.audience_id) ? [r] : [],
  );
}

export function groupRowsLetIn(env: NodeJS.ProcessEnv, serverHas?: ServerHas): boolean {
  return !askRuleOn(env, serverHas);
}

export function groupRowsLetInForThisAi(
  env: NodeJS.ProcessEnv,
  serverHas: ServerHas | undefined,
  store: Pick<Store, "getKv">,
): boolean {
  return groupRowsLetIn(env, serverHas) || thisAiRule(store) !== "new";
}

export function computerWhoMayAsk(
  env: NodeJS.ProcessEnv,
  view: GrantStoreView,
  memoryStopped?: readonly string[],
  serverHas?: ServerHas,
): string[] | undefined {
  if (!askRuleOn(env, serverHas)) return undefined;
  const rows = audiencesInForce(view);
  const lines = rows.some((r) => r.kind === "friends")
    ? [
        "Friends approval · Ask, read-only. To remove the friends approval, run:\n  baoboo access stop-friends",
      ]
    : ["Anyone other than you needs an approval listed above to ask on this computer."];
  const people = new Set(
    rows.flatMap((r) =>
      r.excluded.flatMap((p) => (stoppedHere(view, p.actor_id) ? [p.baoboo_id] : [])),
    ),
  );
  for (const id of people) lines.push(`Stopped on this computer: ${id}`);
  const named = groupsStoppedHere(view);
  for (const g of named) lines.push(`Stopped on this computer: the group "${g.shown_name}"`);
  const shown = new Set(named.map((g) => g.conversation_id.toLowerCase()));
  for (const g of memoryStopped ?? [])
    if (!shown.has(g.toLowerCase()) && !groupOpen(view, g))
      lines.push(`Stopped on this computer: the group ${g.toLowerCase()}`);
  return lines;
}

const stoppedHere = (view: GrantStoreView, actorId: string): boolean =>
  audiencesInForce(view).some((r) => r.excluded.some((p) => p.actor_id === actorId)) &&
  !(view.mirrored_exclusions ?? []).includes(actorId);

export function audienceRowLine(
  r: { kind: "group"; shown_name: string; conversation_id: string } | { kind: "friends" },
): string {
  return r.kind === "group"
    ? `Everyone in "${r.shown_name}" · Ask. ${ASK_EVERYONE_NOTE.replaceAll("{ai}", "this AI")} To stop it, run:\n  baoboo access stop-group ${r.conversation_id}`
    : "Friends of this AI · Ask. To stop it, run:\n  baoboo access stop-friends";
}

export function accessAudienceLines(
  env: NodeJS.ProcessEnv,
  view: GrantStoreView,
  memoryStopped?: readonly string[],
  serverHas?: ServerHas,
): string[] {
  const old = audiencesInForce(view).map(audienceRowLine);
  const ruled = computerWhoMayAsk(env, view, memoryStopped, serverHas);
  if (!ruled) return old;
  const indent = (l: string) => `  ${l.replace(/\n/g, "\n  ")}`;
  return [
    "If this AI's page in the Baoboo app shows “Who can ask”, that setting decides, and this computer adds:",
    ...ruled.map(indent),
    ...(old.length > 0
      ? ["If the page doesn't show it yet, this AI still uses the old setting:", ...old.map(indent)]
      : []),
  ];
}

function signedDirsOf(view: GrantStoreView): string[] {
  const doc = view.document!;
  return doc.source
    ? [doc.source.project_dir]
    : [
        ...new Set([
          ...view.effective!.grants.map((g) => g.project_dir),
          ...view.effective!.audiences.map((r) => r.project_dir),
        ]),
      ];
}

export function personRowHere(
  view: GrantStoreView,
  x: { grantee: string; conversation_id: string; project_dir: string; now: number },
): ReturnType<typeof grantRowFor<Grant>> | undefined {
  if (view.state !== "ok" || !view.document || !view.effective) return undefined;
  const project = matchProjectDir(x.project_dir, signedDirsOf(view));
  if (project === undefined) return undefined;
  return grantRowFor(view.effective.grants, {
    grantee: x.grantee.toLowerCase(),
    conversation_id: x.conversation_id.toLowerCase(),
    project_dir: project,
    now: x.now,
  });
}

export function computerAskFacts(
  view: GrantStoreView | undefined,
  x: ComputerAskInput,
): { facts: ComputerAskFacts; confirmedBy: { grant_id: string; rev: number } | undefined } {
  const ok = view?.state === "ok" && !!view.document && !!view.effective;
  const asker = (x.origin_human_id ?? x.sender.id).toLowerCase();
  const now = x.now ?? Date.now();
  const conv = x.conversation_id.toLowerCase();
  const row = ok
    ? personRowHere(view, {
        grantee: asker,
        conversation_id: conv,
        project_dir: x.project_dir,
        now,
      })
    : undefined;
  const confirmed = row?.ok ? row.grant : undefined;
  const rows = ok ? view.effective!.audiences : [];
  const excluded = ok && (stoppedHere(view, x.sender.id.toLowerCase()) || stoppedHere(view, asker));
  const groupOff =
    ok &&
    x.conversation_type === "group" &&
    groupsStoppedHere(view).some((r) => r.conversation_id === conv);
  const friendsLive = rows.some((r) => r.kind === "friends");
  const facts: ComputerAskFacts = {
    at: "message",
    recorded_basis: null,
    ai_rule: "new",
    reaches_ai: true,
    ai_member: true,
    sender_member: true,
    asker: "other",
    asker_member: true,
    people_live: true,
    message_recalled: false,
    conversation_closed: false,
    ai_status: "active",
    owner_account_active: true,
    terms_pending: false,
    group_ais_paused: false,
    chain: "ok",
    owner_verified: false,
    stop_all: false,
    blocked: false,
    cut: false,
    conversation: x.conversation_type,
    answers_on: true,
    mode: "everyone",
    root: true,
    tie: true,
    chosen: true,
    burst_ok: true,
    owner_cap_ok: true,
    stranger_budget_ok: true,
    host_evidence: "none",
    host_new: true,
    sharing:
      !view || view.state === "missing" ? false : view.effective ? !view.effective.stopped : true,
    stops: ok ? "ok" : !view || view.state === "missing" ? "missing" : "stale",
    stopped: excluded || groupOff || (x.conversation_type === "group" && x.group_stopped),
    ...computerConfirmFacts({
      row: ok ? (row ?? { ok: false, reason: "scope_mismatch" }) : undefined,
      only_confirmed: x.only_confirmed,
      friends_live: friendsLive,
      link_held: x.link_held === true,
    }),
  };
  return {
    facts,
    confirmedBy: confirmed ? { grant_id: confirmed.grant_id, rev: confirmed.rev } : undefined,
  };
}

export function evaluateOnComputer(
  env: NodeJS.ProcessEnv,
  view: GrantStoreView | undefined,
  x: ComputerAskInput,
  serverHas?: ServerHas,
): GrantEvaluation | undefined {
  const { facts, confirmedBy } = computerAskFacts(view, x);
  const a = ruleOnAsk(env, facts, serverHas);
  if (a.rule === "off" || a.decision.outcome === "legacy_path") return undefined;
  const d = a.decision;
  const state = view?.state ?? "missing";
  if (d.outcome !== "allow") {
    switch (d.rule) {
      case "T7.2":
        return { ok: false, reason: "sharing_stopped", store_state: state };
      case "T7.3":
        return { ok: false, reason: "grant_store_unavailable", store_state: state };
      case "T7.5":
        return { ok: false, reason: "no_grant", store_state: "ok" };
      default:
        return { ok: false, reason: "not_allowed", store_state: state };
    }
  }
  const doc = view!.document!;
  const signedDirs = signedDirsOf(view!);
  const project = matchProjectDir(x.project_dir, signedDirs);
  if (project === undefined || !signedDirs.includes(project))
    return { ok: false, reason: "scope_mismatch", store_state: "ok" };
  if (x.allowed === false) return { ok: false, reason: "not_allowed", store_state: "ok" };
  if (!gateLevel("ask", x.host_levels).ok)
    return { ok: false, reason: "level_unsupported", store_state: "ok" };
  return {
    ok: true,
    level: "ask",
    budget: x.budget ? lowerBudget("heavy", x.budget) : "heavy",
    tool_network: false,
    grants: confirmedBy && facts.only_confirmed ? [confirmedBy] : [ownerCarriedMark(view!)],
    charged_actors:
      x.sender.type === "agent" && x.origin_human_id
        ? [x.sender.id, x.origin_human_id]
        : [x.sender.id],
    epoch: doc.epoch,
    share_epoch: doc.share_epoch,
    rev_seq: view!.log_seq,
    store_state: "ok",
  };
}

const K_NOT_NOW = (id: string): string => `audience.not_now.${id}`;
const K_STOPPED = (id: string): string => `audience.stopped.${id}`;
const K_ONLY_CONFIRMED = (session: string): string => `audience.only_confirmed.${session}`;
export const FRIENDS_SCOPE = "friends";

export interface WaitingGroup {
  conversation_id: string;
  name: string;
  added_at: string;
}

export class AudienceMemory {
  constructor(
    private readonly store: Pick<Store, "getKv" | "setKv"> &
      Partial<Pick<Store, "kvKeysWithPrefix">>,
    private readonly now: () => number = Date.now,
  ) {}

  private at(key: string): number | undefined {
    const v = Number(this.store.getKv(key));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  }

  notNow(scope: string): void {
    this.store.setKv(K_NOT_NOW(scope.toLowerCase()), String(this.now()));
  }
  declinedRecently(scope: string): boolean {
    const t = this.at(K_NOT_NOW(scope.toLowerCase()));
    return t !== undefined && this.now() - t < AUDIENCE_LIMITS.not_now_ms;
  }

  stopped(conversationId: string): void {
    this.store.setKv(K_STOPPED(conversationId.toLowerCase()), String(this.now()));
  }
  wasStopped(conversationId: string): boolean {
    return this.at(K_STOPPED(conversationId.toLowerCase())) !== undefined;
  }
  stoppedGroups(): string[] | undefined {
    if (!this.store.kvKeysWithPrefix) return undefined;
    const prefix = K_STOPPED("");
    return this.store
      .kvKeysWithPrefix(prefix)
      .filter((k) => this.store.getKv(k) && this.at(k) !== undefined)
      .map((k) => k.slice(prefix.length));
  }
  stoppedSince(conversationId: string, addedAt: string): boolean {
    const t = this.at(K_STOPPED(conversationId.toLowerCase()));
    return t !== undefined && Date.parse(addedAt) <= t;
  }

  onlyConfirmed(session: string): boolean {
    return this.store.getKv(K_ONLY_CONFIRMED(session)) === "1";
  }
  setOnlyConfirmed(session: string, on: boolean): void {
    this.store.setKv(K_ONLY_CONFIRMED(session), on ? "1" : "");
  }

  pick(groups: readonly WaitingGroup[], open: (conversationId: string) => boolean): WaitingGroup[] {
    const seen = new Set<string>();
    const out: WaitingGroup[] = [];
    for (const g of groups) {
      const id = g.conversation_id.toLowerCase();
      if (seen.has(id) || open(id)) continue;
      seen.add(id);
      if (this.declinedRecently(id) || this.stoppedSince(id, g.added_at)) continue;
      out.push({ ...g, conversation_id: id, name: sanitizeGroupName(g.name) });
      if (out.length === AUDIENCE_LIMITS.window_groups_max) break;
    }
    return out;
  }
}

export function linkReportFields(
  view: GrantStoreView,
  o: { onlyConfirmed: boolean; handledSeq: number | undefined },
): { only_confirmed: boolean; friends_signed_out: string[]; handled_seq?: number } {
  const row = audiencesInForce(view).find((r) => r.kind === "friends");
  const out = [...new Set((row?.excluded ?? []).map((p) => p.actor_id.toLowerCase()))].slice(
    0,
    AUDIENCE_LIMITS.excluded_max,
  );
  return {
    only_confirmed: o.onlyConfirmed,
    friends_signed_out: out,
    ...(o.handledSeq !== undefined ? { handled_seq: o.handledSeq } : {}),
  };
}

export function askStopsReport(
  view: GrantStoreView,
  memoryStoppedGroups: readonly string[] | undefined,
): { people: string[]; groups: string[] } | undefined {
  if (view.state !== "ok" || !view.document || !view.effective || !memoryStoppedGroups)
    return undefined;
  const people = [
    ...new Set(
      audiencesInForce(view).flatMap((r) => r.excluded.map((p) => p.actor_id.toLowerCase())),
    ),
  ];
  const groups = new Set(groupsStoppedHere(view).map((r) => r.conversation_id.toLowerCase()));
  for (const g of memoryStoppedGroups) if (!groupOpen(view, g)) groups.add(g.toLowerCase());
  if (people.length > 500 || groups.size > 200) return undefined;
  return { people, groups: [...groups] };
}
