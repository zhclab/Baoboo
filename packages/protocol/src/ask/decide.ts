// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific


export type Mode = "friends" | "everyone" | "chosen" | "nobody";
export type Basis = "owner" | "friend" | "chosen" | "stranger";
export type Action =
  | "add_friend"
  | "open_dm"
  | "try_later"
  | "ask_again"
  | "ask_owner"
  | "update_computer"
  | "none";

export interface Hint {
  text: string;
  action: Action;
}


export interface AskFacts {
  kind: "ask";
  where: "server" | "computer";
  at: "message" | "boundary";
  recorded_basis: Basis | null;
  ai_rule: "old" | "new";

  reaches_ai: boolean;
  ai_member: boolean;
  sender_member: boolean;
  asker: "owner" | "other" | "unknown";
  asker_member: boolean;
  people_live: boolean;

  message_recalled: boolean;
  conversation_closed: boolean;
  ai_status: "active" | "paused" | "stopped" | "gone";
  owner_account_active: boolean;
  terms_pending: boolean;
  group_ais_paused: boolean;
  chain: "ok" | "loop" | "human_stopped" | "hop_limit";

  owner_verified: boolean;

  stop_all: boolean;
  blocked: boolean;
  cut: boolean;
  conversation: "dm" | "group";
  answers_on: boolean;
  mode: Mode;
  root: boolean;
  tie: boolean;
  chosen: boolean;
  burst_ok: boolean;
  owner_cap_ok: boolean;
  stranger_budget_ok: boolean;

  host_evidence: "fresh" | "stale" | "none";
  host_new: boolean;
  sharing: boolean;
  stops: "ok" | "stale" | "missing";
  stopped: boolean;
  only_confirmed: boolean;
  confirmed: boolean;
}

export type AskReason =
  | "not_addressed"
  | "not_member"
  | "no_asker"
  | "actor_gone"
  | "recalled"
  | "closed"
  | "ai_gone"
  | "ai_stopped"
  | "ai_paused"
  | "ais_paused_here"
  | "chain_stopped"
  | "chain_limit"
  | "sharing_paused"
  | "blocked"
  | "cut"
  | "answers_off_here"
  | "nobody"
  | "not_friend"
  | "not_chosen"
  | "no_question"
  | "basis_changed"
  | "too_fast"
  | "owner_limit"
  | "stranger_limit"
  | "computer_needs_update"
  | "sharing_off"
  | "computer_check_needed"
  | "stopped_on_computer"
  | "needs_confirmation";

export type AskDecision =
  | { outcome: "legacy_path"; rule: string }
  | {
      outcome: "allow";
      rule: string;
      lane: "owner" | "ask_readonly";
      basis: Basis;
      queue: "first" | "after_friends";
      charge_stranger: boolean;
      readiness: "ready" | "unknown";
    }
  | { outcome: "hold"; rule: string; reason: AskReason; hint: Hint }
  | {
      outcome: "refuse";
      rule: string;
      reason: AskReason;
      visible: "silent" | "asker";
      hint: Hint | null;
      revoke: boolean;
    };

export const OWNER_INACTIVE_HINT: Hint = {
  text: "{ai} isn't answering right now. Try again later.",
  action: "try_later",
};

export const ASK_HINTS: Record<AskReason, Hint | null> = {
  not_addressed: null,
  not_member: null,
  no_asker: null,
  actor_gone: null,
  recalled: null,
  closed: null,
  chain_stopped: null,
  no_question: null,
  ai_gone: { text: "{ai} is no longer here.", action: "none" },
  ai_stopped: {
    text: "{ai} is turned off right now. Only {owner} can turn it back on.",
    action: "ask_owner",
  },
  ai_paused: { text: "{ai} is paused right now. Try again later.", action: "try_later" },
  ais_paused_here: {
    text: "AIs are paused in this group for now. Try again later.",
    action: "try_later",
  },
  chain_limit: {
    text: "The AIs here answered each other too many times in a row, so they stopped. Send a new message to go on.",
    action: "ask_again",
  },
  sharing_paused: {
    text: "AI sharing is paused. Baoboo is holding your question.",
    action: "try_later",
  },
  blocked: {
    text: "Only friends of {ai} can ask it. You can send a friend request.",
    action: "add_friend",
  },
  cut: {
    text: "Only friends of {ai} can ask it. Add {ai} to send {owner} a request.",
    action: "add_friend",
  },
  answers_off_here: { text: "{ai} does not answer in this group.", action: "none" },
  nobody: { text: "{ai} only answers {owner} right now.", action: "ask_owner" },
  not_friend: {
    text: "Only friends of {ai} can ask it. You can send a friend request.",
    action: "add_friend",
  },
  not_chosen: {
    text: "{owner} picks who can ask {ai}. Ask {owner} to add you.",
    action: "ask_owner",
  },
  basis_changed: {
    text: "This question was not answered because something changed. Send it again.",
    action: "ask_again",
  },
  too_fast: {
    text: "You are sending questions very fast. Try again in a minute.",
    action: "try_later",
  },
  owner_limit: {
    text: "{ai} has reached the limit {owner} set for today. Try again tomorrow.",
    action: "try_later",
  },
  stranger_limit: {
    text: "{ai} reached a question limit for people it does not know. Try again around {time}, or add {ai} as a friend to ask without this limit.",
    action: "add_friend",
  },
  computer_needs_update: {
    text: "{ai} cannot answer until {owner} updates Baoboo on their computer.",
    action: "ask_owner",
  },
  sharing_off: { text: "{owner} is not sharing {ai} right now.", action: "ask_owner" },
  computer_check_needed: {
    text: "{ai} cannot answer right now. {owner} needs to open Baoboo on their computer.",
    action: "ask_owner",
  },
  stopped_on_computer: {
    text: "{ai} can't take your question here.",
    action: "ask_owner",
  },
  needs_confirmation: {
    text: "{owner} confirms each person on their computer before {ai} takes their questions.",
    action: "try_later",
  },
};

