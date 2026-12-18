// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { expect, it } from "vitest";
import { notOn, onlyOn } from "./platform-skip.js";
import { OWN_USE_ONLY_FRIEND_STATUS } from "@baoboo/protocol";
import type { SandboxAvailability } from "../src/headless/sandbox.js";

export const ON_MAC = process.platform === "darwin";
export const macIt = it.skipIf(
  onlyOn(["darwin"], "a macOS scenario (its Linux twin runs elsewhere)"),
);
export const linuxIt = it.skipIf(notOn(["darwin"], "the Linux twin of a macOS scenario"));
export const LINUX_AVAIL: SandboxAvailability = {
  platform: "linux",
  seatbelt: false,
  bwrap: false,
};
export const TWIN_SUFFIX =
  " [Linux: another person's run is refused as own use only; nothing starts]";

export function linuxTwins(
  titles: readonly string[],
  run: () => Promise<void>,
  suffix: string = TWIN_SUFFIX,
): void {
  for (const t of titles) linuxIt(`${t}${suffix}`, run);
}
export const LEVEL_TWIN_SUFFIX =
  " [Linux: no level is offered to a friend on Linux (reason platform); answered unsupported, nothing starts]";

export function expectOwnUseRefusal(
  result: {
    outcome?: string | undefined;
    error?: string | undefined;
    status?:
      { kind?: string; reason?: string | null; detail?: string | null | undefined } | undefined;
  },
  replies: readonly unknown[] = [],
): void {
  expect(result.outcome).toBe("error");
  expect(result.status).toMatchObject({ kind: "failed", reason: "own_use_only" });
  expect(result.status?.detail).toContain(OWN_USE_ONLY_FRIEND_STATUS);
  expect(result.error).toContain(OWN_USE_ONLY_FRIEND_STATUS);
  expect(replies).toEqual([]);
}
