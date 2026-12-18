// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
const TOKEN = /(?<![\w.])v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?![\w.])/;

export function hostVersionOf(text: string | undefined | null): string | undefined {
  if (!text) return undefined;
  return TOKEN.exec(String(text))?.[1];
}