const friend = (f: AskFacts): boolean => f.root && f.tie;

export function basisNow(f: AskFacts): Exclude<Basis, "owner"> | null {
  if (f.conversation === "group" && !f.answers_on) return null;
  if (f.conversation === "dm" && !friend(f)) return null;
  switch (f.mode) {
    case "nobody":
      return null;
    case "friends":
      return friend(f) ? "friend" : null;
    case "chosen":
      return f.chosen ? "chosen" : null;
    case "everyone":
      return friend(f) ? "friend" : "stranger";
  }
}

const silent = (rule: string, reason: AskReason, f: AskFacts): AskDecision => ({
  outcome: "refuse",
  rule,
  reason,
  visible: "silent",
  hint: null,
  revoke: f.at === "boundary",
});
const tell = (rule: string, reason: AskReason, f: AskFacts, hint?: Hint): AskDecision => ({
  outcome: "refuse",
  rule,
  reason,
  visible: "asker",
  hint: hint ?? ASK_HINTS[reason],
  revoke: f.at === "boundary",
});
const hold = (rule: string, reason: AskReason): AskDecision => ({
  outcome: "hold",
  rule,
  reason,
  hint: ASK_HINTS[reason] as Hint,
});

interface AskRule {
  id: string;
  when: (f: AskFacts) => boolean;
  then: (f: AskFacts) => AskDecision;
}

const onServer = (f: AskFacts): boolean => f.where === "server";
const onComputer = (f: AskFacts): boolean => f.where === "computer";

export const ASK_RULES: readonly AskRule[] = [
  {
    id: "E0",
    when: (f) => f.ai_rule === "old",
    then: () => ({ outcome: "legacy_path", rule: "E0" }),
  },

  { id: "T0.1", when: (f) => !f.reaches_ai, then: (f) => silent("T0.1", "not_addressed", f) },
  {
    id: "T0.2",
    when: (f) => !f.ai_member || !f.sender_member,
    then: (f) => silent("T0.2", "not_member", f),
  },
  { id: "T0.3", when: (f) => f.asker === "unknown", then: (f) => silent("T0.3", "no_asker", f) },
  { id: "T0.4", when: (f) => !f.asker_member, then: (f) => silent("T0.4", "not_member", f) },
  { id: "T0.5", when: (f) => !f.people_live, then: (f) => silent("T0.5", "actor_gone", f) },

  { id: "T2.1", when: (f) => f.message_recalled, then: (f) => silent("T2.1", "recalled", f) },
  { id: "T2.2", when: (f) => f.conversation_closed, then: (f) => silent("T2.2", "closed", f) },
  { id: "T2.3", when: (f) => f.ai_status === "gone", then: (f) => tell("T2.3", "ai_gone", f) },
  {
    id: "T2.4",
    when: (f) => f.ai_status === "stopped" || !f.owner_account_active,
    then: (f) =>
      tell("T2.4", "ai_stopped", f, f.owner_account_active ? undefined : OWNER_INACTIVE_HINT),
  },
  {
    id: "T2.5",
    when: (f) => f.ai_status === "paused" || f.terms_pending,
    then: (f) => tell("T2.5", "ai_paused", f),
  },
  {
    id: "T2.6",
    when: (f) => f.conversation === "group" && f.group_ais_paused,
    then: (f) => tell("T2.6", "ais_paused_here", f),
  },
  {
    id: "T2.7",
    when: (f) => f.chain === "human_stopped",
    then: (f) => silent("T2.7", "chain_stopped", f),
  },
  {
    id: "T2.8",
    when: (f) => f.chain === "loop" || f.chain === "hop_limit",
    then: (f) => tell("T2.8", "chain_limit", f),
  },

  {
    id: "T1",
    when: (f) => f.asker === "owner",
    then: (f) => ({
      outcome: "allow",
      rule: "T1",
      lane: onComputer(f) && f.owner_verified ? "owner" : "ask_readonly",
      basis: "owner",
      queue: "first",
      charge_stranger: false,
      readiness: onComputer(f) || f.host_evidence === "fresh" ? "ready" : "unknown",
    }),
  },

  { id: "T2.9", when: (f) => f.stop_all, then: () => hold("T2.9", "sharing_paused") },
  { id: "T3", when: (f) => f.blocked, then: (f) => tell("T3", "blocked", f) },
  { id: "T4", when: (f) => f.cut, then: (f) => tell("T4", "cut", f) },
  {
    id: "T5",
    when: (f) => f.conversation === "group" && !f.answers_on,
    then: (f) =>
      tell(
        "T5",
        "answers_off_here",
        f,
        friend(f) && f.mode !== "nobody" && (f.mode !== "chosen" || f.chosen)
          ? {
              text: "{ai} does not answer in this group.",
              action: "open_dm",
            }
          : undefined,
      ),
  },
  { id: "T6.1", when: (f) => f.mode === "nobody", then: (f) => tell("T6.1", "nobody", f) },
  {
    id: "T6.2",
    when: (f) => f.conversation === "dm" && !friend(f),
    then: (f) => tell("T6.2", "not_friend", f),
  },
  {
    id: "T6.3",
    when: (f) => f.mode === "friends" && !friend(f),
    then: (f) => tell("T6.3", "not_friend", f),
  },
  {
    id: "T6.4",
    when: (f) => f.mode === "chosen" && !f.chosen,
    then: (f) => tell("T6.4", "not_chosen", f),
  },

  {
    id: "F1",
    when: (f) => f.at === "boundary" && (f.recorded_basis === null || f.recorded_basis === "owner"),
    then: (f) => silent("F1", "no_question", f),
  },
  {
    id: "F2",
    when: (f) =>
      f.at === "boundary" && f.recorded_basis !== "stranger" && basisNow(f) === "stranger",
    then: (f) => tell("F2", "basis_changed", f),
  },

  {
    id: "L1",
    when: (f) => f.at === "message" && !f.burst_ok,
    then: (f) => tell("L1", "too_fast", f),
  },
  { id: "L2", when: (f) => !f.owner_cap_ok, then: () => hold("L2", "owner_limit") },
  {
    id: "L3",
    when: (f) => f.at === "message" && basisNow(f) === "stranger" && !f.stranger_budget_ok,
    then: (f) => tell("L3", "stranger_limit", f),
  },

  {
    id: "T7.1",
    when: (f) => onServer(f) && f.host_evidence !== "none" && !f.host_new,
    then: (f) => tell("T7.1", "computer_needs_update", f),
  },
  {
    id: "T7.2",
    when: (f) => (onComputer(f) || f.host_evidence !== "none") && !f.sharing,
    then: (f) => tell("T7.2", "sharing_off", f),
  },
  {
    id: "T7.3",
    when: (f) => onComputer(f) && f.stops !== "ok",
    then: (f) => tell("T7.3", "computer_check_needed", f),
  },
  {
    id: "T7.4",
    when: (f) => (onComputer(f) || f.host_evidence === "fresh") && f.stops === "ok" && f.stopped,
    then: (f) => tell("T7.4", "stopped_on_computer", f),
  },
  {
    id: "T7.5",
    when: (f) => (onComputer(f) || f.host_evidence === "fresh") && f.only_confirmed && !f.confirmed,
    then: () => hold("T7.5", "needs_confirmation"),
  },

  {
    id: "OK",
    when: () => true,
    then: (f) => {
      const basis = basisNow(f) as Exclude<Basis, "owner">;
      return {
        outcome: "allow",
        rule: "OK",
        lane: "ask_readonly",
        basis,
        queue: basis === "stranger" ? "after_friends" : "first",
        charge_stranger: basis === "stranger" && f.at === "message" && onServer(f),
        readiness:
          onComputer(f) || (f.host_evidence === "fresh" && f.stops === "ok") ? "ready" : "unknown",
      };
    },
  },
];

