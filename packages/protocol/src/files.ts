// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { sameJoiningScript } from "./invisible.js";
import { visibleTextSchema } from "./names.js";
import {
  IdSchema,
  LIMITS,
  Sha256HexSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "./common.js";

export const IMAGE_MIMES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
export const VIDEO_MIMES = ["video/mp4", "video/webm", "video/quicktime"] as const;

export const AttachmentSchema = z.object({
  file_id: IdSchema,
  filename: z.string(),
  mime: z.string(),
  size_bytes: z.int().min(0),
  sha256: Sha256HexSchema.nullable(),
  width: z.int().min(0).nullable(),
  height: z.int().min(0).nullable(),
  duration_ms: z.int().min(0).nullable(),
  has_thumb: z.boolean(),
  unavailable: z.boolean().optional(),
  taken_down: z.boolean().optional(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const FileObjectSchema = AttachmentSchema.extend({
  status: tolerantEnum(["uploading", "ready"]),
  note: z.string().optional(),
});
export type FileObject = z.infer<typeof FileObjectSchema>;


const ThumbSpecSchema = z.object({
  mime: z.string(),
  size_bytes: z.int().min(1),
});

export const CreateUploadRequestSchema = requestObject({
  conversation_id: IdSchema,
  filename: visibleTextSchema({ min: 1 }),
  mime: z.string().min(1),
  size_bytes: z.int().min(0).max(LIMITS.file_max_bytes),
  sha256: Sha256HexSchema.optional(),
  thumb: ThumbSpecSchema.optional(),
  width: z.int().min(0).max(100_000).nullable().optional(),
  height: z.int().min(0).max(100_000).nullable().optional(),
  duration_ms: z.int().min(0).max(2_147_483_647).nullable().optional(),
});
export type CreateUploadRequest = z.infer<typeof CreateUploadRequestSchema>;

export const PresignedPutSchema = z.object({
  method: z.literal("PUT"),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()),
  expires_at: TimestampSchema,
});

export const UploadPartSchema = z.object({
  part_number: z.int().min(1),
  url: z.string().min(1),
});

const uploadBase = {
  upload_id: IdSchema,
  file_id: IdSchema,
  thumb_put: PresignedPutSchema.optional(),
};

export const CreateUploadResponseSchema = z.discriminatedUnion("mode", [
  responseObject({ ...uploadBase, mode: z.literal("single"), put: PresignedPutSchema }),
  responseObject({
    ...uploadBase,
    mode: z.literal("multipart"),
    part_size: z.int().min(1),
    parts: z.array(UploadPartSchema),
  }),
]);
export type CreateUploadResponse = z.infer<typeof CreateUploadResponseSchema>;

export const UploadPartsRequestSchema = requestObject({
  part_numbers: z.array(z.int().min(1)).min(1),
});
export const UploadPartsResponseSchema = responseObject({ parts: z.array(UploadPartSchema) });

export const CompleteUploadRequestSchema = requestObject({
  parts: z.array(z.object({ part_number: z.int().min(1), etag: z.string().min(1) })).optional(),
});
export const CompleteUploadResponseSchema = responseObject({ file: FileObjectSchema });
export const CancelUploadResponseSchema = responseObject({ released: z.boolean() });

export const AbortUploadRequestSchema = requestObject({});
export const AbortUploadResponseSchema = responseObject({});

export const FileContentQuerySchema = z.object({
  thumb: z.enum(["1"]).optional(),
  download: z.enum(["1"]).optional(),
});

const PICTURE_END = "(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}\\ufe0f)";
const PICTURE_START = "(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}\\ufe0f)";
const NAME_CHARS_OUT = new RegExp(
  `(?<=${PICTURE_END})(\\u200d)(?=${PICTURE_START})|` +
    "[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]",
  "gu",
);

export function stripUnsafeNameChars(input: string): string {
  return input.replace(NAME_CHARS_OUT, (m, keep: string | undefined, at: number) => {
    if (keep) return keep;
    if (m === "\u200c" || m === "\u200d") {
      const before = /(.)$/su.exec(input.slice(0, at))?.[1] ?? "";
      const after = /^(.)/su.exec(input.slice(at + 1))?.[1] ?? "";
      if (sameJoiningScript(before, after)) return m;
    }
    return "";
  });
}
