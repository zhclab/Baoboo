// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { LIMITS, codepointLength } from "./common.js";
import { cleanBioText } from "./clean-text.js";
import { isVariationSelector, keepsInvisible } from "./invisible.js";
import { CONFUSABLES_LATIN } from "./unicode/confusables-latin.js";

const PICTO = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u20E3]/u;
const HAN = /\p{Script=Han}/u;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u;
const SPACE_LIKE = /[\p{Cc}\p{Zl}\p{Zp}\p{Zs}\u2800]/u;
const BLACK_FLAG = 0x1f3f4;
const isTag = (cp: number) => cp >= 0xe0020 && cp <= 0xe007f;
const CANCEL_TAG = "\u{E007F}";
const FLAG_TAILS = new Set(
  ["gbeng", "gbsct", "gbwls"].map(
    (s) => [...s].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("") + CANCEL_TAG,
  ),
);

export function cleanVisibleText(input: string): string {
  const cps = [...input.normalize("NFKC")];
  let out = "";
  let prev = "";
  let space = false;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i]!;
    const cp = c.codePointAt(0)!;
    if (SPACE_LIKE.test(c)) {
      space = out.length > 0;
      continue;
    }
    if (INVISIBLE.test(c)) {
      const keep =
        !(isVariationSelector(c) && isVariationSelector(prev)) &&
        (keepsInvisible(prev, c, cps[i + 1] ?? "") ||
          (cp >= 0xfe00 && cp <= 0xfe0f && (PICTO.test(prev) || /^[0-9#*]$/.test(prev))) ||
          (cp >= 0xe0100 && cp <= 0xe01ef && HAN.test(prev)));
      if (!keep) continue;
    }
    if (space) out += " ";
    space = false;
    out += c;
    prev = c;
    if (cp === BLACK_FLAG) {
      let j = i + 1;
      while (j < cps.length && isTag(cps[j]!.codePointAt(0)!) && cps[j - 1] !== CANCEL_TAG) j++;
      const tail = cps.slice(i + 1, j).join("");
      if (FLAG_TAILS.has(tail)) out += tail;
      i = j - 1;
    }
  }
  return out;
}

export function visibleTextSchema(opts: { min?: number; max?: number } = {}) {
  const { min, max } = opts;
  return z
    .string()
    .transform(cleanVisibleText)
    .refine(
      (s) => {
        const n = codepointLength(s);
        return (min === undefined || n >= min) && (max === undefined || n <= max);
      },
      {
        message:
          max === undefined
            ? `Use at least ${min ?? 0} characters.`
            : `Use ${min ?? 0} to ${max} characters.`,
      },
    );
}

export const DisplayNameSchema = visibleTextSchema({
  min: LIMITS.display_name_min_codepoints,
  max: LIMITS.display_name_max_codepoints,
});

const LOOK: Readonly<Record<string, string>> = {
  д: "a",
  г: "r",
  з: "3",
  и: "u",
  п: "n",
  ц: "u",
  ч: "4",
  ш: "w",
  щ: "w",
  ь: "b",
  ї: "l",
  ғ: "f",
  ҝ: "k",
  β: "b",
  γ: "y",
  δ: "d",
  ε: "e",
  ζ: "z",
  η: "n",
  κ: "k",
  μ: "u",
  τ: "t",
  χ: "x",
  ω: "w",
  i: "l",
  "!": "l",
  ɑ: "a",
  ɡ: "g",
  ʏ: "y",
};

let confusables: Map<number, string> | undefined;
function prototypeOf(cp: number): string | undefined {
  if (!confusables) {
    confusables = new Map();
    for (const row of CONFUSABLES_LATIN.split(" ")) {
      const [from, to] = row.split("=");
      if (from && to)
        confusables.set(
          parseInt(from, 16),
          String.fromCodePoint(...to.split(".").map((h) => parseInt(h, 16))),
        );
    }
  }
  return confusables.get(cp);
}

function skeleton(s: string): string {
  let out = "";
  for (const c of s.normalize("NFD")) out += prototypeOf(c.codePointAt(0)!) ?? c;
  return out.normalize("NFD");
}

export function nameLook(name: string): string {
  const base = skeleton(skeleton(cleanVisibleText(name)).toLowerCase())
    .replace(/\p{Mn}|\p{Me}|\u200D/gu, "")
    .replace(/\s+/g, "");
  let out = "";
  for (const c of base) out += LOOK[c] ?? c;
  return out.replace(/rn/g, "m").replace(/vv/g, "w");
}

const BIO_TOO_LONG = `Keep the bio to ${LIMITS.bio_max_codepoints} characters.`;
export const BioSchema = z
  .string()
  .max(LIMITS.bio_max_codepoints * 8, BIO_TOO_LONG)
  .transform(cleanBioText)
  .refine((s) => codepointLength(s) <= LIMITS.bio_max_codepoints, { message: BIO_TOO_LONG });

const foldReserved = (s: string): string =>
  nameLook(s)
    .replace(/0/g, "o")
    .replace(/[1!|]/g, "l")
    .replace(/[4@]/g, "a")
    .replace(/[68\u00F0]/g, "b")
    .replace(/\u00F8/g, "o")
    .replace(/[^\p{L}\p{N}]/gu, "");
export const readsAsBaoboo = (name: string): boolean => foldReserved(name).includes("baoboo");
const OFFICIAL_PREFIXES = [foldReserved("official"), foldReserved("the official")];
export const groupReadsAsBaoboo = (name: string): boolean =>
  foldReserved(name).startsWith("baoboo") ||
  OFFICIAL_PREFIXES.some((p) => foldReserved(name).startsWith(`${p}baoboo`));
