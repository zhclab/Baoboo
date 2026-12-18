// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { parseMarkdown, plainBlocks } from "./markdown.js";
import { withMentionNames } from "./mention-names.js";

export const PREVIEW_LABELS = {
  image: "Photo",
  video: "Video",
  file: "File",
  sticker: "Sticker",
} as const;

export interface PreviewInput {
  type: string;
  content?: string | null | undefined;
  filename?: string | null | undefined;
  mentioned?: ReadonlyArray<{ display_name: string; handle?: string | null | undefined }>;
}

export interface PreviewLabels {
  image: string;
  video: string;
  file: string;
  sticker: string;
}

const withText = (label: string, text: string | null | undefined) =>
  text ? `${label}: ${text}` : label;

export function plainLine(
  content: string | null | undefined,
  mentioned: PreviewInput["mentioned"] = [],
): string {
  return plainBlocks(withMentionNames(parseMarkdown(content ?? ""), [...mentioned])).replace(
    /\s+/g,
    (run) => (run.includes("\n") ? " " : run),
  );
}

export function messagePreview(
  m: PreviewInput,
  labels: PreviewLabels = PREVIEW_LABELS,
): string | null {
  switch (m.type) {
    case "image":
      return withText(labels.image, plainLine(m.content, m.mentioned) || null);
    case "video":
      return withText(labels.video, plainLine(m.content, m.mentioned) || null);
    case "file":
      return withText(labels.file, m.filename);
    case "meme":
      return labels.sticker;
    case "text":
      return plainLine(m.content, m.mentioned);
    default:
      return null;
  }
}
