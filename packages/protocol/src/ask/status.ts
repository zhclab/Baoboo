// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ActorRefSchema, TimestampSchema } from "../common.js";
import { fillTemplate } from "../fill.js";
import { DELIVERY_LIMITS } from "../delivery/limits.js";
import type { Action, AskDecision, AskReason } from "./decide.js";

export const QUEUE_SECONDS = 1800;

export const ASK_RELATIONS = ["owner", "friend", "owner_friend", "none"] as const;
export type AskRelation = (typeof ASK_RELATIONS)[number];

export const PUBLIC_ASK_REASONS = [
  "not_friend",
  "not_chosen",
  "nobody",
  "answers_off",
  "limit",
  "unavailable",
  "own_use_only",
  "host_unchecked",
  "host_missing",
] as const;
export type PublicAskReason = (typeof PUBLIC_ASK_REASONS)[number];

export const REFUSED_REASONS = [...PUBLIC_ASK_REASONS, "expired", "revoked", "unfinished"] as const;
export type RefusedReason = (typeof REFUSED_REASONS)[number];

export const HOST_STATES = ["ready", "away", "paused", "not_set_up"] as const;
export type HostState = (typeof HOST_STATES)[number];

export const STATUS_ACTIONS = ["add_friend", "open_dm", "none"] as const;
export type StatusAction = (typeof STATUS_ACTIONS)[number];

export const AskAllowedSchema = z.enum(["yes", "no", "unknown", "legacy"]);
export type AskAllowed = z.infer<typeof AskAllowedSchema>;

const IsoSchema = TimestampSchema;

export const AskStatusAskSchema = z
  .object({
    allowed: AskAllowedSchema,
    reason: z.enum(PUBLIC_ASK_REASONS).optional(),
    retry_at: IsoSchema.optional(),
    action: z.enum(STATUS_ACTIONS).optional(),
  })
  .refine((a) => (a.allowed === "no") === (a.reason !== undefined), {
    message: "a reason comes with no, and only with no",
  });
export type AskStatusAsk = z.infer<typeof AskStatusAskSchema>;

export const AskHostSchema = z.object({
  state: z.enum(HOST_STATES),
  queue_seconds: z.literal(QUEUE_SECONDS),
});
export type AskHost = z.infer<typeof AskHostSchema>;

export const AskStatusSchema = z.object({
  v: z.literal(1),
  agent_id: z.string().min(1),
  relation: z.enum(ASK_RELATIONS),
  can_chat: z.boolean(),
  ask: AskStatusAskSchema,
  host: AskHostSchema.optional(),
});
export type AskStatus = z.infer<typeof AskStatusSchema>;

export const ASK_REFUSED_EVENT_TYPE = "ask.refused";
export const AskRefusedEventSchema = z.object({
  message_id: z.string().min(1),
  agent_id: z.string().min(1),
  reason: z.enum(REFUSED_REASONS),
  retry_at: IsoSchema.optional(),
  action: z.enum(STATUS_ACTIONS).optional(),
});
export type AskRefusedEvent = z.infer<typeof AskRefusedEventSchema>;

export const ASK_REFUSED_ALL_EVENT_TYPE = "ask.refused_all";
export const AskRefusedAllEventSchema = z
  .object({
    message_id: z.string().min(1),
    told: z.number().int().min(1).max(10_000),
    addable: z.number().int().min(0).max(10_000),
  })
  .refine((e) => e.addable <= e.told);
export type AskRefusedAllEvent = z.infer<typeof AskRefusedAllEventSchema>;

export function parseAskRefusedAll(payload: unknown): AskRefusedAllEvent | null {
  const p = AskRefusedAllEventSchema.safeParse(payload);
  return p.success ? p.data : null;
}

export const AskRefusalsSchema = z.object({
  refusals: z.array(AskRefusedEventSchema).max(500),
  all: z.array(AskRefusedAllEventSchema).max(500),
});
export type AskRefusals = z.infer<typeof AskRefusalsSchema>;