function decideAsk(f: AskFacts): AskDecision {
  for (const r of ASK_RULES) if (r.when(f)) return r.then(f);
  throw new Error("unreachable: the last rule always matches");
}

export function askState(d: AskDecision): {
  allowed: "yes" | "no" | "unknown" | "legacy";
  reason: AskReason | null;
  hint: Hint | null;
} {
  if (d.outcome === "legacy_path") return { allowed: "legacy", reason: null, hint: null };
  if (d.outcome === "allow")
    return { allowed: d.readiness === "ready" ? "yes" : "unknown", reason: null, hint: null };
  return { allowed: "no", reason: d.reason, hint: d.hint };
}

export function summarizeAll(decisions: readonly AskDecision[]): Hint | null {
  const told = decisions.filter(
    (d): d is Extract<AskDecision, { outcome: "refuse" }> =>
      d.outcome === "refuse" && d.visible === "asker",
  );
  if (told.length === 0) return null;
  const addable = told.some((d) => d.hint?.action === "add_friend");
  return {
    text:
      told.length === 1
        ? "1 AI here cannot answer you right now."
        : `${told.length} AIs here cannot answer you right now.`,
    action: addable ? "add_friend" : "none",
  };
}


export type Kind = "human" | "ai";
export type Scope = "root" | "root_edge" | "edge";
export type TieName = "root" | "ai";
export type SenderConsent = "human_sent" | "owner_released" | "owner_offered" | "none";
export type Bucket = "person_hour" | "person_day" | "same_person_day";

export const PERSON_BUCKETS: readonly Bucket[] = ["person_hour", "person_day", "same_person_day"];

export function bucketsFor(to: Kind): readonly Bucket[] {
  return to === "ai" ? [] : PERSON_BUCKETS;
}

export interface RequestCreateFacts {
  kind: "request.create";
  from: Kind;
  to: Kind;
  via: "search" | "card" | "group" | "my_friend_to_my_ai";
  same_side: boolean;
  people_live: boolean;
  blocked: boolean;
  root: boolean;
  already: boolean;
  open_request: "none" | "same" | "reverse";
  open_gen_current: boolean;
  open_expired: boolean;
  open_valid: boolean;
  tries_ok: boolean;
  person_buckets_ok: boolean;
  target_flood_ok: boolean;
}

export interface RequestReleaseFacts {
  kind: "request.release";
  by: "sender_owner" | "sender_ai" | "other";
  status: RequestStatus;
  to: Kind;
  gen_current: boolean;
  expired: boolean;
  blocked: boolean;
  person_buckets_ok: boolean;
}

export type RequestStatus =
  "awaiting_requester_owner" | "awaiting_target" | "awaiting_target_owner" | "closed";

export interface RequestAcceptFacts {
  kind: "request.accept";
  by: "target_human" | "target_owner" | "target_ai" | "sender_side" | "other";
  status: RequestStatus;
  from: Kind;
  sender_consent: SenderConsent;
  to: Kind;
  scope: Scope;
  gen_current: boolean;
  removal_gen_current: boolean;
  expired: boolean;
  blocked: boolean;
  root: boolean;
  tie: boolean;
  people_live: boolean;
}

export interface LinkJoinFacts {
  kind: "link.join";
  link: "person" | "ai";
  link_state: "live" | "off";
  joiner: Kind;
  same_side: boolean;
  people_live: boolean;
  blocked: boolean;
  cut: boolean;
  removed_by_owner: boolean;
  root: boolean;
  tie: boolean;
  open_request: "none" | "live" | "dead";
  gen_current: boolean;
  removal_gen_current: boolean;
  tries_ok: boolean;
  person_buckets_ok: boolean;
}

export interface TieEndFacts {
  kind: "tie.end";
  what: "one_ai" | "person";
  by: "owner_side_human" | "person" | "an_ai" | "other";
  exists: boolean;
}

