// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

import { CJK_CHAR_SOURCE } from "./text.js";

export const MENTION_ALL_WORD = "all";

const ALL_AT = new RegExp(
  `(^|\\s|${CJK_CHAR_SOURCE}|[\\u3001-\\u3003\\u3008-\\u3011\\u3014-\\u301f\\uff01\\uff08\\uff09\\uff0c\\uff0e\\uff1a\\uff1b\\uff1f])` +
    `@all(?!(?!${CJK_CHAR_SOURCE})[\\p{L}\\p{N}_])`,
  "iu",
);

export function textMentionsAll(text: string | null | undefined): boolean {
  if (!text) return false;
  return ALL_AT.test(text);
}
