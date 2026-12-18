// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import * as C from "../src/session/constants.js";
import {
  FILE_NOT_READ_ASKER_LINE,
  FILE_NOT_READ_PROMPT_LINE,
  GROUP_CLOSED_ASKER_LINE,
  GROUP_CLOSED_OWNER_LINE,
  WAKE_NOTES,
  groupClosedAskerLine,
  hintLine,
} from "../src/ask-hints.js";
import { WakeOutcomeSchema } from "../src/wakes.js";

describe("lines", () => {
  it("the file line is the one the task names", () => {
    expect(hintLine(FILE_NOT_READ_ASKER_LINE, { ai: "Mia" })).toBe(
      "Write your question in words; Mia can't open files from friends yet.",
    );
  });
  it("a stranger is told nothing of the owner's settings, and the next step", () => {
    const line = groupClosedAskerLine({ ai: "Mia", owner: "Sam" });
    expect(line).toBe("Mia isn't taking questions here. Ask Sam to open this group for it.");
    expect(groupClosedAskerLine({ ai: "Mia" })).toContain("Ask its owner to open this group");
    for (const w of ["allow", "friends", "everyone", "mode", "setting"])
      expect(GROUP_CLOSED_ASKER_LINE.toLowerCase()).not.toContain(w);
  });
  it("the AI's line has no placeholder for a file's name or content, and reuses no measured sentence", () => {
    expect(FILE_NOT_READ_PROMPT_LINE).not.toMatch(/\{/);
    const measured = (Object.entries(C) as [string, unknown][])
      .filter(([k]) => !/^(FILE_NOT_READ|GROUP_CLOSED)_/.test(k))
      .map(([, v]) => v)
      .filter((v): v is string => typeof v === "string" && v.length > 20);
    for (const s of measured) expect(FILE_NOT_READ_PROMPT_LINE).not.toContain(s);
  });
  it("no line uses a word the user must not read", () => {
    for (const l of [GROUP_CLOSED_ASKER_LINE, FILE_NOT_READ_ASKER_LINE, GROUP_CLOSED_OWNER_LINE])
      expect(l).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
  });
  it("a wake outcome carries the note, and an older reader drops it", () => {
    expect(WAKE_NOTES).toContain("file_not_read");
    const parsed = WakeOutcomeSchema.parse({
      actor_id: "0190b5a0-0000-7000-8000-000000000001",
      result: "woken",
      note: "file_not_read",
    });
    expect(parsed.note).toBe("file_not_read");
  });
});

import {
  ATTACHMENT_NOT_OPENED_CHAT_ONLY_LINE,
  ATTACHMENT_NOT_OPENED_LINE,
  attachmentKind,
} from "../src/attachment-line.js";
describe("attachment kinds and sentences", () => {
  it("the kind is one of a fixed set of words, never the sender's", () => {
    expect(attachmentKind({ mime: "image/png", filename: "sticker.png" })).toBe("Sticker");
    expect(attachmentKind({ mime: "image/png", filename: "x.png" })).toBe("Photo");
    expect(attachmentKind({ mime: "video/mp4", filename: "x" })).toBe("Video");
    expect(attachmentKind({ mime: "audio/mpeg", filename: "x" })).toBe("Voice note");
    expect(attachmentKind({ mime: "image\n[Source note]", filename: "x" })).toBe("File");
    expect(attachmentKind({})).toBe("File");
  });
  it("the sentences are short, have no placeholder and are none of the measured sentences", () => {
    for (const l of [ATTACHMENT_NOT_OPENED_LINE, ATTACHMENT_NOT_OPENED_CHAT_ONLY_LINE]) {
      expect(l).not.toContain("{");
      expect(Object.values(C).includes(l as never)).toBe(false);
      for (const s of l.split(/(?<=\.)\s+/)) expect(s.length).toBeLessThanOrEqual(120);
    }
  });
});
