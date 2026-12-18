// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { LIMITS, formatBaobooId } from "./common.js";
import { WORD_START } from "./mention-names.js";
import { hasCjk, toAsciiDigits } from "./text.js";

export interface TextMentionable {
  id: string;
  displayName: string;
  handle: string;
}

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const norm = (s: string): string =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\u03c2/g, "\u03c3");
const PREFIX_START = new RegExp(`${WORD_START}@$`, "u");
const PREFIX_END =
  /^(?:$|\s|[\u3001\u3002\uff01\uff0c\uff1a\uff1b\uff1f]|(?![@\uff20/\\_'\p{Pd}])\p{P}(?![\p{L}\p{M}\p{N}_]))/u;
const PREFIX_LAST = /[\p{L}\p{M}\p{N}\p{S}_]$/u;

export interface Ambiguous<T extends TextMentionable = TextMentionable> {
  written: string;
  candidates: T[];
}

const GROUP_WORDS = new Set(["all", "everyone", "here", "channel"]);

export function findTextMentions<T extends TextMentionable>(
  content: string,
  actors: readonly T[],
  senderId: string | undefined,
  {
    allowNamePrefixes = true,
    explicitIds = [],
  }: {
    allowNamePrefixes?: boolean;
    explicitIds?: readonly string[];
  } = {},
): {
  ids: string[];
  ambiguous: Ambiguous<T>[];
  unmatched: string[];
  prefixes: Array<{ start: number; end: number; actor: T }>;
} {
  const others = actors.filter((a) => a.id !== senderId);
  const prepared = others
    .map((a) => ({ a, name: a.displayName.trim() }))
    .filter((x) => x.name)
    .map((x) => ({ ...x, normed: norm(x.name) }));
  const reachOf = (x: { name: string; normed: string }) => Math.max(x.name.length, x.normed.length);
  const reach = Math.max(
    0,
    ...prepared.map(reachOf),
    ...others.map((a) => formatBaobooId(a.handle).length + 1),
  );
  const firstChars = new Set(prepared.map((x) => [...x.normed][0]!));
  const ids: string[] = [];
  const ambiguous: Ambiguous<T>[] = [];
  const unmatched: string[] = [];
  const prefixes: Array<{ start: number; end: number; actor: T }> = [];
  const selfNames = new Set(
    actors.filter((a) => a.id === senderId).map((a) => norm(a.displayName.trim())),
  );
  for (let i = 0; i < content.length; i++) {
    if (content[i] !== "@") continue;
    if (i > 0 && WORD.test(content[i - 1]!) && !hasCjk(content[i - 1]!)) continue;
    const tail = content.slice(i + 1, i + 2 + reach * 2 + 2);
    const idTail = toAsciiDigits(tail).replace(/\p{Zs}/gu, " ");
    let best: { len: number; a: T } | null = null;
    for (const a of others) {
      for (const form of [a.handle, formatBaobooId(a.handle)]) {
        if (!idTail.startsWith(form)) continue;
        if (/\d/.test(idTail[form.length] ?? "")) continue;
        if (!best || form.length > best.len) best = { len: form.length, a };
      }
    }
    if (best) {
      if (!ids.includes(best.a.id)) ids.push(best.a.id);
      i += best.len;
      continue;
    }
    let longest = 0;
    let span = 0;
    let hits: T[] = [];
    let picked = false;
    const written = new Map<string, number>();
    if (firstChars.has([...norm(tail.slice(0, 4))][0] ?? "")) {
      let k = 0;
      for (const char of tail) {
        k += char.length;
        const n = norm(tail.slice(0, k));
        if (!written.has(n)) written.set(n, k);
      }
    }
    for (const { a, normed } of prepared) {
      const k = written.get(normed);
      if (k === undefined) continue;
      const next = tail[k];
      if (next !== undefined && WORD.test(next) && !hasCjk(next) && !hasCjk([...normed].at(-1)!))
        continue;
      if (normed.length > longest) {
        longest = normed.length;
        span = k;
        hits = [a];
      } else if (normed.length === longest && !hits.some((h) => h.id === a.id)) hits.push(a);
    }
    if (
      allowNamePrefixes &&
      written.size > 0 &&
      hits.length === 0 &&
      !hits.some((a) => explicitIds.includes(a.id)) &&
      PREFIX_START.test(content.slice(Math.max(0, i - 2), i + 1))
    ) {
      for (const [n, k] of [...written].reverse()) {
        if (k <= span) break;
        if (!PREFIX_LAST.test(n)) continue;
        const matching = prepared.filter(({ normed }) => normed.startsWith(n));
        if (matching.length === 0) continue;
        if (!PREFIX_END.test(content.slice(i + 1 + k, i + 4 + k))) break;
        if (GROUP_WORDS.has(n)) continue;
        if (matching.some(({ a }) => explicitIds.includes(a.id))) {
          span = k;
          picked = true;
          break;
        }
        hits = matching.map(({ a }) => a);
        span = k;
        if (hits.length === 1) prefixes.push({ start: i + 1, end: i + 1 + span, actor: hits[0]! });
        break;
      }
    }
    if (picked) {
      i += span;
    } else if (hits.length === 1) {
      if (!ids.includes(hits[0]!.id)) ids.push(hits[0]!.id);
      i += span;
    } else if (hits.length > 1) {
      ambiguous.push({ written: tail.slice(0, span), candidates: hits });
      i += span;
    } else {
      const w = tail.match(/^[\p{L}\p{N}\p{M}_]{1,32}/u)?.[0];
      if (
        w &&
        !GROUP_WORDS.has(w.toLowerCase()) &&
        !selfNames.has(norm(w)) &&
        unmatched.length < 3 &&
        !unmatched.some((u) => norm(u) === norm(w))
      )
        unmatched.push(w);
    }
  }
  return { ids: ids.slice(0, LIMITS.mentions_max), ambiguous, unmatched, prefixes };
}
