// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ASK_EVERYONE_NOTE,
  changedGrantFields,
  formatBaobooId,
  wideningGrantFields,
} from "@baoboo/protocol";
import type { GrantLevel } from "@baoboo/protocol";
import { levelOffered } from "../tasks/admission.js";
import { LOOKALIKE_LETTERS, lookalikeOnly } from "./roster-content.js";
export { HINT_LOOKALIKE_LETTERS, LOOKALIKE_MARK } from "./roster-content.js";
import { HINT_LOOKALIKE_LETTERS, LOOKALIKE_MARK } from "./roster-content.js";
import { approverKeyId as approverKeyIdOf } from "./grants-crypto.js";

export interface CardHints {
  ai_name?: string;
  owner_name?: string;
  owner_baoboo_id?: string;
  kinds?: Record<string, "ai" | "own_ai">;
  chats?: Record<string, string>;
  lookalike?: string[];
}

interface G {
  grant_id: string;
  grantee: string;
  grantee_baoboo_id: string;
  grantee_name: string;
  conversation_id?: string;
  project_dir: string;
  level: string;
  tool_network: boolean;
  budget: string;
  expires_at?: string;
  issued_at: string;
  rev: number;
}
interface D {
  v: number;
  ai_id: string;
  device_id: string;
  owner_id: string;
  epoch: number;
  source?: { host: string; native_session_id: string; project_dir: string };
  start_over?: true;
  grants: G[];
  audiences?: A[];
  owner_rows?: Array<{ kind: string; devices?: Dev[] }>;
}
interface A {
  audience_id: string;
  kind: "group" | "friends";
  conversation_id?: string;
  shown_name?: string;
  excluded: Array<{ actor_id: string }>;
}
interface Dev {
  key_id: string;
  public_key: string;
  name: string;
}

export const QUESTION_DEVICE = "Let this Baoboo app give your AIs instructions?";
export const deviceNote = (name: string, code: string): string =>
  `Messages you send from "${name}" will reach your shared conversations as if you typed them. Check that this code matches: ${code}.`;
export function deviceCode(keyIdHex: string): string {
  const n = Number.parseInt(keyIdHex.slice(0, 8), 16) % 1_000_000;
  const d = String(n).padStart(6, "0");
  return `${d.slice(0, 3)} ${d.slice(3)}`;
}
function deviceCard(k: Dev, head: string[], gone: Dev[] = []): ApprovalCard {
  const code = deviceCode(k.key_id);
  const name = shownName(k.name);
  return {
    kind: "device",
    question: QUESTION_DEVICE,
    rows: [
      ...head,
      `Device: ${name}`,
      `Code: ${code}`,
      ...gone.map((g) => `Device ${shownName(g.name)}: can no longer give instructions`),
    ],
    note: deviceNote(name, code),
    allow: "Allow",
  };
}
export function deviceStartOverCard(device: ApprovalCard, ai: string): ApprovalCard {
  return {
    kind: "start_over",
    question: `Start over and replace every earlier approval for ${ai} on this computer?`,
    rows: [`This replaces every earlier approval for ${ai} on this computer.`, ...device.rows],
    note: `Allowing this app starts over: every earlier approval for ${ai} on this computer stops being valid. If that's not what you want, choose Not now. ${device.note}`,
    allow: "Start over",
    title: TITLE_START_OVER,
  };
}
const devicesOf = (d: D | null): Dev[] =>
  (d?.owner_rows ?? []).find((r) => r.kind === "owner_devices")?.devices ?? [];

export type CardKind =
  | "first"
  | "start_over"
  | "add"
  | "sandbox"
  | "codrive"
  | "widen"
  | "source"
  | "narrow"
  | "audience_group"
  | "audience_groups"
  | "audience_friends"
  | "device";

export interface ApprovalCard {
  kind: CardKind;
  question: string;
  rows: string[];
  note: string;
  allow: string;
  confirm_digits?: string;
  title?: string;
  ticks?: Array<{ id: string; label: string }>;
}

export const TITLE_START_OVER = "Start over";
export function startOverCard(
  first: ApprovalCard,
  ai: string,
  alikeNote: string,
  askNote: string,
): ApprovalCard {
  return {
    kind: "start_over",
    question: `Start over and replace every earlier approval for ${ai} on this computer?`,
    rows: [`This replaces every earlier approval for ${ai} on this computer.`, ...first.rows],
    note:
      alikeNote +
      `Every earlier approval for ${ai} on this computer stops being valid. The people listed here get individual Ask approvals. If you did not ask to start over, choose Not now. ` +
      askNote,
    allow: "Start over",
    title: TITLE_START_OVER,
  };
}

