// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { OwnerCopyResult, OwnerCopyWait } from "../tasks/engine.js";

export const OWNER_ASK_LINE =
  "Your AI is answering from a read-only copy, so this question doesn't go into your Claude Code conversation. To add to it, type in Claude Code on your computer.";

const USUAL = "so your message takes the usual way into the conversation.";

export const OWNER_ASK_FILE_LINE =
  "Your message has a file, and read-only copies can't open files yet, so it takes the usual way into the conversation.";

const FOLDER_HOLDS: ReadonlySet<string> = new Set([
  "folder_not_listable",
  "name_not_supported",
  "project_not_readable",
  "protected_folder",
  "volume_not_measured",
  "project_gone",
  "closed_place_unchecked",
]);

const WAIT_LINES: Readonly<Record<OwnerCopyWait, string>> = {
  busy: `Your conversation is busy right now, ${USUAL}`,
  waiting_on_you: `Your conversation is waiting for you to answer something on your computer, ${USUAL}`,
  settling: `Your conversation wrote something a moment ago, ${USUAL}`,
  turn_open: `Your conversation's last reply isn't finished yet, ${USUAL}`,
  no_finished_turn: `There's no finished reply to copy from yet, ${USUAL}`,
  compacting: `Your conversation is being shortened to save space right now, ${USUAL}`,
  open_twice: `Your conversation is open in two windows, ${USUAL}`,
  state_unknown: `Baoboo can't tell what your conversation is doing right now, ${USUAL}`,
  unreadable: `Baoboo couldn't read your conversation just now, ${USUAL}`,
  format_not_measured: `Your conversation has lines Baoboo hasn't learned to read yet, ${USUAL}`,
};

export function ownerAskFallbackLine(why: string, hold?: string, wait?: OwnerCopyWait): string {
  if (why === "host") return `Read-only copies don't work with Codex yet, ${USUAL}`;
  if (why === "no_fork_point" && wait !== undefined) return WAIT_LINES[wait];
  if (why === "ask_unavailable") {
    if (hold === "platform") return `Read-only copies only work on a Mac for now, ${USUAL}`;
    if (hold === "preflight_running")
      return `Baoboo is still checking this computer for read-only copies, ${USUAL}`;
    if (hold === "version_unchecked" || hold === "host_version_unverified")
      return `Baoboo hasn't checked this Claude Code version for read-only copies yet, ${USUAL} Run \`baoboo doctor\` to see more.`;
    if (hold !== undefined && FOLDER_HOLDS.has(hold))
      return `Baoboo can't read this project's folder for a read-only copy, ${USUAL} Run \`baoboo doctor\` to see why.`;
  }
  return `A read-only copy couldn't start this time, ${USUAL} Run \`baoboo doctor\` to see why.`;
}

export type OwnerAskStep =
  | { kind: "started"; done: Promise<void> }
  | { kind: "wait" }
  | { kind: "fallback"; line: string }
  | { kind: "old_path" };

export function ownerAskStep(got: OwnerCopyResult): OwnerAskStep {
  if (got.kind === "background") return { kind: "started", done: got.done };
  if (got.why === "running") return { kind: "wait" };
  if (got.why === "not_owner") return { kind: "old_path" };
  return { kind: "fallback", line: ownerAskFallbackLine(got.why, got.hold, got.wait) };
}
