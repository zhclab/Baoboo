// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CJK_CHAR_SOURCE, toAsciiDigits } from "./text.js";
import { inlinesOf, type Block, type Inline } from "./markdown.js";

export const WORD_START = `(?<!(?!${CJK_CHAR_SOURCE})[\\p{L}\\p{M}\\p{N}_.+\\-@\\uff20/])`;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const NAME_CHAR = "[\\p{L}\\p{M}\\p{N}_]";

const ENDS_CJK = new RegExp(`${CJK_CHAR_SOURCE}$`, "u");
export const nameEnd = (name: string): string =>
  ENDS_CJK.test(name) ? "" : `(?!(?!${CJK_CHAR_SOURCE})${NAME_CHAR})`;

export function mentionPattern(names: string[]): RegExp {
  const named = [...new Set(names.map((n) => n.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((n) => `${WORD_START}@${escapeRe(n)}${nameEnd(n)}`);
  return new RegExp(
    `(${[...named, `${WORD_START}@${NAME_CHAR}+(?!${NAME_CHAR}|/)`].join("|")})`,
    "giu",
  );
}

export function mentionsByName(
  text: string,
  people: Array<{ display_name: string; handle?: string | null | undefined }>,
): string {
  return mentionsByNameIn([text], people)[0]!;
}

export function mentionsByNameIn(
  pieces: string[],
  people: Array<{ display_name: string; handle?: string | null | undefined }>,
): string[] {
  const named = people.filter((p) => p.display_name.trim());
  if (named.length === 0) return pieces;
  const left = [...named];
  const take = (p: (typeof named)[number]) => left.splice(left.indexOf(p), 1);
  const tokens: Array<{
    piece: number;
    at: number;
    len: number;
    who?: (typeof named)[number];
    half?: true;
  }> = [];
  pieces.forEach((text, piece) => {
    for (const m of text.matchAll(mentionPattern(named.map((p) => p.display_name)))) {
      const raw = m[0].slice(1);
      const digits = toAsciiDigits(raw).replace(/\s/g, "");
      const byName = named.find((p) => p.display_name.trim().toLowerCase() === raw.toLowerCase());
      const byId = /^\d+$/.test(digits) ? named.find((p) => p.handle === digits) : undefined;
      const who = byName ?? byId;
      if (who && left.includes(who)) take(who);
      const rest = text.slice(m.index + m[0].length);
      const half = !who && /^\p{Lu}/u.test(raw) && /^ \p{Lu}/u.test(rest);
      tokens.push({
        piece,
        at: m.index,
        len: m[0].length,
        ...(who ? { who } : {}),
        ...(half ? { half: true as const } : {}),
      });
    }
  });
  const unknown = tokens.filter((x) => !x.who && !x.half);
  if (unknown.length > 0 && unknown.length === left.length)
    unknown.forEach((x, i) => (x.who = left[i]));
  const byPiece: Array<typeof tokens> = pieces.map(() => []);
  for (const t of tokens) byPiece[t.piece]!.push(t);
  return pieces.map((text, piece) => {
    let out = "";
    let last = 0;
    for (const x of byPiece[piece]!) {
      out +=
        text.slice(last, x.at) +
        (x.who ? `@${x.who.display_name}` : text.slice(x.at, x.at + x.len));
      last = x.at + x.len;
    }
    return out + text.slice(last);
  });
}

const ID_MENTION = new RegExp(`${WORD_START}@(\\p{Nd}{4})\\s(\\p{Nd}{4})(?!\\p{Nd})`, "gu");

export function withMentionNames(
  blocks: Block[],
  people: Array<{ display_name: string; handle?: string | null | undefined }>,
): Block[] {
  const prose: Array<{ text: string }> = [];
  for (const b of blocks)
    for (const l of inlinesOf(b))
      for (const p of l) if (p.kind !== "code" && p.kind !== "link") prose.push(p);
  const named = mentionsByNameIn(
    prose.map((p) => p.text.replace(ID_MENTION, (_m, a: string, b: string) => `@${a}${b}`)),
    people,
  );
  let i = 0;
  const fix = (l: Inline[]): Inline[] =>
    l.map((p) => (p.kind === "code" || p.kind === "link" ? p : { ...p, text: named[i++]! }));
  return blocks.map((b): Block => {
    if (b.kind === "code" || b.kind === "rule") return b;
    if (b.kind === "table")
      return { ...b, header: b.header.map(fix), rows: b.rows.map((r) => r.map(fix)) };
    return { ...b, inline: fix(b.inline) };
  });
}