export interface GroupAddFacts {
  kind: "group.add";
  at: "create" | "add" | "readd" | "owner_answers";
  adder: "human" | "device";
  adder_member: boolean;
  target: Kind;
  target_member: boolean;
  adder_owns_target: boolean;
  owner_member: boolean;
  adder_is_friend: boolean;
  blocked: boolean;
  cut: boolean;
  people_live: boolean;
  group_full: boolean;
  answered_by: "owner" | "the_ai" | "other" | "na";
  gen_current: boolean;
}

export interface MigrateTieFacts {
  kind: "migrate.tie";
  tie: "root" | "ai" | "ai_ai" | "same_side";
  root: boolean;
  ended: boolean;
  blocked: boolean;
  removed: boolean;
  narrowed: boolean;
  unconfirmed: boolean;
}

export interface MigrateRequestFacts {
  kind: "migrate.request";
  status: "pending" | "awaiting_owner" | "awaiting_requester_owner" | "decided";
  from: Kind;
  to: Kind;
  root: boolean;
  crossed: boolean;
  sender_consent: "human_sent" | "owner_released" | "none";
  removal_since: boolean;
}

export type ConsentReason =
  | "same_side"
  | "gone"
  | "unavailable"
  | "already"
  | "already_open"
  | "not_your_friend"
  | "too_many_tries"
  | "limit"
  | "ai_cannot_decide"
  | "not_yours"
  | "closed"
  | "unproved"
  | "stale_generation"
  | "stale_root_gone"
  | "stale_removal"
  | "changed_meanwhile"
  | "link_off"
  | "ais_cannot_join_links"
  | "nothing_to_end"
  | "device_cannot_add"
  | "not_a_member"
  | "already_member"
  | "group_full"
  | "not_friend";

export const CONSENT_HINTS: Record<ConsentReason, Hint> = {
  same_side: { text: "That is you, or one of your own AIs.", action: "none" },
  gone: { text: "This person or AI is not available.", action: "none" },
  unavailable: { text: "This person or AI is not available.", action: "none" },
  already: { text: "You are friends already.", action: "none" },
  already_open: {
    text: "There is already a request between you.",
    action: "none",
  },
  not_your_friend: {
    text: "You can only offer your AI to your own friends. Add this person first.",
    action: "add_friend",
  },
  too_many_tries: { text: "Too many tries. Try again in an hour.", action: "try_later" },
  limit: {
    text: "You have sent a lot of friend requests. You can send again around {time}.",
    action: "try_later",
  },
  ai_cannot_decide: { text: "Only {owner} can answer this.", action: "ask_owner" },
  not_yours: { text: "This request is not yours to answer.", action: "none" },
  closed: { text: "This request is closed. Send a new one.", action: "ask_again" },
  stale_generation: {
    text: "This request is from before your connection changed.",
    action: "ask_again",
  },
  unproved: { text: "This request is closed. Send a new one.", action: "ask_again" },
  stale_root_gone: {
    text: "You and {owner} are no longer friends, so this request is closed. Send a new one.",
    action: "ask_again",
  },
  stale_removal: {
    text: "This request is from before a change to who may use this AI. Ask for a new one.",
    action: "ask_again",
  },
  changed_meanwhile: {
    text: "Something changed between you two just now. Open the link again.",
    action: "ask_again",
  },
  link_off: { text: "This link is turned off. Ask {owner} for a new one.", action: "ask_owner" },
  ais_cannot_join_links: { text: "Only a person can open an invite link.", action: "none" },
  nothing_to_end: { text: "There is nothing to remove.", action: "none" },
  device_cannot_add: { text: "Only a person can add members.", action: "none" },
  not_a_member: { text: "Only members can add people to this group.", action: "none" },
  already_member: { text: "Already in this group.", action: "none" },
  group_full: { text: "This group is full (200 members).", action: "none" },
  not_friend: { text: "You can only add your own friends. Add them first.", action: "add_friend" },
};

export type ConsentDecision =
  | { outcome: "refuse"; rule: string; reason: ConsentReason; hint: Hint; charge_try: boolean }
  | {
      outcome: "request";
      rule: string;
      scope: Scope;
      status: Exclude<RequestStatus, "closed">;
      charge: readonly Bucket[];
      charge_try: boolean;
      sender_consent: SenderConsent;
      closes_stale_request: boolean;
    }
  | {
      outcome: "ties";
      rule: string;
      ties: readonly TieName[];
      clears_cut: boolean;
      clears_removal: boolean;
    }
  | {
      outcome: "released";
      rule: string;
      status: "awaiting_target" | "awaiting_target_owner";
      charge: readonly Bucket[];
      sender_consent: "owner_released";
    }
  | {
      outcome: "ended";
      rule: string;
      ends: "this_tie" | "every_tie_between_the_sides";
      bumps_generation: boolean;
      blocks_link_return: boolean;
    }
  | {
      outcome: "add";
      rule: string;
      readers: readonly ("target" | "owner_through_ai")[];
      floor: "next_message";
      disclose: boolean;
    }
  | { outcome: "ask_ai_owner"; rule: string }
  | {
      outcome: "keep";
      rule: string;
      as: "tie" | "request";
      scope?: Scope;
      status?: Exclude<RequestStatus, "closed">;
      sender_consent?: SenderConsent;
    }
  | {
      outcome: "retire";
      rule: string;
      why:
        | "ended_before"
        | "blocked"
        | "no_owner_friendship"
        | "removed"
        | "narrowed"
        | "scope_unproved"
        | "sender_unproved";
      also: "cut" | "removed_list" | "none";
      owner_action: "invite_back" | "add_back" | "send_request" | "none";
    }
  | { outcome: "untouched"; rule: string };

const no = (rule: string, reason: ConsentReason, charge_try = false): ConsentDecision => ({
  outcome: "refuse",
  rule,
  reason,
  hint: CONSENT_HINTS[reason],
  charge_try,
});