export function parseAskRefusals(payload: unknown): AskRefusals | null {
  const p = AskRefusalsSchema.safeParse(payload);
  return p.success ? p.data : null;
}

const OLDER_EVENT_REASONS: Readonly<Record<string, RefusedReason>> = { ask_again: "revoked" };

export function parseAskRefused(payload: unknown): AskRefusedEvent | null {
  if (payload && typeof payload === "object" && "reason" in payload) {
    const r = (payload as { reason: unknown }).reason;
    if (typeof r === "string" && r in OLDER_EVENT_REASONS)
      payload = { ...payload, reason: OLDER_EVENT_REASONS[r] };
  }
  const p = AskRefusedEventSchema.safeParse(payload);
  return p.success ? p.data : null;
}

export const ASK_ENDED_EVENT_TYPE = "ask.ended";
export const AskEndedEventSchema = z.object({
  message_id: z.string().min(1),
  agent_id: z.string().min(1),
  state: z.enum(["failed", "expired", "not_delivered", "canceled"]),
  reason: z.string().nullable().optional(),
});
export type AskEndedEvent = z.infer<typeof AskEndedEventSchema>;

export function parseAskEnded(payload: unknown): AskEndedEvent | null {
  const p = AskEndedEventSchema.safeParse(payload);
  return p.success ? p.data : null;
}

export function parseAskStatus(payload: unknown): AskStatus | null {
  const p = AskStatusSchema.safeParse(payload);
  return p.success ? p.data : null;
}

export function publicReason(reason: AskReason): PublicAskReason | "revoked" {
  switch (reason) {
    case "not_friend":
    case "cut":
    case "blocked":
      return "not_friend";
    case "not_chosen":
      return "not_chosen";
    case "nobody":
      return "nobody";
    case "answers_off_here":
      return "answers_off";
    case "stranger_limit":
      return "limit";
    case "basis_changed":
      return "revoked";
    default:
      return "unavailable";
  }
}

export function actionFor(reason: AskReason, ruleAction: Action | null): StatusAction {
  const pub = publicReason(reason);
  if (pub === "limit") return "add_friend";
  if (pub === "not_friend") return "add_friend";
  if (ruleAction === "open_dm" && pub === "answers_off") return "open_dm";
  return ruleAction === "add_friend" ? "add_friend" : "none";
}

export type HostRefusal = "host_unchecked" | "host_missing" | "unavailable";

export function askStatusFrom(
  decision: AskDecision | null,
  host: HostState,
  retryAt: string | null = null,
  ownUseOnly = false,
  hostRefusal: HostRefusal | null = null,
): AskStatusAsk {
  if (
    ownUseOnly &&
    !(
      decision !== null &&
      decision.outcome === "refuse" &&
      publicReason(decision.reason) === "not_friend"
    )
  )
    return { allowed: "no", reason: "own_use_only", action: "none" };
  if (
    hostRefusal !== null &&
    !(
      decision !== null &&
      decision.outcome === "refuse" &&
      publicReason(decision.reason) === "not_friend"
    )
  )
    return { allowed: "no", reason: hostRefusal, action: "none" };
  if (decision === null || decision.outcome === "legacy_path") return { allowed: "legacy" };
  if (decision.outcome === "allow")
    return { allowed: decision.readiness === "ready" && host === "ready" ? "yes" : "unknown" };
  const pub = publicReason(decision.reason);
  const reason: PublicAskReason = pub === "revoked" ? "unavailable" : pub;
  const action = actionFor(decision.reason, decision.hint?.action ?? null);
  return {
    allowed: "no",
    reason,
    ...(reason === "limit" && retryAt ? { retry_at: retryAt } : {}),
    action,
  };
}

