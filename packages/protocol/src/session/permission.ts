// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const KNOWN: Record<string, string> = {
  default: "In default mode, the app prompts for edits and commands that need approval.",
  plan: "In plan mode, the app reads and discusses the project so you can plan changes.",
  acceptEdits: "In accept edits mode, the app accepts file edits without asking.",
  auto: "In auto mode, the app approves most actions without asking.",
  bypassPermissions: "In bypass permissions mode, the app skips permission prompts.",
  dontAsk: "In don't ask mode, the app declines actions that would need a permission prompt.",
  "read-only":
    "This Codex conversation is read-only. This release supports your own use of this conversation.",
  "workspace-write":
    "This Codex conversation can write inside the project folder without asking. This release supports your own use of this conversation.",
  "danger-full-access":
    "This Codex conversation has full access to your AI's computer. This release supports your own use of this conversation.",
};

export const PERMISSION_MODE_UNREADABLE =
  "Baoboo couldn't read whether this conversation asks before acting. Check it in the AI's app before sharing.";

const PERMISSION_MODE_UNKNOWN =
  "Baoboo doesn't recognize what the AI's app reports about asking before acting. Check it there before sharing.";

const CODEX_MODES = new Set(["read-only", "workspace-write", "danger-full-access"]);

export function knownPermissionMode(
  host: string | null | undefined,
  mode: string | null | undefined,
): boolean {
  if (!host || !mode || !Object.hasOwn(KNOWN, mode)) return false;
  return CODEX_MODES.has(mode) === (host === "codex");
}

export function describePermissionMode(
  mode: string | null | undefined,
  host?: string | null | undefined,
): string {
  if (mode === null || mode === undefined || mode === "") return PERMISSION_MODE_UNREADABLE;
  if (host && host !== "codex" && CODEX_MODES.has(mode))
    return "Baoboo couldn't confirm this conversation's permissions. Check them in Claude Code before sharing.";
  if (!Object.hasOwn(KNOWN, mode)) return PERMISSION_MODE_UNKNOWN;
  const meaning = KNOWN[mode]!;
  const app = host === "claude-desktop" ? "Claude Desktop" : "Claude Code";
  return CODEX_MODES.has(mode)
    ? meaning
    : `${meaning} Check the current mode in ${app} before sharing.`;
}
