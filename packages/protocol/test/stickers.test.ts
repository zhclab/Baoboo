// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  INLINE_AUDIO_MIMES,
  STICKER_LIMITS,
  STICKER_MIMES,
  StickerMetadataSchema,
  isInlineAudioMime,
  messageTypeForMime,
  normalizeUploadMime,
  planAttachmentSends,
} from "../src/index.js";
import { expectEvery } from "../../../apps/daemon/test/every.js";

describe("protocol rules", () => {
  it("takes the type from the exact lists", () => {
    expect(messageTypeForMime("image/webp")).toBe("image");
    expect(messageTypeForMime("video/quicktime")).toBe("video");
    for (const m of ["image/heic", "image/svg+xml", "video/x-msvideo", "audio/mpeg", ""])
      expect(messageTypeForMime(m)).toBe("file");
  });

  it("splits a mixed send in order and loses nothing", () => {
    const f = (name: string, mime: string) => ({ name, mime });
    const sent = [
      f("a", "image/png"),
      f("b", "application/pdf"),
      f("c", "image/gif"),
      f("d", "video/mp4"),
    ];
    const plan = planAttachmentSends(sent);
    expect(plan.map((p) => p.attachments.map((a) => a.name))).toEqual([["a", "c"], ["b"], ["d"]]);
    expect(plan.map((p) => p.type)).toEqual(["image", "file", "video"]);
    expect(planAttachmentSends([])).toEqual([]);
  });

  it("names the audio that may play, and only audio", () => {
    expectEvery(INLINE_AUDIO_MIMES, (m) => m.startsWith("audio/"), "inline audio types");
    for (const m of ["image/svg+xml", "text/html", "audio/midi", "audio/x-unknown"])
      expect(isInlineAudioMime(m)).toBe(false);
  });

  it("normalises the common other names and nothing else", () => {
    expect(normalizeUploadMime("audio/mp3")).toBe("audio/mpeg");
    expect(normalizeUploadMime("audio/x-m4a")).toBe("audio/mp4");
    expect(normalizeUploadMime("audio/x-wav")).toBe("audio/wav");
    expect(normalizeUploadMime("audio/wave")).toBe("audio/wav");
    expect(normalizeUploadMime("audio/x-flac")).toBe("audio/flac");
    expect(normalizeUploadMime("text/html")).toBe("text/html");
  });

  it("a sticker is a small picture and its metadata carries nothing else", () => {
    expect(STICKER_LIMITS).toEqual({ max_bytes: 8388608, max_per_person: 5000 });
    expect([...STICKER_MIMES]).toEqual(["image/jpeg", "image/png", "image/gif", "image/webp"]);
    expect(StickerMetadataSchema.safeParse({ schema: "baoboo/sticker@1" }).success).toBe(true);
    expect(
      StickerMetadataSchema.safeParse({ schema: "baoboo/sticker@1", url: "https://x.test" })
        .success,
    ).toBe(false);
  });
});