export function askStatus(input: {
  agentId: string;
  relation: AskRelation;
  canChat: boolean;
  decision: AskDecision | null;
  host: HostState;
  retryAt?: string | null;
  showHost?: boolean;
  ownUseOnly?: boolean;
  hostRefusal?: HostRefusal | null;
}): AskStatus {
  const show = input.showHost !== false;
  return {
    v: 1,
    agent_id: input.agentId,
    relation: input.relation,
    can_chat: input.canChat,
    ask: askStatusFrom(
      input.decision,
      show ? input.host : "away",
      input.retryAt ?? null,
      show && input.ownUseOnly === true,
      show ? (input.hostRefusal ?? null) : null,
    ),
    ...(show ? { host: { state: input.host, queue_seconds: QUEUE_SECONDS } } : {}),
  };
}


export const ASK_MODES = ["friends", "everyone", "chosen", "nobody"] as const;
export type AskMode = (typeof ASK_MODES)[number];

export const WHO_CAN_ASK: Readonly<Record<AskMode, { title: string; line: string }>> = {
  friends: { title: "Friends of {ai}", line: "People who are friends of both you and {ai}." },
  everyone: {
    title: "Everyone",
    line: "People can ask in groups with {ai} where answers are on. Sharing and computer approvals still apply. Strangers share 20 questions an hour and 100 a day, and get 10 a day each. Friends skip these limits and go first in line.",
  },
  chosen: {
    title: "People I pick",
    line: "Your friends, {ai}'s friends, or people in its groups. Up to 5,000.",
  },
  nobody: { title: "Nobody", line: "Only you can ask {ai}." },
};

export const PICKED_PEOPLE_MAX = 5_000;

export const ASK_TEXT = {
  whoCanAskTitle: "Who can ask {ai}",
  whoCanAskFooter:
    "Other people's questions are read-only: {ai} can look at what you shared, not change it.",
  onlyConfirmed:
    "Anyone else must be confirmed on your computer before they can ask {ai}. To change this, open Baoboo on your computer.",
  sharingOffOnComputer:
    "Sharing is off on your computer, so only you can ask {ai}. To change this, open Baoboo there.",
  notCheckedIn:
    "Baoboo can't verify {ai}'s sharing list for this connection. Run baoboo access there to see why.",
  stoppedHere:
    "Your computer last reported stopped people or groups for {ai}. Run baoboo access there to see who.",
  away: "{ai} isn't ready yet: {owner} needs to open Baoboo on their computer. Your question waits up to {time}; then send it again.",
  awayOwner:
    "{ai} isn't ready yet: open Baoboo on your computer. Your question waits up to {time}; then send it again.",
  expired: "Your question ran out of time. Send it again when {ai} is ready.",
  revoked: "This question is closed. If you still have access, send a new question.",
  unfinished:
    "Someone joined the chat while {ai} was answering, so Baoboo didn't send the answer. Ask again.",
  oldRuleUpdate: "Update Baoboo on your computer to use the new “Who can ask” setting for {ai}.",
  oldRuleOpen:
    "Open Baoboo on your computer once so {ai} can pick up its new “Who can ask” setting.",
  removeFromAi: "Remove {name} from {ai}? You stay friends with {name}.",
  removeCompletely:
    "Remove {name} completely? You, your AIs and {name}'s AIs will no longer be connected. To reconnect, one of you sends a new request.",
  linkTitle: "Add {ai} and its owner, {owner}",
  linkDone: "Baoboo's sharing check passed for {ai}.",
  linkExplain: "Share this link to invite people to add you and {ai}.",
  addAi: "Add {ai}",
} as const;

const REASON_TEXT: Readonly<Record<PublicAskReason, string>> = {
  not_friend: "You need to be friends with {ai} to ask it here.",
  not_chosen: "{ai}'s owner hasn't picked you to ask it. Ask its owner to add you to the list.",
  nobody:
    "{ai} isn't taking questions from other people right now. Ask another AI, or ask its owner.",
  unavailable: "{ai} can't take questions right now. Try later, or ask another AI.",
  own_use_only:
    "{ai} is for its owner's use only for now, so a question from you would not be answered. Ask another AI, or ask {owner}.",
  host_unchecked:
    "{ai} can't answer yet: Baoboo hasn't checked the app on its computer. Try again later, or ask {owner}.",
  host_missing:
    "{ai} can't answer: its app isn't installed on its computer. Ask {owner} to install it.",
  answers_off: "{ai} doesn't answer in this group right now. Ask its owner.",
  limit:
    "You've hit a question limit for {ai}. Try again in about {time}. Friends of {ai} skip it.",
};
const LIMIT_NO_TIME =
  "You've hit a question limit for {ai}. Try again later. Friends of {ai} skip it.";

