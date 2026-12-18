// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type FormatRule = "registry" | "transcript" | "stream";
export const FORMAT_RULES: readonly FormatRule[] = ["registry", "transcript", "stream"];
export type HostId = "claude-code" | "codex";
export const HOST_IDS: readonly HostId[] = ["claude-code", "codex"];

export const VERSION_FORMAT = /^\d+\.\d+\.\d+$/;

export function sinceFor(st: { known: boolean; highWater: number }): number {
  return st.known ? st.highWater : Math.max(0, st.highWater - 1);
}
