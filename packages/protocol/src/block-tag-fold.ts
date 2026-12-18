// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const FOLDED_BLOCK_TAG = /<\s*\/?\s*baoboo[\s_-]*(message|moment|profile)(?![a-z0-9_])/g;

const DROPPED = /[\p{Cf}\p{Mn}\p{Me}]/gu;

const LOOKALIKE: Record<string, string> = {
  "\u2039": "<",
  "\u3008": "<",
  "\u27e8": "<",
  "\u2329": "<",
  "\u02c2": "<",
  "\u1438": "<",
  "\u276e": "<",
  "\u0430": "a",
  "\u03b1": "a",
  "\u0251": "a",
  "\u0431": "b",
  "\u042c": "b",
  "\u044c": "b",
  "\u0185": "b",
  "\u0435": "e",
  "\u0454": "e",
  "\u03b5": "e",
  "\u0261": "g",
  "\u0581": "g",
  "\u043c": "m",
  "\u0578": "n",
  "\u043f": "n",
  "\u03b7": "n",
  "\u043e": "o",
  "\u03bf": "o",
  "\u0585": "o",
  "\u0455": "s",
  "\u0442": "t",
  "\u03c4": "t",
  "\u0432": "b",
  "\ua7a9": "s",
  "\u0412": "b",
  "\ua7a8": "s",
  "\u0392": "b",
  "\u039c": "m",
  "\u039d": "n",
  "\u1d00": "a",
  "\u0299": "b",
  "\u1d07": "e",
  "\u0262": "g",
  "\u1d0d": "m",
  "\u0274": "n",
  "\u1d0f": "o",
  "\ua731": "s",
  "\u1d1b": "t",
  "\u13aa": "a",
  "\u13f4": "b",
  "\u13ac": "e",
  "\u13c0": "g",
  "\u13b7": "m",
  "\u13da": "s",
  "\u13a2": "t",
  "\ua4ee": "a",
  "\ua4d0": "b",
  "\ua4f0": "e",
  "\ua4d6": "g",
  "\ua4df": "m",
  "\ua4e0": "n",
  "\ua4f3": "o",
  "\ua4e2": "s",
  "\ua4d4": "t",
  "\u2c80": "a",
  "\u2c81": "a",
  "\u2c82": "b",
  "\u2c98": "m",
  "\u2c9a": "n",
  "\u2c9e": "o",
  "\u2c9f": "o",
  "\u2ca6": "t",
  "\u0440": "p",
  "\u0456": "i",
  "\u04cf": "l",
  "\u0420": "p",
  "\u0406": "i",
  "\u04c0": "i",
  "\u0399": "i",
  "\u03a1": "p",
  "\u03c1": "p",
  "\u03b9": "i",
  "\u0131": "i",
  "\u026a": "i",
  "\u029f": "l",
  "\u1d18": "p",
  "\u0280": "r",
  "\u13a5": "i",
  "\u13de": "l",
  "\u13e2": "p",
  "\u13a1": "r",
  "\ua4dd": "f",
  "\ua4f2": "i",
  "\ua4e1": "l",
  "\ua4d1": "p",
  "\ua4e3": "r",
  "\u2c92": "i",
  "\u2ca2": "p",
  "\u2ca3": "p",
};

function foldChar(ch: string): string {
  const f = ch.replace(DROPPED, "").normalize("NFKC");
  let out = "";
  for (const c of f) {
    const l = (LOOKALIKE[c] ?? c).toLowerCase();
    out += LOOKALIKE[l] ?? l;
  }
  return out;
}

export function foldForBlockTags(s: string): string {
  let out = "";
  for (const ch of String(s ?? "")) out += foldChar(ch);
  return out;
}

export function neutraliseBlockTags(s: string): string {
  const text = String(s ?? "");
  const chars = [...text];
  let folded = "";
  const from: number[] = [];
  chars.forEach((ch, i) => {
    const f = foldChar(ch);
    folded += f;
    for (let k = 0; k < f.length; k++) from.push(i);
  });
  const hit = new Set<number>();
  for (const m of folded.matchAll(FOLDED_BLOCK_TAG)) hit.add(from[m.index] as number);
  if (hit.size === 0) return text;
  return chars.map((ch, i) => (hit.has(i) ? "&lt;" : ch)).join("");
}
