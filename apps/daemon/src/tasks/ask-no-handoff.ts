// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hasCjk } from "@baoboo/protocol";

const WORD = /[\p{L}\p{N}\p{M}_]/u;

export const NO_MENTION_AT = "\uFF20";

export function withoutMentions(text: string): string {
  const cs = text.split("");
  for (let i = 0; i < cs.length; i++) {
    if (cs[i] !== "@") continue;
    const prev = cs[i - 1];
    if (prev !== undefined && WORD.test(prev) && !hasCjk(prev)) continue;
    cs[i] = NO_MENTION_AT;
  }
  return cs.join("");
}