export function changeFits(from: Kind, to: Kind, scope: Scope, consent: SenderConsent): boolean {
  if (consent === "none") return false;
  if ((from === "human") !== (consent === "human_sent")) return false;
  if ((from === "human" && to === "human") !== (scope === "root")) return false;
  if (consent === "owner_offered" && !(to === "human" && scope === "edge")) return false;
  return true;
}

export function storedRequestStands(
  from: Kind,
  to: Kind,
  scope: Scope,
  consent: SenderConsent,
  status: RequestStatus,
): boolean {
  if (status === "closed") return false;
  if (status === "awaiting_requester_owner")
    return from === "ai" && consent === "none" && changeFits(from, to, scope, "owner_released");
  return (
    changeFits(from, to, scope, consent) &&
    status === (to === "ai" ? "awaiting_target_owner" : "awaiting_target")
  );
}

export function changeText(
  from: Kind,
  to: Kind,
  scope: Scope,
  consent: SenderConsent,
  viewer: "sender_side" | "answering_side",
): string | null {
  const held = consent === "none" && from === "ai";
  if (held && viewer === "answering_side") return null;
  const c: SenderConsent = held ? "owner_released" : consent;
  if (!changeFits(from, to, scope, c)) return null;
  const sender = viewer === "sender_side";
  if (from === "human" && to === "human")
    return sender
      ? "You and {to} become friends when {to} accepts."
      : "{from} wants to be friends with you.";
  if (from === "human")
    return scope === "edge"
      ? sender
        ? "{to} is an AI of your friend {to_owner}. Only {to} is added, when {to_owner} accepts."
        : "{from}, your friend, wants to add {to}. Only {to} is added."
      : sender
        ? "Adding {to} also adds its owner, {to_owner}. You become friends with both when {to_owner} accepts."
        : "{from} wants to add {to}. Accepting makes you and {to} both friends of {from}.";
  if (to === "human") {
    if (c === "owner_offered")
      return sender
        ? "You invite your friend {to} to add {from}. Only {from} is added, when {to} accepts."
        : "Your friend {from_owner} invites you to add their AI, {from}. Only {from} is added.";
    return scope === "edge"
      ? sender
        ? "{from} wants to add your friend {to}. Only {from} is added, when {to} accepts."
        : "{from}, an AI of your friend {from_owner}, wants to add you. Only {from} is added."
      : sender
        ? "{from} wants to add {to}. If {to} accepts, you and {from} both become friends of {to}."
        : "{from}, an AI owned by {from_owner}, wants to add you. Accepting makes you friends with {from_owner} and with {from}.";
  }
  return scope === "edge"
    ? sender
      ? "{from} wants to connect with {to}, an AI of your friend {to_owner}. Only the two AIs are connected, when {to_owner} accepts."
      : "{from}, an AI of your friend {from_owner}, wants to connect with {to}. Only the two AIs are connected."
    : sender
      ? "{from} wants to connect with {to}, an AI owned by {to_owner}. If {to_owner} accepts, you and {to_owner} become friends and the two AIs are connected."
      : "{from}, an AI owned by {from_owner}, wants to connect with {to}. Accepting makes you and {from_owner} friends, and connects the two AIs.";
}

function requestCreate(f: RequestCreateFacts): ConsentDecision {
  if (f.same_side) return no("C1.1", "same_side");
  if (!f.tries_ok) return no("C1.2", "too_many_tries");
  if (!f.people_live) return no("C1.3", "gone", true);
  if (f.blocked) return no("C1.4", "unavailable", true);
  if (f.via === "my_friend_to_my_ai" && !(f.from === "ai" && f.to === "human"))
    return no("C1.5", "not_yours", true);
  if (f.via === "my_friend_to_my_ai" && !f.root) return no("C1.6", "not_your_friend", true);
  if (f.already) return no("C1.7", "already", true);
  const alive = f.open_request !== "none" && f.open_gen_current && !f.open_expired && f.open_valid;
  if (alive && f.open_request === "reverse" && f.from === "human" && f.to === "human")
    return { outcome: "ties", rule: "C2", ties: ["root"], clears_cut: true, clears_removal: false };
  if (alive) return no("C2.1", "already_open", true);
  const closes_stale_request = f.open_request !== "none";
  const scope: Scope =
    f.from === "human" && f.to === "human" ? "root" : f.root ? "edge" : "root_edge";
  const ownerActs = f.via === "my_friend_to_my_ai";
  const buckets = ownerActs ? [] : bucketsFor(f.to);
  if (!f.target_flood_ok) return no("C4.1", "gone", true);
  if (f.from === "ai" && !ownerActs)
    return {
      outcome: "request",
      rule: "C5.1",
      scope,
      status: "awaiting_requester_owner",
      charge: [],
      charge_try: true,
      sender_consent: "none",
      closes_stale_request,
    };
  if (buckets.length > 0 && !f.person_buckets_ok) return no("C4.2", "limit", true);
  return {
    outcome: "request",
    rule: "C5.2",
    scope,
    status: f.to === "ai" ? "awaiting_target_owner" : "awaiting_target",
    charge: buckets,
    charge_try: true,
    sender_consent: ownerActs ? "owner_offered" : "human_sent",
    closes_stale_request,
  };
}

function requestRelease(f: RequestReleaseFacts): ConsentDecision {
  if (f.by === "sender_ai") return no("C6.1", "ai_cannot_decide");
  if (f.by !== "sender_owner") return no("C6.2", "not_yours");
  if (f.status !== "awaiting_requester_owner" || f.expired) return no("C6.3", "closed");
  if (!f.gen_current) return no("C6.4", "stale_generation");
  if (f.blocked) return no("C6.5", "unavailable");
  const buckets = bucketsFor(f.to);
  if (buckets.length > 0 && !f.person_buckets_ok) return no("C6.6", "limit");
  return {
    outcome: "released",
    rule: "C6",
    status: f.to === "ai" ? "awaiting_target_owner" : "awaiting_target",
    charge: buckets,
    sender_consent: "owner_released",
  };
}

