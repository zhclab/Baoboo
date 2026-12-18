// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export type AttachmentKind = "Photo" | "Sticker" | "Voice note" | "Video" | "File";

export function attachmentKind(a: {
  mime?: string | null;
  filename?: string | null;
}): AttachmentKind {
  const mime = (a.mime ?? "").toLowerCase();
  if (mime.startsWith("image/"))
    return /^sticker\.[a-z0-9]{1,5}$/i.test(a.filename ?? "") ? "Sticker" : "Photo";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Voice note";
  return "File";
}

export type AttachmentNotOpenedReason = "chat_only" | "remote" | "own" | undefined;

export const ATTACHMENT_NOT_OPENED_LINE =
  "Not opened yet. To see it, call im_download_file with this file_id, then read the saved file. If you cannot, say plainly that you did not see it.";
export const ATTACHMENT_NOT_OPENED_REMOTE_LINE =
  "Not opened yet. To see it, call im_get_file with this file_id and open the link. If you cannot, say you did not see it.";
export const ATTACHMENT_NOT_OPENED_CHAT_ONLY_LINE =
  "Not opened. This chat is chat-only, so you cannot save or read files. Say plainly that you did not see it.";

export const ATTACHMENT_OWN_LINE = "You sent this file yourself.";

export function attachmentNotOpenedLine(reason?: AttachmentNotOpenedReason): string {
  if (reason === "own") return ATTACHMENT_OWN_LINE;
  if (reason === "chat_only") return ATTACHMENT_NOT_OPENED_CHAT_ONLY_LINE;
  return reason === "remote" ? ATTACHMENT_NOT_OPENED_REMOTE_LINE : ATTACHMENT_NOT_OPENED_LINE;
}

export const ATTACHMENT_REMOVED_LINE =
  "Removed: this file was taken down, so you cannot open it. Tell the sender so in one plain sentence.";
export const ATTACHMENT_MEDIA_LINE =
  "You cannot open audio or video. Tell the sender so in one plain sentence and ask for text or a picture.";

export function attachmentTail(
  a: { mime?: string | null; unavailable?: boolean },
  reason?: AttachmentNotOpenedReason,
): string {
  if (a.unavailable === true) return ATTACHMENT_REMOVED_LINE;
  const k = attachmentKind(a);
  if (k === "Voice note" || k === "Video") return ATTACHMENT_MEDIA_LINE;
  return attachmentNotOpenedLine(reason);
}
