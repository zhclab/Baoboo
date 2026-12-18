// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, LIMITS, TimestampSchema, requestObject, responseObject } from "./common.js";
import { FileObjectSchema, IMAGE_MIMES, VIDEO_MIMES } from "./files.js";


export type AttachmentMessageType = "image" | "video" | "file";

export function messageTypeForMime(mime: string): AttachmentMessageType {
  if ((IMAGE_MIMES as readonly string[]).includes(mime)) return "image";
  if ((VIDEO_MIMES as readonly string[]).includes(mime)) return "video";
  return "file";
}

export interface PlannedSend<T> {
  type: AttachmentMessageType;
  attachments: T[];
}

export function planAttachmentSends<T extends { mime: string }>(
  attachments: readonly T[],
): PlannedSend<T>[] {
  const pictures = attachments.filter((a) => messageTypeForMime(a.mime) === "image");
  const plan: PlannedSend<T>[] = [];
  let picturesPlaced = false;
  for (const a of attachments) {
    const type = messageTypeForMime(a.mime);
    if (type !== "image") {
      plan.push({ type, attachments: [a] });
    } else if (!picturesPlaced) {
      picturesPlaced = true;
      for (let i = 0; i < pictures.length; i += LIMITS.attachments_max) {
        plan.push({ type, attachments: pictures.slice(i, i + LIMITS.attachments_max) });
      }
    }
  }
  return plan;
}


export const INLINE_AUDIO_MIMES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/opus",
  "audio/wav",
  "audio/webm",
  "audio/flac",
] as const;

const AUDIO_MIME_ALIASES: Readonly<Record<string, (typeof INLINE_AUDIO_MIMES)[number]>> = {
  "audio/mp3": "audio/mpeg",
  "audio/x-m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-flac": "audio/flac",
};

export const isInlineAudioMime = (mime: string): boolean =>
  (INLINE_AUDIO_MIMES as readonly string[]).includes(mime);

export const normalizeUploadMime = (mime: string): string => AUDIO_MIME_ALIASES[mime] ?? mime;


export const STICKER_LIMITS = { max_bytes: 8 * 1024 * 1024, max_per_person: 5000 } as const;
export const STICKER_MIMES = IMAGE_MIMES;
export const STICKER_SCHEMA = "baoboo/sticker@1";

export const StickerMetadataSchema = z.strictObject({ schema: z.literal(STICKER_SCHEMA) });

export const STICKER_ROUTES = {
  list: "/v1/stickers",
  one: "/v1/stickers/:id",
  send: "/v1/stickers/:id/send",
} as const;

export const StickerSchema = z.object({
  id: IdSchema,
  mime: z.enum(STICKER_MIMES),
  size_bytes: z.int().min(0),
  width: z.int().min(0).nullable(),
  height: z.int().min(0).nullable(),
  created_at: TimestampSchema,
  url: z.string(),
});
export type Sticker = z.infer<typeof StickerSchema>;

export const SaveStickerRequestSchema = requestObject({ file_id: IdSchema });
export const SendStickerRequestSchema = requestObject({ conversation_id: IdSchema });
export const StickerListResponseSchema = responseObject({ stickers: z.array(StickerSchema) });
export const StickerResponseSchema = responseObject({ sticker: StickerSchema });
export const SendStickerResponseSchema = responseObject({ file: FileObjectSchema });
