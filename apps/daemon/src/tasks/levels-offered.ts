// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { levelInRelease, type GrantLevel, type LevelSupport } from "@baoboo/protocol";

let offeredForTests: readonly GrantLevel[] | undefined;
export function offerLevelsForTests(levels: readonly GrantLevel[] | undefined): void {
  offeredForTests = levels;
}

export function levelOffered(level: GrantLevel, offered?: readonly GrantLevel[]): boolean {
  return levelInRelease(level, offered ?? offeredForTests);
}

export function offeredOnly<T extends Partial<Record<GrantLevel, LevelSupport>>>(l: T): T {
  const out = { ...l };
  for (const k of Object.keys(l) as GrantLevel[]) {
    const v = l[k];
    if (v && v.state === "supported" && !levelOffered(k))
      (out as Partial<Record<GrantLevel, LevelSupport>>)[k] = {
        state: "unsupported",
        reason: "host_path_off",
      };
  }
  return out;
}