export type CardResult = { ok: true; card: ApprovalCard } | { ok: false; reason: string };

export const LEVEL_LABEL: Record<string, string> = {
  ask: "Ask",
  sandbox: "Separate copy",
  codrive: "Co-drive",
};
const LEVEL_RANK: Record<string, number> = { ask: 0, sandbox: 1, codrive: 2 };
const BUDGET_RANK: Record<string, number> = { light: 0, standard: 1, heavy: 2 };
export const BUDGET_LABEL: Record<string, string> = {
  light: "Low",
  standard: "Standard",
  heavy: "High",
};
export const MAX_ADDS_PER_WINDOW = 20;

export const NOTE_ASK =
  "They can ask about everything already in this conversation, including things you said or pasted earlier and files it has read. They can't change files or run commands.";
export const NOTE_ASK_CODEX =
  "They can ask about everything already in this conversation, including things you said or pasted earlier and files it has read. They can't change files or use the network. On Codex the AI can still run read-only commands.";
export const NOTE_SANDBOX =
  "The AI works for {name} in a separate copy of this project, and commands it runs get no network. This is a preview: it is not yet proven on this computer that the copy can't read your other files. You review the changes before they reach your project. This uses more of your AI plan.";
export const NOTE_CODRIVE =
  "Co-drive lets {name} (Baoboo ID {id}) work in your live conversation. {name}, and the Baoboo service that relays their messages, can run commands and change files on this computer through this conversation, with everything the conversation is allowed to do. Baoboo cannot check that a message really came from {name}. There is no undo. Baoboo keeps a record of who asked for what.";
export const NOTE_CODRIVE_SELF =
  "Co-drive lets you work in your live conversation from your phone or another computer. You, and the Baoboo service that relays your messages, can run commands and change files on this computer through this conversation, with everything the conversation is allowed to do. Baoboo cannot check that a message really came from you. There is no undo. Baoboo keeps a record of who asked for what.";
export const NOTE_CODRIVE_SESSION =
  "While co-drive is on, this conversation asks nobody for confirmation, not even you: it runs commands and changes files without asking first, for everyone, including your own messages in it. Your other conversations are not affected. Baoboo adds a small hook to this project's local Claude Code settings to do that, and removes it when you stop co-drive.";
export const NOTE_WIDEN = "Only the lines above change.";
export const NOTE_SOURCE =
  "The kept approvals apply to the new conversation. Answers can draw on the new conversation's history.";
export const NOTE_NARROW = "This only takes access away.";
const everyoneNote = (ai: string): string => ASK_EVERYONE_NOTE.replaceAll("{ai}", ai);
const ANSWERS_PRIVATE = "Replies go to the group and draw on a read-only copy.";
export const noteAudienceGroup = (group: string, ai: string): string =>
  `Eligible members in "${group}" can ask ${ai} by mentioning it. ${ANSWERS_PRIVATE} The AI can read parts of this conversation and its project files. ${everyoneNote(ai)} Ask leaves the original conversation and project files as they are. Future members can also qualify to ask.`;
export const noteAudienceGroups = (ai: string): string =>
  `Eligible members in these groups can ask ${ai} by mentioning it. ${ANSWERS_PRIVATE} The AI can read parts of this conversation and its project files. ${everyoneNote(ai)} Ask leaves the original conversation and project files as they are. Future members can also qualify to ask.`;
export const noteAudienceFriends = (): string =>
  `Friends you allow can ask. Answers come from a read-only copy on this Mac.`;
export const HINT_LOOKALIKE = "Some names look alike: check the Baoboo IDs.";
export const HINT_MIXED = "A name mixes alphabets: check the Baoboo ID.";
export const MIXED_MARK = " (mixed alphabets)";
export const NAME_MAX = 32;