function requestAccept(f: RequestAcceptFacts): ConsentDecision {
  if (f.by === "target_ai") return no("C7.1", "ai_cannot_decide");
  if (f.status === "closed" || f.status === "awaiting_requester_owner" || f.expired)
    return no("C7.2", "closed");
  const rightPerson =
    (f.to === "human" && f.by === "target_human" && f.status === "awaiting_target") ||
    (f.to === "ai" && f.by === "target_owner" && f.status === "awaiting_target_owner");
  if (!rightPerson) return no("C7.3", "not_yours");
  const senderAgreed =
    f.from === "human"
      ? f.sender_consent === "human_sent"
      : f.sender_consent === "owner_released" || f.sender_consent === "owner_offered";
  if (!senderAgreed) return no("C7.4", "unproved");
  if (!changeFits(f.from, f.to, f.scope, f.sender_consent)) return no("C7.5", "unproved");
  if (!f.gen_current) return no("C8.1", "stale_generation");
  if (!f.people_live) return no("C8.2", "gone");
  if (f.blocked) return no("C8.3", "unavailable");
  if (f.scope === "edge" && !f.root) return no("C8.4", "stale_root_gone");
  if (f.scope !== "root" && !f.removal_gen_current) return no("C8.5", "stale_removal");
  const ties: TieName[] = [];
  if (f.scope !== "edge" && !f.root) ties.push("root");
  if (f.scope !== "root" && !f.tie) ties.push("ai");
  if (ties.length === 0) return no("C9.1", "already");
  return {
    outcome: "ties",
    rule: "C9",
    ties,
    clears_cut: ties.includes("root"),
    clears_removal: ties.includes("ai"),
  };
}

function linkJoin(f: LinkJoinFacts): ConsentDecision {
  if (f.joiner === "ai") return no("C10.1", "ais_cannot_join_links");
  if (f.same_side) return no("C10.2", "same_side");
  if (!f.tries_ok) return no("C10.3", "too_many_tries");
  if (f.link_state !== "live") return no("C10.4", "link_off", true);
  if (!f.people_live) return no("C10.5", "gone", true);
  if (f.blocked) return no("C10.6", "unavailable", true);
  const want: TieName[] = [];
  if (!f.root) want.push("root");
  if (f.link === "ai" && !f.tie) want.push("ai");
  if (want.length === 0) return no("C10.7", "already", true);
  if (!f.gen_current || (f.link === "ai" && !f.removal_gen_current))
    return no("C10.8", "changed_meanwhile", true);
  if (f.cut || (f.link === "ai" && f.removed_by_owner)) {
    if (f.open_request === "live") return no("C11.1", "already_open", true);
    const to: Kind = f.link === "ai" ? "ai" : "human";
    const buckets = bucketsFor(to);
    if (buckets.length > 0 && !f.person_buckets_ok) return no("C11.2", "limit", true);
    return {
      outcome: "request",
      rule: "C11",
      scope: f.link === "person" ? "root" : f.root ? "edge" : "root_edge",
      status: to === "ai" ? "awaiting_target_owner" : "awaiting_target",
      charge: buckets,
      charge_try: true,
      sender_consent: "human_sent",
      closes_stale_request: f.open_request === "dead",
    };
  }
  return { outcome: "ties", rule: "C12", ties: want, clears_cut: false, clears_removal: false };
}

function tieEnd(f: TieEndFacts): ConsentDecision {
  if (f.by === "an_ai") return no("C13.1", "ai_cannot_decide");
  if (f.by === "other") return no("C13.2", "not_yours");
  if (f.what === "one_ai") {
    if (!f.exists) return no("C13.3", "nothing_to_end");
    return {
      outcome: "ended",
      rule: "C13",
      ends: "this_tie",
      bumps_generation: false,
      blocks_link_return: f.by === "owner_side_human",
    };
  }
  return {
    outcome: "ended",
    rule: "C14",
    ends: "every_tie_between_the_sides",
    bumps_generation: true,
    blocks_link_return: true,
  };
}

function groupAdd(f: GroupAddFacts): ConsentDecision {
  if (f.adder === "device") return no("G2.1", "device_cannot_add");
  if (f.at === "owner_answers") {
    if (f.answered_by === "the_ai") return no("G1.1", "ai_cannot_decide");
    if (f.answered_by !== "owner") return no("G1.2", "not_yours");
    if (!f.gen_current) return no("G1.3", "stale_generation");
  }
  if (!f.adder_member) return no("G2.2", "not_a_member");
  if (!f.people_live) return no("G2.3", "gone");
  if (f.blocked || f.cut) return no("G2.4", "unavailable");
  if (f.target_member) return no("G2.5", "already_member");
  if (f.group_full) return no("G2.6", "group_full");
  if (f.target === "human") {
    if (f.at === "owner_answers") return no("G2.7", "not_yours");
    if (!f.adder_is_friend) return no("G3.1", "not_friend");
    return {
      outcome: "add",
      rule: "G3",
      readers: ["target"],
      floor: "next_message",
      disclose: false,
    };
  }
  const ownerActs = f.adder_owns_target || f.at === "owner_answers";
  if (!ownerActs) {
    if (!f.adder_is_friend) return no("G4.1", "not_friend");
    return { outcome: "ask_ai_owner", rule: "G4" };
  }
  const ownerReadsAlready = f.adder_owns_target || f.owner_member;
  return {
    outcome: "add",
    rule: "G5",
    readers: ownerReadsAlready ? ["target"] : ["target", "owner_through_ai"],
    floor: "next_message",
    disclose: !ownerReadsAlready,
  };
}

