// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { messagePreview, PREVIEW_LABELS } from "../src/message-preview.js";

const people = [{ display_name: "Zoe", handle: "31650872" }];

describe("messagePreview", () => {
  it("strips Markdown signs and joins lines", () => {
    expect(messagePreview({ type: "text", content: "**Done** with `x`\n\n- one" })).toBe(
      "Done with x • one",
    );
  });
  it("reads a mention as the person's name, even when typed as the Baoboo ID", () => {
    expect(messagePreview({ type: "text", content: "hi @3165 0872", mentioned: people })).toBe(
      "hi @Zoe",
    );
  });
  it("names the kind when there is no caption", () => {
    expect(messagePreview({ type: "image", content: "" })).toBe("Photo");
    expect(messagePreview({ type: "video", content: null })).toBe("Video");
    expect(messagePreview({ type: "file", filename: null })).toBe("File");
    expect(messagePreview({ type: "meme" })).toBe(PREVIEW_LABELS.sticker);
    expect(PREVIEW_LABELS.sticker).toBe("Sticker");
  });
  it("puts the caption or file name after the label", () => {
    expect(messagePreview({ type: "image", content: "**sunset**" })).toBe("Photo: sunset");
    expect(messagePreview({ type: "file", filename: "plan.pdf" })).toBe("File: plan.pdf");
  });
  it("leaves cards and system messages to the caller", () => {
    expect(messagePreview({ type: "card", content: "x" })).toBeNull();
    expect(messagePreview({ type: "system", content: "x" })).toBeNull();
  });
});