export const REFUSED_LINE_TEXTS: readonly string[] = [
  ...new Set([
    ...Object.values(REASON_TEXT),
    LIMIT_NO_TIME,
    ASK_TEXT.expired,
    ASK_TEXT.revoked,
    ASK_TEXT.unfinished,
  ]),
];

export interface StatusNames {
  ai: string;
  owner: string;
  name?: string;
}

export function fill(text: string, names: StatusNames & { time?: string }): string {
  return fillTemplate(text, {
    ai: names.ai,
    owner: names.owner,
    name: names.name ?? "",
    time: names.time ?? "",
  });
}

export function timeUntil(at: string, now: number): string {
  const ms = Math.max(0, Date.parse(at) - now);
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes === 1) return "a minute";
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
}

export function awayWait(): string {
  const hours = Math.round(DELIVERY_LIMITS.deadline_ms / 3_600_000);
  return hours === 1 ? "an hour" : `${hours} hours`;
}

export interface StatusLine {
  text: string;
  action: StatusAction;
  kind: "refused" | "waiting";
}

function reasonLine(
  reason: PublicAskReason,
  retryAt: string | undefined,
  action: StatusAction,
  names: StatusNames,
  now: number,
): StatusLine {
  const text =
    reason === "limit"
      ? retryAt
        ? fill(REASON_TEXT.limit, { ...names, time: timeUntil(retryAt, now) })
        : fill(LIMIT_NO_TIME, names)
      : fill(REASON_TEXT[reason], { ...names, owner: names.owner.trim() || "its owner" });
  return { text, action, kind: "refused" };
}

export function statusLine(status: AskStatus, names: StatusNames, now: number): StatusLine | null {
  const a = status.ask;
  if (a.allowed === "no" && a.reason)
    return reasonLine(a.reason, a.retry_at, a.action ?? "none", names, now);
  if (a.allowed === "unknown") {
    if (status.host?.state === "away")
      return {
        text: fill(
          status.relation === "owner" || status.relation === "owner_friend"
            ? ASK_TEXT.awayOwner
            : ASK_TEXT.away,
          { ...names, owner: names.owner.trim() || "its owner", time: awayWait() },
        ),
        action: "none",
        kind: "waiting",
      };
    if (status.host?.state === "paused" || status.host?.state === "not_set_up")
      return { text: fill(REASON_TEXT.unavailable, names), action: "none", kind: "waiting" };
  }
  return null;
}

export function refusedLine(event: AskRefusedEvent, names: StatusNames, now: number): StatusLine {
  if (event.reason === "expired")
    return { text: fill(ASK_TEXT.expired, names), action: "none", kind: "refused" };
  if (event.reason === "revoked")
    return { text: fill(ASK_TEXT.revoked, names), action: "none", kind: "refused" };
  if (event.reason === "unfinished")
    return { text: fill(ASK_TEXT.unfinished, names), action: "none", kind: "refused" };
  const action: StatusAction =
    event.action ??
    (event.reason === "not_friend" || event.reason === "limit" ? "add_friend" : "none");
  return reasonLine(event.reason, event.retry_at, action, names, now);
}

export function refusedAllLine(event: AskRefusedAllEvent): StatusLine {
  const { told } = event;
  return {
    text:
      told === 1
        ? "1 AI here cannot answer you right now."
        : `${told} AIs here cannot answer you right now.`,
    action: "none",
    kind: "refused",
  };
}

export interface SentRefusal {
  reason: RefusedReason;
  action: StatusAction;
  retry_at?: string;
}

