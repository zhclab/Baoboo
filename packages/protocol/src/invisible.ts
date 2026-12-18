// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const PICTO = /[\p{Extended_Pictographic}\p{Emoji_Modifier}️⃣]/u;
const NEXT_PICTO = /\p{Extended_Pictographic}/u;
const SCRIPTS = [
  "Arab",
  "Deva",
  "Beng",
  "Guru",
  "Gujr",
  "Orya",
  "Taml",
  "Telu",
  "Knda",
  "Mlym",
  "Sinh",
] as const;
const LETTER = SCRIPTS.map((s) => new RegExp(`^(?=[\\p{L}\\p{M}])\\p{scx=${s}}$`, "u"));

export function sameJoiningScript(a: string, b: string): boolean {
  return LETTER.some((re) => re.test(a) && re.test(b));
}

export function isVariationSelector(c: string): boolean {
  const cp = c.codePointAt(0) ?? 0;
  return (
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x180b && cp <= 0x180d) ||
    cp === 0x180f ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  );
}

export function keepsInvisible(prev: string, c: string, next: string): boolean {
  if (isVariationSelector(c) && isVariationSelector(prev)) return false;
  if (c === "‌") return sameJoiningScript(prev, next);
  if (c === "‍")
    return (PICTO.test(prev) && NEXT_PICTO.test(next)) || sameJoiningScript(prev, next);
  if (c === "️") return PICTO.test(prev) || /^[0-9#*]$/.test(prev);
  return false;
}

export function stripInvisibleKeeping(
  input: string,
  isInvisible: (c: string) => boolean,
  replacement = "",
): string {
  const cps = [...input];
  let out = "";
  let prev = "";
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i]!;
    const extraSelector = isVariationSelector(c) && isVariationSelector(prev);
    if (extraSelector || (isInvisible(c) && !keepsInvisible(prev, c, cps[i + 1] ?? ""))) {
      out += replacement;
      if (replacement && !extraSelector) prev = replacement;
      continue;
    }
    out += c;
    prev = c;
  }
  return out;
}

const CONTROL_OR_BREAK = /[\p{C}\u2028\u2029]/u;
export function blankInvisibles(input: string, keep = ""): string {
  return stripInvisibleKeeping(input, (c) => !keep.includes(c) && CONTROL_OR_BREAK.test(c), " ");
}
