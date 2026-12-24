// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
const RANK: Record<string, number> = {
  plan: 0,
  default: 1,
  dontAsk: 1,
  acceptEdits: 2,
  auto: 3,
  bypassPermissions: 4,
};

export function modeRank(mode: string | null | undefined): number | undefined {
  return mode && Object.hasOwn(RANK, mode) ? RANK[mode] : undefined;
}

export function effectiveSnapshot(snapshot: string | null | undefined): string {
  return snapshot && modeRank(snapshot) !== undefined ? snapshot : "default";
}

export const MODE_UNREAD_STEP =
  "Send any normal message in the conversation (not one that starts with !), then run baoboo share again.";

export const MODE_UNREAD_WAITING =
  "A message is waiting: Baoboo can't see what your shared conversation may do. Send any normal message there.";

export function isLooser(
  now: string | null | undefined,
  snapshot: string | null | undefined,
): boolean {
  const a = modeRank(now);
  return a !== undefined && a > (modeRank(effectiveSnapshot(snapshot)) as number);
}

export function isUnknownMode(mode: string | null | undefined): boolean {
  return !["plan", "default", "dontAsk", "acceptEdits", "auto", "bypassPermissions"].includes(
    mode ?? "",
  );
}

export function modeName(mode: string | null | undefined): string {
  switch (mode) {
    case "plan":
      return "plan only";
    case "default":
      return "ask first";
    case "dontAsk":
      return "don't ask";
    case "acceptEdits":
      return "accept edits";
    case "auto":
      return "auto mode";
    case "bypassPermissions":
      return "skip all prompts";
    default:
      return "a setting Baoboo can't read";
  }
}

export function describeMode(mode: string | null | undefined): string {
  switch (mode) {
    case "plan":
      return "Plan mode: the conversation only plans and does not change files or run commands.";
    case "default":
      return "Saved setting: asks before file changes and commands. Each request still follows Baoboo's access and run limits.";
    case "dontAsk":
      return "Does not ask: anything not already allowed is refused.";
    case "acceptEdits":
      return "Saved setting: accepts file edits automatically. Each request still follows Baoboo's access and run limits.";
    case "auto":
      return "Saved setting: Auto mode, which approves most actions on its own. Each request still follows Baoboo's access and run limits.";
    case "bypassPermissions":
      return "Saved setting: skips permission prompts. Each request still follows Baoboo's access and run limits.";
    default:
      return "Baoboo doesn't know this mode yet, so it can't say what this conversation may do. To get the newest Baoboo, run:\n  baoboo update";
  }
}

export function isNamedUnknownMode(mode: string | null | undefined): boolean {
  return typeof mode === "string" && mode !== "" && modeRank(mode) === undefined;
}
