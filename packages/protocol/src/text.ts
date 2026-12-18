// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const SEGMENTER: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== "undefined" && typeof (Intl as { Segmenter?: unknown }).Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" })
    : null;

const EXTEND = /^(?:\p{M}|\u200d|[\ufe00-\ufe0f]|[\u{1f3fb}-\u{1f3ff}]|[\u{e0020}-\u{e007f}])$/u;
const EMOJI_PART =
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u200d|\u20e3|[\u{1f3fb}-\u{1f3ff}]/u;
const REGIONAL = /^[\u{1f1e6}-\u{1f1ff}]$/u;

export function* fallbackGraphemes(s: string): Generator<string> {
  let cur = "";
  let ri = 0;
  for (const c of s) {
    const joins =
      cur !== "" &&
      (EXTEND.test(c) || cur.endsWith("\u200d") || (REGIONAL.test(c) && ri % 2 === 1));
    if (!joins && cur !== "") {
      yield cur;
      cur = "";
      ri = 0;
    }
    cur += c;
    if (REGIONAL.test(c)) ri++;
  }
  if (cur !== "") yield cur;
}

export function* graphemes(s: string): Generator<string> {
  if (SEGMENTER) for (const g of SEGMENTER.segment(s)) yield g.segment;
  else yield* fallbackGraphemes(s);
}

export function firstGrapheme(s: string): string {
  for (const g of graphemes(s)) return g;
  return "";
}

export function graphemeLength(s: string): number {
  let n = 0;
  for (const _ of graphemes(s)) n++; // eslint-disable-line @typescript-eslint/no-unused-vars
  return n;
}

const cut = (s: string, max: number, size: (g: string) => number): string => {
  let out = "";
  let used = 0;
  for (const g of graphemes(s)) {
    const n = size(g);
    if (used + n > max) {
      if (out === "" && !EMOJI_PART.test(g))
        for (const c of g) {
          if (used + size(c) > max) break;
          out += c;
          used += size(c);
        }
      break;
    }
    out += g;
    used += n;
  }
  return out;
};

const cps = (g: string): number => {
  let n = 0;
  for (const _ of g) n++; // eslint-disable-line @typescript-eslint/no-unused-vars
  return n;
};

export function cutCodepoints(s: string, max: number): string {
  if (s.length <= max) return s;
  return cut(s, max, cps);
}

export function cutUtf16(s: string, max: number): string {
  if (s.length <= max) return s;
  return cut(s, max, (g) => g.length);
}

const encoder = new TextEncoder();

export function cutUtf8Bytes(s: string, max: number): string {
  if (s.length * 3 <= max) return s;
  return cut(s, max, (g) => encoder.encode(g).length);
}

export const oneLine = (s: string, max: number): string =>
  cutCodepoints(s.replace(/[\r\n]+/g, " "), max);

const ND = /\p{Nd}/u;
function digitValue(c: string): number {
  let cp = c.codePointAt(0)!;
  let k = 0;
  while (cp > 0 && ND.test(String.fromCodePoint(cp - 1))) {
    cp--;
    k++;
  }
  return k % 10;
}

export function toAsciiDigits(s: string): string {
  let out = "";
  for (const c of s) out += ND.test(c) ? String(digitValue(c)) : c;
  return out;
}

export const CJK_CHAR_SOURCE =
  "(?:(?=[\\p{L}\\p{M}\\p{N}])[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}])";
const CJK_ANY = new RegExp(CJK_CHAR_SOURCE, "u");
export const hasCjk = (s: string): boolean => CJK_ANY.test(s);
export function nameSearchLongEnough(text: string): boolean {
  return cps(text) >= (hasCjk(text) ? 2 : 3);
}

export function ellipsize(s: string, max: number): string {
  if (s.length <= max) return s;
  if (cps(s) <= max) return s;
  return `${cutCodepoints(s, Math.max(0, max - 1)).trimEnd()}…`;
}

export function noticeLine(plain: string, max: number): string {
  return ellipsize(plain.replace(/\s+/g, " ").trim(), max);
}