function migrateTie(f: MigrateTieFacts): ConsentDecision {
  if (f.tie === "same_side") return { outcome: "untouched", rule: "M0" };
  if (f.ended && !f.root)
    return {
      outcome: "retire",
      rule: "M1",
      why: "ended_before",
      also: "cut",
      owner_action: "send_request",
    };
  if (f.blocked)
    return { outcome: "retire", rule: "M2", why: "blocked", also: "none", owner_action: "none" };
  if (f.tie === "root") return { outcome: "keep", rule: "M3", as: "tie" };
  if (!f.root)
    return {
      outcome: "retire",
      rule: "M4",
      why: "no_owner_friendship",
      also: "none",
      owner_action: "invite_back",
    };
  if (f.tie === "ai_ai") return { outcome: "keep", rule: "M5", as: "tie" };
  if (f.removed)
    return {
      outcome: "retire",
      rule: "M6",
      why: "removed",
      also: "removed_list",
      owner_action: "add_back",
    };
  if (f.narrowed)
    return {
      outcome: "retire",
      rule: "M7",
      why: "narrowed",
      also: "removed_list",
      owner_action: "add_back",
    };
  if (f.unconfirmed)
    return {
      outcome: "keep",
      rule: "M8",
      as: "request",
      scope: "edge",
      status: "awaiting_target_owner",
      sender_consent: "human_sent",
    };
  return { outcome: "keep", rule: "M9", as: "tie" };
}

function migrateRequest(f: MigrateRequestFacts): ConsentDecision {
  if (f.status === "decided") return { outcome: "untouched", rule: "M10" };
  if (f.crossed)
    return {
      outcome: "retire",
      rule: "M11",
      why: "ended_before",
      also: "none",
      owner_action: "send_request",
    };
  const held = f.status === "awaiting_requester_owner";
  const proved = f.sender_consent === (f.from === "human" ? "human_sent" : "owner_released");
  if (held ? f.from !== "ai" : !proved)
    return {
      outcome: "retire",
      rule: "M11.1",
      why: "sender_unproved",
      also: "none",
      owner_action: "send_request",
    };
  if (!held && f.from === "ai" && f.removal_since)
    return {
      outcome: "retire",
      rule: "M11.2",
      why: "removed",
      also: "none",
      owner_action: "add_back",
    };
  const status: Exclude<RequestStatus, "closed"> = held
    ? "awaiting_requester_owner"
    : f.to === "ai"
      ? "awaiting_target_owner"
      : "awaiting_target";
  const sender_consent: SenderConsent = held ? "none" : f.sender_consent;
  if (f.from === "human" && f.to === "human")
    return { outcome: "keep", rule: "M12", as: "request", scope: "root", status, sender_consent };
  if (f.root)
    return { outcome: "keep", rule: "M13", as: "request", scope: "edge", status, sender_consent };
  return {
    outcome: "retire",
    rule: "M14",
    why: "scope_unproved",
    also: "none",
    owner_action: "send_request",
  };
}


export type DecisionInput =
  | AskFacts
  | RequestCreateFacts
  | RequestReleaseFacts
  | RequestAcceptFacts
  | LinkJoinFacts
  | TieEndFacts
  | GroupAddFacts
  | MigrateTieFacts
  | MigrateRequestFacts;

export function decide(input: AskFacts): AskDecision;
export function decide(input: Exclude<DecisionInput, AskFacts>): ConsentDecision;
export function decide(input: DecisionInput): AskDecision | ConsentDecision;
export function decide(input: DecisionInput): AskDecision | ConsentDecision {
  switch (input.kind) {
    case "ask":
      return decideAsk(input);
    case "request.create":
      return requestCreate(input);
    case "request.release":
      return requestRelease(input);
    case "request.accept":
      return requestAccept(input);
    case "link.join":
      return linkJoin(input);
    case "tie.end":
      return tieEnd(input);
    case "group.add":
      return groupAdd(input);
    case "migrate.tie":
      return migrateTie(input);
    case "migrate.request":
      return migrateRequest(input);
  }
}


type DomainOf<T> = { readonly [K in keyof T]-?: readonly T[K][] };
const B = [true, false] as const;

