// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const MASK = "[hidden; possible password or key]";
export const MASKED_LINE = "[line hidden; it may contain a password or key]";
export const MASKED_ANSWER =
  "[Baoboo hid this answer because it may contain a password or key. Ask for an answer without it.]";
export const MASKED_WHOLE = "[This message was hidden because it may contain a password or key.]";

export function hasMaskedMark(text: string | null | undefined): boolean {
  return typeof text === "string" && (text.includes(MASK) || text.includes(MASKED_LINE));
}

export function countMaskMarks(text: string | null | undefined): number {
  if (typeof text !== "string") return 0;
  return text.split(MASK).length - 1 + (text.split(MASKED_LINE).length - 1);
}