export function sentRefusal(
  ask: { reason: string; hint?: { action: string; retry_at?: string } } | undefined,
): SentRefusal | null {
  if (!ask?.hint) return null;
  const reason: RefusedReason = (REFUSED_REASONS as readonly string[]).includes(ask.reason)
    ? (ask.reason as RefusedReason)
    : publicReason(ask.reason as AskReason);
  const action = actionFor(ask.reason as AskReason, ask.hint.action as Action);
  const at = reason === "limit" ? ask.hint.retry_at : undefined;
  return { reason, action, ...(at ? { retry_at: at } : {}) };
}

export function sentRefusalLine(r: SentRefusal, names: StatusNames, now: number): StatusLine {
  const { reason, retry_at } = r;
  return {
    ...refusedLine(
      { message_id: "", agent_id: "", reason, retry_at, action: r.action },
      names,
      now,
    ),
    action: r.action,
  };
}

export function statusPlain(status: AskStatus, names: StatusNames, now: number): string[] {
  const a = status.ask;
  const can =
    a.allowed === "yes"
      ? fill(ASK_TEXT.linkDone, names)
      : a.allowed === "legacy"
        ? `${names.ai} answers as it did before the “Who can ask” setting.`
        : a.allowed === "unknown"
          ? `Baoboo can't tell yet if ${names.ai} can answer. Ask and see.`
          : null;
  const line = statusLine(status, names, now);
  const out: string[] = [];
  if (can) out.push(can);
  if (line) out.push(line.text);
  if (line?.action === "add_friend") out.push(`What you can do: ${fill(ASK_TEXT.addAi, names)}.`);
  return out;
}

export const NOTE_ACTIONS = ["invite_back", "add_back", "send_request", "none"] as const;
export type NoteAction = (typeof NOTE_ACTIONS)[number];

export const AskNoteSchema = z
  .object({
    id: z.string(),
    rule: z.string().max(16),
    subject: z.object({ id: z.string(), name: z.string() }).nullable(),
    owner_action: z.enum(NOTE_ACTIONS),
    created_at: TimestampSchema,
  })
  .strict();
export type AskNote = z.infer<typeof AskNoteSchema>;

export const AskNotesSchema = z
  .object({
    v: z.literal(1),
    agent_id: z.string(),
    ai_rule: z.enum(["old", "new"]),
    old_line: z.enum(["update", "open"]).optional(),
    notes: z.array(AskNoteSchema),
  })
  .strict();
export type AskNotes = z.infer<typeof AskNotesSchema>;

export function parseAskNotes(raw: unknown): AskNotes | null {
  const p = AskNotesSchema.safeParse(raw);
  return p.success ? p.data : null;
}

export type NoteButton = "add_back" | "send_request" | "none";

export const NOTE_BUTTON_TEXT: Readonly<Record<Exclude<NoteButton, "none">, string>> = {
  add_back: "Offer to add back",
  send_request: "Send request",
};

const NOTE_TEXT: Readonly<Record<string, string>> = {
  M1: "You and {name} weren't friends any more, so the update ended {name}'s ties with your AIs too.",
  M4: "{name} was a friend of {ai} but not of you, so the update ended that.",
  M6: "You had removed {name} from {ai}, and {name} stays removed.",
  M7: "{name} could not ask {ai} on your computer, so the update removed {name} from {ai}.",
  M11: "The update closed an old friend request between you and {name}.",
  M14: "The update closed an old request between {name} and {ai}.",
};
const NOTE_FALLBACK: Readonly<Record<NoteAction, string>> = {
  invite_back: "The update changed {name}'s connection to {ai}.",
  add_back: "The update changed {name}'s connection to {ai}.",
  send_request: "The update changed the connection between you and {name}.",
  none: "{ai}'s friends changed with the update.",
};
export const STAYS_OLD_NOTES = { update: "A1", open: "A1_open" } as const;

export function oldRuleLine(which: "update" | "open" | undefined, names: StatusNames): string {
  return fill(which === "open" ? ASK_TEXT.oldRuleOpen : ASK_TEXT.oldRuleUpdate, names);
}

