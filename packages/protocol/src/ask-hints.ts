// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const WAKE_NOTES = ["file_not_read"] as const;
export type WakeNote = (typeof WAKE_NOTES)[number];

export const GROUP_CLOSED_ASKER_LINE =
  "{ai} isn't taking questions here. Ask {owner} to open this group for it.";
export const GROUP_CLOSED_ASKER_LINE_NO_OWNER =
  "{ai} isn't taking questions here. Ask its owner to open this group for it.";
export const FILE_NOT_READ_ASKER_LINE =
  "Write your question in words; {ai} can't open files from friends yet.";
export const GROUP_CLOSED_OWNER_LINE =
  "{person} asked {ai} in {group}. {ai} isn't taking questions there yet. Only the Baoboo window on its computer can open this group, when it asks. This release doesn't support friends' questions in Codex.";

export const FILE_NOT_READ_PROMPT_LINE =
  "A file was sent with this question. It was not passed on to you. If the answer depends on it, say you can't read files here and ask the person to paste the text.";

export function hintLine(template: string, names: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => names[k] ?? m);
}

export function groupClosedAskerLine(names: { ai: string; owner?: string }): string {
  return names.owner
    ? hintLine(GROUP_CLOSED_ASKER_LINE, { ai: names.ai, owner: names.owner })
    : hintLine(GROUP_CLOSED_ASKER_LINE_NO_OWNER, { ai: names.ai });
}

export const ATTACHMENT_MESSAGE_TYPES: readonly string[] = ["file", "image", "video"];
