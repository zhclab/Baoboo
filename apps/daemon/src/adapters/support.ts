// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type SupportLevel = "supported" | "experimental";

export const SUPPORTED_LABEL = "supported";
export const EXPERIMENTAL_LABEL = "experimental — not verified";

export const SUPPORTED_FIRST_RELEASE = [
  {
    host: "Claude Code (terminal)",
    ids: ["claude-code"],
    how: "built-in executor (`baoboo claude` channels and headless `claude -p`); real runs, e2e suite and m0 results",
  },
  {
    host: "Claude desktop, Code tab",
    ids: ["claude-code"],
    how: "the same Claude Code engine as the terminal; real run of the desktop Code tab",
  },
] as const;

const SUPPORTED_IDS = new Set<string>(SUPPORTED_FIRST_RELEASE.flatMap((h) => [...h.ids]));

export function supportLevelOf(id: string): SupportLevel {
  return SUPPORTED_IDS.has(id) ? "supported" : "experimental";
}
export const supportLabel = (id: string): string =>
  supportLevelOf(id) === "supported" ? SUPPORTED_LABEL : EXPERIMENTAL_LABEL;