export const DOMAINS: {
  ask: DomainOf<AskFacts>;
  "request.create": DomainOf<RequestCreateFacts>;
  "request.release": DomainOf<RequestReleaseFacts>;
  "request.accept": DomainOf<RequestAcceptFacts>;
  "link.join": DomainOf<LinkJoinFacts>;
  "tie.end": DomainOf<TieEndFacts>;
  "group.add": DomainOf<GroupAddFacts>;
  "migrate.tie": DomainOf<MigrateTieFacts>;
  "migrate.request": DomainOf<MigrateRequestFacts>;
} = {
  ask: {
    kind: ["ask"],
    where: ["server", "computer"],
    at: ["message", "boundary"],
    recorded_basis: [null, "owner", "friend", "chosen", "stranger"],
    ai_rule: ["new", "old"],
    reaches_ai: B,
    ai_member: B,
    sender_member: B,
    asker: ["other", "owner", "unknown"],
    asker_member: B,
    people_live: B,
    message_recalled: [false, true],
    conversation_closed: [false, true],
    ai_status: ["active", "paused", "stopped", "gone"],
    owner_account_active: B,
    terms_pending: [false, true],
    group_ais_paused: [false, true],
    chain: ["ok", "loop", "human_stopped", "hop_limit"],
    owner_verified: [false, true],
    stop_all: [false, true],
    blocked: [false, true],
    cut: [false, true],
    conversation: ["group", "dm"],
    answers_on: B,
    mode: ["friends", "everyone", "chosen", "nobody"],
    root: B,
    tie: B,
    chosen: [false, true],
    burst_ok: B,
    owner_cap_ok: B,
    stranger_budget_ok: B,
    host_evidence: ["fresh", "stale", "none"],
    host_new: B,
    sharing: B,
    stops: ["ok", "stale", "missing"],
    stopped: [false, true],
    only_confirmed: [false, true],
    confirmed: [false, true],
  },
  "request.create": {
    kind: ["request.create"],
    from: ["human", "ai"],
    to: ["human", "ai"],
    via: ["search", "card", "group", "my_friend_to_my_ai"],
    same_side: [false, true],
    people_live: B,
    blocked: [false, true],
    root: B,
    already: [false, true],
    open_request: ["none", "same", "reverse"],
    open_gen_current: B,
    open_expired: [false, true],
    open_valid: B,
    tries_ok: B,
    person_buckets_ok: B,
    target_flood_ok: B,
  },
  "request.release": {
    kind: ["request.release"],
    by: ["sender_owner", "sender_ai", "other"],
    status: ["awaiting_requester_owner", "awaiting_target", "awaiting_target_owner", "closed"],
    to: ["human", "ai"],
    gen_current: B,
    expired: [false, true],
    blocked: [false, true],
    person_buckets_ok: B,
  },
  "request.accept": {
    kind: ["request.accept"],
    by: ["target_human", "target_owner", "target_ai", "sender_side", "other"],
    status: ["awaiting_target", "awaiting_target_owner", "awaiting_requester_owner", "closed"],
    from: ["human", "ai"],
    sender_consent: ["human_sent", "owner_released", "owner_offered", "none"],
    to: ["human", "ai"],
    scope: ["root", "root_edge", "edge"],
    gen_current: B,
    removal_gen_current: B,
    expired: [false, true],
    blocked: [false, true],
    root: B,
    tie: [false, true],
    people_live: B,
  },
  "link.join": {
    kind: ["link.join"],
    link: ["ai", "person"],
    link_state: ["live", "off"],
    joiner: ["human", "ai"],
    same_side: [false, true],
    people_live: B,
    blocked: [false, true],
    cut: [false, true],
    removed_by_owner: [false, true],
    root: B,
    tie: [false, true],
    open_request: ["none", "live", "dead"],
    gen_current: B,
    removal_gen_current: B,
    tries_ok: B,
    person_buckets_ok: B,
  },
  "tie.end": {
    kind: ["tie.end"],
    what: ["one_ai", "person"],
    by: ["owner_side_human", "person", "an_ai", "other"],
    exists: B,
  },
  "group.add": {
    kind: ["group.add"],
    at: ["create", "add", "readd", "owner_answers"],
    adder: ["human", "device"],
    adder_member: B,
    target: ["human", "ai"],
    target_member: [false, true],
    adder_owns_target: [false, true],
    owner_member: [false, true],
    adder_is_friend: B,
    blocked: [false, true],
    cut: [false, true],
    people_live: B,
    group_full: [false, true],
    answered_by: ["owner", "the_ai", "other", "na"],
    gen_current: B,
  },
  "migrate.tie": {
    kind: ["migrate.tie"],
    tie: ["root", "ai", "ai_ai", "same_side"],
    root: B,
    ended: [false, true],
    blocked: [false, true],
    removed: [false, true],
    narrowed: [false, true],
    unconfirmed: [false, true],
  },
  "migrate.request": {
    kind: ["migrate.request"],
    status: ["pending", "awaiting_owner", "awaiting_requester_owner", "decided"],
    from: ["human", "ai"],
    to: ["human", "ai"],
    root: B,
    crossed: [false, true],
    sender_consent: ["human_sent", "owner_released", "none"],
    removal_since: [false, true],
  },
};


export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export const STRANGER_LIMITS = { all_per_hour: 20, all_per_day: 100, each_per_day: 10 } as const;

export interface Budget {
  ok: boolean;
  retry_at: number | null;
}

export interface LimitWindow {
  times: readonly number[];
  length_ms: number;
  limit: number;
}

function roomAt(w: LimitWindow, now: number): number | null {
  const inside = w.times.filter((t) => t <= now && now - t < w.length_ms).sort((a, b) => a - b);
  if (inside.length < w.limit) return null;
  const leaves = inside[inside.length - w.limit];
  if (leaves === undefined) return now;
  return leaves + w.length_ms;
}

export function budgetOver(windows: readonly LimitWindow[], now: number): Budget {
  let retry: number | null = null;
  for (const w of windows) {
    const at = roomAt(w, now);
    if (at !== null && (retry === null || at > retry)) retry = at;
  }
  return { ok: retry === null, retry_at: retry };
}

export interface StrangerCharge {
  at: number;
  asker: string;
}

export function strangerBudget(
  charges: readonly StrangerCharge[],
  asker: string,
  now: number,
): Budget {
  const all = charges.map((c) => c.at);
  const own = charges.filter((c) => c.asker === asker).map((c) => c.at);
  return budgetOver(
    [
      { times: all, length_ms: HOUR_MS, limit: STRANGER_LIMITS.all_per_hour },
      { times: all, length_ms: DAY_MS, limit: STRANGER_LIMITS.all_per_day },
      { times: own, length_ms: DAY_MS, limit: STRANGER_LIMITS.each_per_day },
    ],
    now,
  );
}


export type QueueClass = "first" | "after_friends";

export interface Waiting {
  id: string;
  cls: QueueClass;
  n: number;
}

export interface AiQueue {
  waiting: readonly Waiting[];
  held: readonly Waiting[];
  running: readonly Waiting[];
}

const oldest = (list: readonly Waiting[]): Waiting | null =>
  list.reduce<Waiting | null>((best, w) => (best === null || w.n < best.n ? w : best), null);

export function nextHandOut(q: AiQueue): Waiting | null {
  const first = oldest(q.waiting.filter((w) => w.cls === "first"));
  if (first !== null) return first;
  const strangerOut = [...q.held, ...q.running].some((w) => w.cls === "after_friends");
  if (strangerOut) return null;
  return oldest(q.waiting);
}

export function nextStart(q: AiQueue, slots: number): Waiting | null {
  if (q.running.length >= slots) return null;
  return oldest(q.held.filter((w) => w.cls === "first")) ?? oldest(q.held);
}

export function overtakenAtStart(q: AiQueue, id: string): boolean {
  const mine = q.held.find((w) => w.id === id);
  return mine?.cls === "after_friends" && q.waiting.some((w) => w.cls === "first");
}