const SCRIPT_RANGES: Array<[number, number, number]> = [
  [0, 0x41, 0x5a],
  [0, 0x61, 0x7a],
  [0, 0xaa, 0xaa],
  [0, 0xba, 0xba],
  [0, 0xc0, 0xd6],
  [0, 0xd8, 0xf6],
  [0, 0xf8, 0x24f],
  [0, 0x1e00, 0x1eff],
  [0, 0x2c60, 0x2c7f],
  [0, 0xa720, 0xa7ff],
  [0, 0xab30, 0xab6f],
  [1, 0x400, 0x52f],
  [1, 0x1c80, 0x1c8f],
  [1, 0x2de0, 0x2dff],
  [1, 0xa640, 0xa69f],
  [2, 0x370, 0x3ff],
  [2, 0x1f00, 0x1fff],
  [3, 0x531, 0x58f],
  [4, 0x13a0, 0x13ff],
  [4, 0xab70, 0xabbf],
];
const scriptOf = (cp: number): number | undefined =>
  SCRIPT_RANGES.find(([, a, b]) => cp >= a && cp <= b)?.[0];
export function mixesAlphabetsStrict(name: string): boolean {
  return name
    .split(" ")
    .some(
      (w) =>
        new Set([...w].map((c) => scriptOf(c.codePointAt(0)!)).filter((x) => x !== undefined))
          .size > 1,
    );
}
const foldName = (s: string): string => [...s].map((c) => LOOKALIKE_LETTERS[c] ?? c).join("");
export function nameSkeletonStrict(name: string): string {
  return foldName(name)
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/[1i|]/g, "l")
    .replace(/ +/g, " ")
    .trim();
}
export function shownName(raw: string): string {
  const mixed = mixesAlphabetsStrict(raw);
  let t = mixed ? foldName(raw) : raw;
  t = t
    .replace(/\p{Nd}(?:[\s\-.·•_/:,]*\p{Nd}){3,}/gu, "…")
    .replace(/[·•]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  const cps = [...t];
  if (cps.length > NAME_MAX) t = cps.slice(0, NAME_MAX - 1).join("") + "…";
  if (!t) t = "Someone";
  return mixed ? t + MIXED_MARK : lookalikeOnly(raw) ? t + LOOKALIKE_MARK : t;
}

export function cleanHint(s: unknown): string {
  /* eslint-disable no-control-regex */
  const t = String(s ?? "").replace(
    /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    " ",
  );
  /* eslint-enable no-control-regex */
  const one = t.replace(/\s+/g, " ").trim();
  const cps = [...one];
  return cps.length > 64 ? cps.slice(0, 63).join("") + "…" : one;
}

const hostLabel = (h: string): string =>
  h === "claude-code" ? "Claude Code" : h === "codex" ? "Codex" : h;
const folderName = (p: string): string => p.split("/").filter(Boolean).at(-1) ?? p;
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const day = (iso: string): string => localDate(new Date(iso));

function localExpiryInstant(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const absolute = Math.abs(offset);
  return `${localDate(date)} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")} UTC${offset < 0 ? "-" : "+"}${p(Math.floor(absolute / 60))}:${p(absolute % 60)}`;
}

function personLabel(g: G, ownerId: string, h: CardHints): string {
  const id = `Baoboo ID ${formatBaobooId(g.grantee_baoboo_id)}`;
  if (g.grantee === ownerId) return `${id} · You, from your other devices`;
  const kind = h.kinds?.[g.grantee];
  const alike = h.lookalike?.includes(g.grantee) ? " (look-alike name)" : "";
  return `${id} · ${shownName(g.grantee_name)}${alike}${kind === "ai" ? " · AI" : kind === "own_ai" ? " · your own AI" : ""}`;
}
function chatLabel(conv: string | undefined, h: CardHints): string {
  if (!conv) return "All chats you share";
  const n = h.chats?.[conv];
  return n ? `Only the chat "${cleanHint(n)}"` : "Only one chat";
}
const expiryLabel = (e: string | undefined, exact = false): string =>
  e ? `Until ${exact ? localExpiryInstant(e) : day(e)}` : "Until you remove it";

function grantRow(g: G, ownerId: string, h: CardHints): string {
  return `${personLabel(g, ownerId, h)}: ${LEVEL_LABEL[g.level]}, ${BUDGET_LABEL[g.budget]}, ${chatLabel(g.conversation_id, h)}, ${expiryLabel(g.expires_at)}`;
}

const sameSource = (a: D["source"], b: D["source"]): boolean =>
  (!a && !b) ||
  (!!a &&
    !!b &&
    a.host === b.host &&
    a.native_session_id === b.native_session_id &&
    a.project_dir === b.project_dir);

type PGrant = Parameters<typeof wideningGrantFields>[0];
const widening = (before: G, after: G): string[] =>
  wideningGrantFields(before as PGrant, after as PGrant);

function changeRows(before: G, after: G, ownerId: string, h: CardHints): string[] {
  const who = personLabel(after, ownerId, h);
  const out: string[] = [];
  if (before.level !== after.level)
    out.push(`${who}: level ${LEVEL_LABEL[before.level]} → ${LEVEL_LABEL[after.level]}`);
  if (before.budget !== after.budget)
    out.push(`${who}: budget ${BUDGET_LABEL[before.budget]} → ${BUDGET_LABEL[after.budget]}`);
  if (before.conversation_id !== after.conversation_id)
    out.push(
      `${who}: ${chatLabel(before.conversation_id, h)} → ${chatLabel(after.conversation_id, h)}`,
    );
  if (before.expires_at !== after.expires_at) {
    const a = before.expires_at;
    const b = after.expires_at;
    const exact = !!a && !!b && day(a) === day(b);
    out.push(`${who}: ${expiryLabel(a, exact)} → ${expiryLabel(b, exact)}`);
  }
  if (before.project_dir !== after.project_dir)
    out.push(`${who}: project ${before.project_dir} → ${after.project_dir}`);
  return out;
}

const fill = (t: string, name: string, id = ""): string =>
  t.replaceAll("{name}", name).replaceAll("{id}", id);

function rowScope(r: A): string {
  const kept = Object.entries(r).filter(([k]) => !ROW_STAMPS.has(k));
  return JSON.stringify(kept.sort(([a], [b]) => (a < b ? -1 : 1)));
}
const ROW_STAMPS = new Set(["excluded", "rev", "issued_at", "issued_epoch"]);

export function describeApproval(prev: D | null, next: D, hintsIn: CardHints = {}): CardResult {
  const h: CardHints = {
    ...(hintsIn.ai_name !== undefined ? { ai_name: cleanHint(hintsIn.ai_name) } : {}),
    ...(hintsIn.owner_name !== undefined ? { owner_name: cleanHint(hintsIn.owner_name) } : {}),
    ...(hintsIn.owner_baoboo_id !== undefined
      ? { owner_baoboo_id: cleanHint(hintsIn.owner_baoboo_id) }
      : {}),
    kinds: hintsIn.kinds ?? {},
    chats: hintsIn.chats ?? {},
    lookalike: hintsIn.lookalike ?? [],
  };
  const refuse = (reason: string): CardResult => ({ ok: false, reason });
  if (next.v !== 1 && next.v !== 2) return refuse("version");
  if ((next.owner_rows ?? []).some((r) => r.kind !== "owner_devices")) return refuse("owner_rows");
  for (const k of devicesOf(next))
    if (approverKeyIdOf(k.public_key) !== k.key_id) return refuse("device_key");
  if (next.grants.some((g) => g.tool_network)) return refuse("tool_network");
  if (
    next.grants.some(
      (g) => LEVEL_RANK[g.level] === undefined || BUDGET_RANK[g.budget] === undefined,
    )
  )
    return refuse("enum");
  const ai = h.ai_name || "your AI";
  const who = (g: G): string =>
    `${shownName(g.grantee_name)} (${formatBaobooId(g.grantee_baoboo_id)})`;
  const owner = next.owner_id;
  const project = next.source?.project_dir ?? next.grants[0]?.project_dir;
  if (next.grants.some((g) => g.project_dir !== project)) return refuse("project_mixed");
  const head: string[] = [];
  if (!prev) {
    head.push(
      h.owner_name && h.owner_baoboo_id
        ? `You: ${h.owner_name} · ${formatBaobooId(h.owner_baoboo_id)}`
        : "You: your Baoboo account",
    );
  }
  head.push(`AI: ${ai}`);
  if (project) head.push(`Project: ${folderName(project)} (${project})`);
  if (next.source)
    head.push(
      `Conversation: ${hostLabel(next.source.host)}, ${next.source.native_session_id.slice(0, 8)}`,
    );
  const codex = next.source?.host === "codex";
  {
    const by = new Map<string, Set<string>>();
    for (const g of [...(prev?.grants ?? []), ...next.grants]) {
      if (g.grantee === owner) continue;
      const k = nameSkeletonStrict(g.grantee_name);
      by.set(k, (by.get(k) ?? new Set()).add(g.grantee));
    }
    for (const ids of by.values()) if (ids.size > 1) h.lookalike = [...(h.lookalike ?? []), ...ids];
  }
  const alikeNote =
    ((h.lookalike ?? []).some((id) => next.grants.some((g) => g.grantee === id))
      ? `${HINT_LOOKALIKE} `
      : "") +
    (next.grants.some((g) => g.grantee !== owner && mixesAlphabetsStrict(g.grantee_name))
      ? `${HINT_MIXED} `
      : "") +
    (next.grants.some(
      (g) =>
        g.grantee !== owner &&
        !mixesAlphabetsStrict(g.grantee_name) &&
        lookalikeOnly(g.grantee_name),
    )
      ? `${HINT_LOOKALIKE_LETTERS} `
      : "");

  const rowsBefore = new Map((prev?.audiences ?? []).map((r) => [r.audience_id, r]));
  const rowsNext = next.audiences ?? [];
  const rowsNew = rowsNext.filter((r) => !rowsBefore.has(r.audience_id));
  for (const r of rowsNext) {
    if (r.kind === "group" && (!r.shown_name || cleanHint(r.shown_name) !== r.shown_name))
      return refuse("group_name");
    const b = rowsBefore.get(r.audience_id);
    if (b && rowScope(b) !== rowScope(r)) return refuse("audience_altered");
    if (b?.excluded.some((p) => !r.excluded.some((q) => q.actor_id === p.actor_id)))
      return refuse("audience_widened");
  }
  const rowLabel = (r: A): string =>
    r.kind === "group" ? `Everyone in "${r.shown_name ?? ""}"` : `Friends of ${ai}`;
  const rowsNarrowed = [
    ...(prev?.audiences ?? [])
      .filter((r) => !rowsNext.some((n) => n.audience_id === r.audience_id))
      .map((r) => `${rowLabel(r)}: no longer allowed`),
    ...rowsNext
      .filter(
        (r) =>
          (rowsBefore.get(r.audience_id)?.excluded.length ?? r.excluded.length) < r.excluded.length,
      )
      .map((r) => `${rowLabel(r)}: someone can no longer ask`),
  ];
  const audienceCard = (narrow: string[]): CardResult => {
    const groups = rowsNew.filter((r) => r.kind === "group");
    if (groups.length > 0 && groups.length !== rowsNew.length) return refuse("too_many");
    if (groups.length > MAX_ADDS_PER_WINDOW) return refuse("too_many");
    const rows = [...head, ...narrow];
    if (groups.length === 0)
      return {
        ok: true,
        card: {
          kind: "audience_friends",
          question: `Share this conversation with friends of ${ai}?`,
          rows,
          note: noteAudienceFriends(),
          allow: "Share this conversation",
        },
      };
    if (groups.length === 1)
      return {
        ok: true,
        card: {
          kind: "audience_group",
          question: `Let this group ask ${ai}?`,
          rows,
          note: noteAudienceGroup(groups[0]!.shown_name!, ai),
          allow: "Allow this group",
        },
      };
    return {
      ok: true,
      card: {
        kind: "audience_groups",
        question: `Let these ${groups.length} groups ask ${ai}?`,
        rows,
        note: noteAudienceGroups(ai),
        allow: "Allow these groups",
        ticks: groups.map((r) => ({ id: r.audience_id, label: `"${r.shown_name!}"` })),
      },
    };
  };

  if (!prev) {
    const devs = devicesOf(next);
    if (devs.length > 0) {
      if (devs.length !== 1 || next.grants.length > 0 || rowsNew.length > 0)
        return refuse("first_with_device");
      const card = deviceCard(devs[0]!, head);
      return { ok: true, card: next.start_over ? deviceStartOverCard(card, ai) : card };
    }
    if (rowsNew.length > 0) return next.grants.length > 0 ? refuse("too_many") : audienceCard([]);
    if (next.grants.length === 0) return refuse("empty");
    if (next.grants.length > MAX_ADDS_PER_WINDOW) return refuse("too_many");
    if (next.grants.some((g) => g.level !== "ask" || g.rev !== 1)) return refuse("first_above_ask");
    const n = next.grants.length;
    const only = next.grants[0]!;
    const askNote = codex ? NOTE_ASK_CODEX : NOTE_ASK;
    const first: ApprovalCard = {
      kind: "first",
      question:
        n === 1
          ? only.grantee === owner
            ? `Let yourself ask ${ai} from your other devices?`
            : `Let ${who(only)} ask ${ai} about this conversation?`
          : `Let these ${n} people ask ${ai} about this conversation?`,
      rows: [...head, ...next.grants.map((g) => grantRow(g, owner, h))],
      note: alikeNote + askNote,
      allow: n === 1 ? "Allow to ask" : `Allow ${n} to ask`,
    };
    return {
      ok: true,
      card: next.start_over ? startOverCard(first, ai, alikeNote, askNote) : first,
    };
  }

  if (
    next.ai_id !== prev.ai_id ||
    next.device_id !== prev.device_id ||
    next.owner_id !== prev.owner_id
  )
    return refuse("identity");
  if (next.epoch !== prev.epoch + 1) return refuse("epoch");
  const devBefore = new Map(devicesOf(prev).map((k) => [k.key_id, k]));
  const devAfter = new Map(devicesOf(next).map((k) => [k.key_id, k]));
  const devAdded = [...devAfter.values()].filter((k) => !devBefore.has(k.key_id));
  const devGone = [...devBefore.values()].filter((k) => !devAfter.has(k.key_id));
  for (const k of devAfter.values()) {
    const b = devBefore.get(k.key_id);
    if (b && (b.public_key !== k.public_key || b.name !== k.name)) return refuse("device_changed");
  }
  if (devAdded.length > 0) {
    const sameGrants =
      JSON.stringify(prev.grants.map((g) => [g.grant_id, g.rev])) ===
      JSON.stringify(next.grants.map((g) => [g.grant_id, g.rev]));
    if (devAdded.length > 1 || !sameGrants || !sameSource(prev.source, next.source))
      return refuse("too_many");
    return { ok: true, card: deviceCard(devAdded[0]!, head, devGone) };
  }
  const deviceNarrow = devGone.map(
    (k) => `Device ${shownName(k.name)}: can no longer give instructions`,
  );
  const before = new Map(prev.grants.map((g) => [g.grant_id, g]));
  const after = new Map(next.grants.map((g) => [g.grant_id, g]));
  const added = next.grants.filter((g) => !before.has(g.grant_id));
  const removed = prev.grants.filter((g) => !after.has(g.grant_id));
  const changed = next.grants.filter((g) => {
    const b = before.get(g.grant_id);
    return !!b && changedGrantFields(b as PGrant, g as PGrant).length > 0;
  });
  for (const g of changed) {
    const b = before.get(g.grant_id)!;
    if (
      b.grantee !== g.grantee ||
      b.grantee_baoboo_id !== g.grantee_baoboo_id ||
      b.grantee_name !== g.grantee_name
    )
      return refuse("grantee_changed");
    if (widening(b, g).includes("issued_at")) return refuse("issued_earlier");
  }
  const narrowRows = [
    ...deviceNarrow,
    ...removed.map((g) => `${personLabel(g, owner, h)}: no longer allowed`),
    ...changed
      .filter((g) => widening(before.get(g.grant_id)!, g).length === 0)
      .flatMap((g) => changeRows(before.get(g.grant_id)!, g, owner, h)),
    ...rowsNarrowed,
  ];
  const sourceChanged = !sameSource(prev.source, next.source);
  if (rowsNew.length > 0) {
    if (sourceChanged || added.length > 0) return refuse("too_many");
    if (changed.some((g) => widening(before.get(g.grant_id)!, g).length > 0))
      return refuse("too_many");
    return audienceCard(narrowRows);
  }
  if (sourceChanged) {
    if (!next.source) return refuse("source_removed");
    if (added.length) return refuse("too_many");
    for (const g of changed) {
      const w = widening(before.get(g.grant_id)!, g).filter((f) => f !== "project_dir");
      if (w.length) return refuse("too_many");
    }
    const kept = next.grants.length;
    const from = prev.source;
    return {
      ok: true,
      card: {
        kind: "source",
        question: "Share this conversation instead?",
        rows: [
          ...head,
          ...(from
            ? [
                `Conversation: ${hostLabel(from.host)}, ${from.native_session_id.slice(0, 8)} → ${hostLabel(next.source.host)}, ${next.source.native_session_id.slice(0, 8)}`,
              ]
            : []),
          ...(from && from.project_dir !== next.source.project_dir
            ? [`Project: ${from.project_dir} → ${next.source.project_dir}`]
            : []),
          `${kept} ${kept === 1 ? "person keeps" : "people keep"} their level`,
          ...next.grants.filter((g) => g.level !== "ask").map((g) => grantRow(g, owner, h)),
          ...narrowRows,
        ],
        note: NOTE_SOURCE,
        allow: "Share this conversation",
      },
    };
  }
  const big = [
    ...added.filter((g) => g.level !== "ask").map((g) => ({ g, from: undefined as G | undefined })),
    ...changed
      .filter((g) => widening(before.get(g.grant_id)!, g).length > 0)
      .map((g) => ({ g, from: before.get(g.grant_id) })),
  ];
  const asks = added.filter((g) => g.level === "ask");
  if (big.length > 1 || (big.length === 1 && asks.length > 0)) return refuse("too_many");
  if (asks.length > MAX_ADDS_PER_WINDOW) return refuse("too_many");
  if (big.length === 0) {
    if (asks.length === 0) {
      if (narrowRows.length === 0) return refuse("no_change");
      return {
        ok: true,
        card: {
          kind: "narrow",
          question: `Save these changes for ${ai}?`,
          rows: [...head, ...narrowRows],
          note: NOTE_NARROW,
          allow: "Save",
        },
      };
    }
    const n = asks.length;
    const only = asks[0]!;
    return {
      ok: true,
      card: {
        kind: "add",
        question:
          n === 1
            ? only.grantee === owner
              ? `Let yourself ask ${ai} from your other devices?`
              : `Let ${who(only)} ask ${ai} about this conversation?`
            : `Let these ${n} people ask ${ai} about this conversation?`,
        rows: [...head, ...asks.map((g) => grantRow(g, owner, h)), ...narrowRows],
        note: alikeNote + (codex ? NOTE_ASK_CODEX : NOTE_ASK),
        allow: n === 1 ? "Allow to ask" : `Allow ${n} to ask`,
      },
    };
  }
  const { g, from } = big[0]!;
  const self = g.grantee === owner;
  const name = self ? "you" : shownName(g.grantee_name);
  const rows = [
    ...head,
    ...(from ? changeRows(from, g, owner, h) : [grantRow(g, owner, h)]),
    ...narrowRows,
  ];
  const fromLevel = from?.level ?? "ask";
  const digits = g.grantee_baoboo_id;
  if (LEVEL_RANK[g.level]! > LEVEL_RANK[fromLevel]! && !levelOffered(g.level as GrantLevel))
    return refuse("level_not_offered");
  if (g.level === "codrive" && fromLevel !== "codrive") {
    if (!next.source) return refuse("codrive_without_session");
    return {
      ok: true,
      card: {
        kind: "codrive",
        question: self
          ? "Co-drive this conversation from your other devices?"
          : `Let ${who(g)} co-drive your live conversation?`,
        rows,
        note: `${alikeNote}${self ? NOTE_CODRIVE_SELF : fill(NOTE_CODRIVE, shownName(g.grantee_name), formatBaobooId(digits))} ${NOTE_CODRIVE_SESSION}`,
        allow: "Allow Co-drive",
        confirm_digits: digits,
      },
    };
  }
  if (g.level === "sandbox" && fromLevel === "ask") {
    return {
      ok: true,
      card: {
        kind: "sandbox",
        question: `Let ${self ? "yourself" : who(g)} work in a separate copy of ${project ? folderName(project) : "this project"}?`,
        rows,
        note: alikeNote + fill(NOTE_SANDBOX, name),
        allow: "Allow separate copy",
        confirm_digits: digits,
      },
    };
  }
  return {
    ok: true,
    card: {
      kind: "widen",
      question: self
        ? "Change what you can use from your other devices?"
        : `Change what ${who(g)} can use?`,
      rows,
      note: alikeNote + NOTE_WIDEN,
      allow: "Allow change",
      confirm_digits: digits,
    },
  };
}

export function cardText(c: ApprovalCard): string {
  return [c.question, ...c.rows.map((r) => `  ${r}`), c.note].join("\n");
}
