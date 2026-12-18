// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { RosterPrompt, RosterPromptFriend } from "./roster-sync.js";

export const CARD_VISIBLE = 4;
export const CARD_NOTE =
  "They'll be able to message the conversation shared on this computer and ask about what's already in it.";

export function sanitizeName(s: string, max = 40): string {
  /* eslint-disable no-control-regex, no-misleading-character-class */
  const t = String(s ?? "").replace(
    /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180b-\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g,
    " ",
  );
  /* eslint-enable no-control-regex, no-misleading-character-class */
  const one = t.replace(/\s+/g, " ").trim();
  return [...one].length > max ? `${[...one].slice(0, max - 1).join("")}…` : one;
}

export const LOOKALIKE_LETTERS: Record<string, string> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  у: "y",
  х: "x",
  і: "i",
  ј: "j",
  ѕ: "s",
  һ: "h",
  ԁ: "d",
  ԛ: "q",
  ԝ: "w",
  к: "k",
  м: "m",
  т: "t",
  в: "b",
  н: "h",
  А: "A",
  В: "B",
  Е: "E",
  К: "K",
  М: "M",
  Н: "H",
  О: "O",
  Р: "P",
  С: "C",
  Т: "T",
  Х: "X",
  У: "Y",
  І: "I",
  Ј: "J",
  Ѕ: "S",
  α: "a",
  ο: "o",
  ν: "v",
  ρ: "p",
  ι: "i",
  κ: "k",
  υ: "u",
  χ: "x",
  Α: "A",
  Β: "B",
  Ε: "E",
  Ζ: "Z",
  Η: "H",
  Ι: "I",
  Κ: "K",
  Μ: "M",
  Ν: "N",
  Ο: "O",
  Ρ: "P",
  Τ: "T",
  Υ: "Y",
  Χ: "X",
};
const SCRIPTS = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Armenian}/u,
  /\p{Script=Cherokee}/u,
];
const MIXED_MARK = " (mixed alphabets)";

export function mixesAlphabets(name: string): boolean {
  return String(name ?? "")
    .split(/\s+/)
    .some((w) => SCRIPTS.filter((re) => re.test(w)).length > 1);
}
export function lookalikeOnly(name: string): boolean {
  return String(name ?? "")
    .split(" ")
    .some((w) => w.length > 0 && [...w].every((c) => LOOKALIKE_LETTERS[c] !== undefined));
}
export const LOOKALIKE_MARK = " (look-alike letters)";
export const HINT_LOOKALIKE_LETTERS =
  "A name is written in letters that look like other letters: check the Baoboo ID.";

const foldLookalikes = (s: string): string => [...s].map((c) => LOOKALIKE_LETTERS[c] ?? c).join("");
export function nameSkeleton(name: string): string {
  return foldLookalikes(sanitizeName(name, 200).normalize("NFKC"))
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/[1i|]/g, "l")
    .replace(/\s+/g, " ");
}
export function lookalikeIds(all: Array<{ id: string; name: string }>): Set<string> {
  const by = new Map<string, string[]>();
  for (const a of all) {
    const k = nameSkeleton(a.name);
    if (k === "") continue;
    by.set(k, [...(by.get(k) ?? []), a.id.toLowerCase()]);
  }
  return new Set([...by.values()].filter((ids) => new Set(ids).size > 1).flat());
}
export const HINT_LOOKALIKE = "Some names look alike: check the Baoboo IDs.";
export const HINT_MIXED = "A name mixes alphabets: check the Baoboo ID.";

export type CardKind = "person" | "ai" | "own_ai";
export interface CardItem {
  id: string;
  name: string;
  baoboo_id: string;
  kind: CardKind;
}
export interface RosterCard {
  question: string;
  items: CardItem[];
  visible: number;
  note: string;
  hint?: string;
}

const displayId = (s: string): string => {
  const d = String(s ?? "").replace(/\D/g, "");
  return d.length === 8 ? `${d.slice(0, 4)} ${d.slice(4)}` : sanitizeName(s, 16);
};
const kindOf = (f: RosterPromptFriend): CardKind =>
  f.own ? "own_ai" : f.kind === "ai" ? "ai" : "person";

export function cardFor(p: RosterPrompt): RosterCard {
  const ai = sanitizeName(p.ai.name ?? "", 40) || "your AI";
  const mixed = p.friends.some((f) => mixesAlphabets(f.name));
  const letters = p.friends.some((f) => lookalikeOnly(f.name));
  const alike =
    p.friends.some((f) => f.lookalike) ||
    lookalikeIds(p.friends.map((f) => ({ id: f.actor_id, name: f.name }))).size > 0;
  const shownName = (raw0: string): string => {
    const raw = String(raw0 ?? "").replace(/\p{Nd}(?:[\s\-.·•_/:,]*\p{Nd}){3,}/gu, "…");
    if (!mixesAlphabets(raw)) {
      if (lookalikeOnly(raw))
        return `${sanitizeName(raw, 40 - LOOKALIKE_MARK.length) || "Someone"}${LOOKALIKE_MARK}`;
      return sanitizeName(raw) || "Someone";
    }
    return `${sanitizeName(foldLookalikes(raw), 40 - MIXED_MARK.length) || "Someone"}${MIXED_MARK}`;
  };
  const items: CardItem[] = p.friends.map((f) => ({
    id: f.actor_id,
    name: shownName(f.name),
    baoboo_id: displayId(f.baoboo_id),
    kind: kindOf(f),
  }));
  const question =
    items.length === 1
      ? `Let ${items[0]!.name} talk to ${ai}?`
      : `Let these ${items.length} friends talk to ${ai}?`;
  const hint = alike
    ? HINT_LOOKALIKE
    : mixed
      ? HINT_MIXED
      : letters
        ? HINT_LOOKALIKE_LETTERS
        : undefined;
  return {
    question,
    items,
    visible: CARD_VISIBLE,
    note: hint ? `${hint} ${CARD_NOTE}` : CARD_NOTE,
    ...(hint ? { hint } : {}),
  };
}

const KIND_SUFFIX: Record<CardKind, string> = {
  person: "",
  ai: "  ·  AI",
  own_ai: "  ·  your own AI",
};

export function cardText(c: RosterCard): string {
  const shown = c.items.slice(0, c.visible);
  const hidden = c.items.length - shown.length;
  return [
    c.question,
    ...(c.items.length > 1
      ? [
          "",
          ...shown.map((i) => `${i.name}  ·  ${i.baoboo_id}${KIND_SUFFIX[i.kind]}`),
          ...(hidden > 0 ? [`+${hidden} more`] : []),
        ]
      : [`${c.items[0]!.baoboo_id}${KIND_SUFFIX[c.items[0]!.kind]}`]),
    "",
    c.note,
  ].join("\n");
}
