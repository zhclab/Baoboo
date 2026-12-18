// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { maskStrings } from "../api/outgoing.js";

export function maskedFieldNote(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (JSON.stringify(maskStrings(value)) === JSON.stringify(value)) return undefined;
  return `Something that looked like a password or key in the ${field} was hidden before sending.`;
}
