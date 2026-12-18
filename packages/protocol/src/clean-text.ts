// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

import { isVariationSelector } from "./invisible.js";

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const LINE_BREAK = /\r\n?|[\u0085\u2028\u2029]/g;
const PICTO = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u20E3]/u;
const NEXT_PICTO = /\p{Extended_Pictographic}/u;
const HAN = /\p{Script=Han}/u;
const MONGOLIAN = /\p{Script_Extensions=Mongolian}/u;
const JOINING =
  /[\p{Script_Extensions=Arabic}\p{Script_Extensions=Syriac}\p{Script_Extensions=Nko}\p{Script_Extensions=Mongolian}\p{Script_Extensions=Mandaic}\p{Script_Extensions=Manichaean}\p{Script_Extensions=Psalter_Pahlavi}\p{Script_Extensions=Adlam}\p{Script_Extensions=Hanifi_Rohingya}\p{Script_Extensions=Sogdian}\p{Script_Extensions=Phags_Pa}\p{Script_Extensions=Devanagari}\p{Script_Extensions=Bengali}\p{Script_Extensions=Gurmukhi}\p{Script_Extensions=Gujarati}\p{Script_Extensions=Oriya}\p{Script_Extensions=Tamil}\p{Script_Extensions=Telugu}\p{Script_Extensions=Kannada}\p{Script_Extensions=Malayalam}\p{Script_Extensions=Sinhala}\p{Script_Extensions=Khmer}\p{Script_Extensions=Myanmar}\p{Script_Extensions=Tibetan}]/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;
const BLACK_FLAG = 0x1f3f4;
const CANCEL_TAG = "\u{E007F}";
const isTag = (cp: number) => cp >= 0xe0000 && cp <= 0xe007f;
const FLAG_TAILS = new Set(
  ["gbeng", "gbsct", "gbwls"].map(
    (s) => [...s].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("") + CANCEL_TAG,
  ),
);

const joinsLetters = (prev: string, next: string) =>
  LETTER_OR_MARK.test(prev) &&
  JOINING.test(prev) &&
  LETTER_OR_MARK.test(next) &&
  JOINING.test(next);

function keepInvisible(c: string, prev: string, next: string): boolean {
  const cp = c.codePointAt(0)!;
  if (c === "\n" || c === "\t") return true;
  if (isVariationSelector(c) && isVariationSelector(prev)) return false;
  if (c === "\u200D")
    return (PICTO.test(prev) && NEXT_PICTO.test(next)) || joinsLetters(prev, next);
  if (c === "\u200C") return joinsLetters(prev, next);
  if (cp >= 0xfe00 && cp <= 0xfe0f) return PICTO.test(prev) || /^[0-9#*]$/.test(prev);
  if (cp >= 0xe0100 && cp <= 0xe01ef) return HAN.test(prev);
  if ((cp >= 0x180b && cp <= 0x180d) || cp === 0x180f) return MONGOLIAN.test(prev);
  return false;
}

function scan(text: string, onRun?: (length: number) => void): string {
  const cps = [...String(text ?? "").replace(LINE_BREAK, "\n")];
  let out = "";
  let prev = "";
  let run = 0;
  const flush = () => {
    if (run > 0) onRun?.(run);
    run = 0;
  };
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i]!;
    const cp = c.codePointAt(0)!;
    if (INVISIBLE.test(c) && !keepInvisible(c, prev, cps[i + 1] ?? "")) {
      run++;
      continue;
    }
    flush();
    out += c;
    prev = c;
    if (cp === BLACK_FLAG) {
      let j = i + 1;
      while (j < cps.length && isTag(cps[j]!.codePointAt(0)!) && cps[j - 1] !== CANCEL_TAG) j++;
      const tail = cps.slice(i + 1, j).join("");
      if (FLAG_TAILS.has(tail)) out += tail;
      else run += j - i - 1;
      i = j - 1;
    }
  }
  flush();
  return out;
}

export function cleanMessageText(text: string): string {
  return scan(text);
}

export function longestHiddenRun(text: string): number {
  let max = 0;
  scan(text, (n) => {
    if (n > max) max = n;
  });
  return max;
}

export function hiddenCharCount(text: string): number {
  let total = 0;
  scan(text, (n) => {
    total += n;
  });
  return total;
}

export function cleanBioText(text: string): string {
  return cleanMessageText(text)
    .replace(/\t/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