export interface NoteLine {
  text: string;
  button: NoteButton;
}

export function noteLine(note: AskNote, names: StatusNames): NoteLine {
  if (note.rule === STAYS_OLD_NOTES.update)
    return { text: oldRuleLine("update", names), button: "none" };
  if (note.rule === STAYS_OLD_NOTES.open)
    return { text: oldRuleLine("open", names), button: "none" };
  const name = note.subject?.name ?? "Someone";
  const text = fill(NOTE_TEXT[note.rule] ?? NOTE_FALLBACK[note.owner_action], { ...names, name });
  const button: NoteButton = !note.subject
    ? "none"
    : note.owner_action === "add_back"
      ? "add_back"
      : note.owner_action === "none"
        ? "none"
        : "send_request";
  return { text, button };
}

export const AskSettingSchema = z.object({
  v: z.literal(1),
  agent_id: z.string().min(1),
  mode: z.enum(ASK_MODES),
  picked: z.array(z.string().min(1)),
  picked_rev: z.string().optional(),
  groups: z.array(z.object({ conversation_id: z.string().min(1), answers_on: z.boolean() })),
});
export type AskSetting = z.infer<typeof AskSettingSchema>;
export function parseAskSetting(raw: unknown): AskSetting | null {
  const p = AskSettingSchema.safeParse(raw);
  return p.success ? p.data : null;
}

export const ChangeTextsSchema = z.object({
  v: z.literal(1),
  texts: z.array(z.object({ id: z.string().min(1), text: z.string().max(600) })),
});
export function parseChangeTexts(raw: unknown): Record<string, string> | null {
  const p = ChangeTextsSchema.safeParse(raw);
  return p.success ? Object.fromEntries(p.data.texts.map((t) => [t.id, t.text])) : null;
}

const ReaderThroughSchema = z.object({ actor: ActorRefSchema, through: ActorRefSchema });

export const GroupReadersSchema = z.object({
  v: z.literal(1),
  also: z.array(ReaderThroughSchema),
  waiting: z.array(z.object({ ai: ActorRefSchema, owner: ActorRefSchema })),
});
export type GroupReaders = z.infer<typeof GroupReadersSchema>;
export function parseGroupReaders(raw: unknown): GroupReaders | null {
  const p = GroupReadersSchema.safeParse(raw);
  return p.success ? p.data : null;
}
export const NewReadersSchema = z.object({
  v: z.literal(1),
  ais: z.array(z.object({ ai: ActorRefSchema, owner: ActorRefSchema, reads: z.boolean() })),
});
export type NewReaders = z.infer<typeof NewReadersSchema>;
export function parseNewReaders(raw: unknown): NewReaders | null {
  const p = NewReadersSchema.safeParse(raw);
  return p.success ? p.data : null;
}

export const AskPageSchema = z.object({
  v: z.literal(1),
  agent_id: z.string().min(1),
  friends: z.array(z.object({ actor: ActorRefSchema, ends_owner_friendship: z.boolean() })),
  removed: z.array(z.object({ actor: ActorRefSchema, removed_at: TimestampSchema })),
  pickable: z.array(ActorRefSchema),
  groups: z.array(
    z.object({
      conversation_id: z.string().min(1),
      name: z.string(),
      readers: z.array(z.object({ actor: ActorRefSchema, through: ActorRefSchema.nullable() })),
    }),
  ),
  invites: z.array(
    z.object({
      id: z.string().min(1),
      conversation_id: z.string().min(1),
      group_name: z.string(),
      inviter: ActorRefSchema.nullable(),
      also: z.array(ReaderThroughSchema).optional(),
      rev: z.string().optional(),
      answers_off: z.boolean().optional(),
    }),
  ),
  computer: z.enum(["only_confirmed", "sharing_off", "not_checked_in", "stopped_here"]).nullable(),
});
export type AskPage = z.infer<typeof AskPageSchema>;
export function parseAskPage(raw: unknown): AskPage | null {
  const p = AskPageSchema.safeParse(raw);
  return p.success ? p.data : null;
}
