// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { LIMITS } from "@baoboo/protocol";
import {
  SHORTENED_NOTE,
  fitAnswer,
  fitText,
  maskChatWithin,
  maskOutgoing,
} from "../src/api/outgoing.js";
import { REPLY_MASKED_NOTE, REPLY_SHORTENED_NOTE, outgoingReply } from "../src/mcp/handlers.js";
import { scanSecrets } from "../src/session-bind/secrets.js";

const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

describe("fitText keeps the head", () => {
  it("a cut whose edge scans as a secret keeps the text before it, not a bare ellipsis", () => {
    const text = `Here is the config you asked for, line by line.\npassword = "hunter2hunter2xx" and then ${"more words here ".repeat(10)}`;
    for (let max = 30; max < text.length; max += 7) {
      const out = fitText(text, max);
      expect(scanSecrets(out).hit).toBe(false);
      expect(out.length).toBeLessThanOrEqual(max + 1);
      if (max > 60) expect(out).not.toBe("…");
    }
  });
});

describe("outgoingReply cut", () => {
  it("a masked reply that grows past the limit is cut, ends with the shortened note, and the AI is told", () => {
    const max = LIMITS.content_max_codepoints;
    const text = "pw=abc123 ".repeat(Math.floor(max / 10));
    const notes: string[] = [];
    const out = outgoingReply(text, false, notes);
    expect([...out].length).toBeLessThanOrEqual(max);
    expect(out.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(out).not.toBe("…");
    expect(scanSecrets(out).hit).toBe(false);
    expect(notes).toEqual([REPLY_MASKED_NOTE, REPLY_SHORTENED_NOTE]);
  });
  it("a masked reply that fits keeps exactly the one masked note", () => {
    const notes: string[] = [];
    const out = outgoingReply(`token ${TOKEN}`, false, notes);
    expect(out).not.toContain(TOKEN);
    expect(notes).toEqual([REPLY_MASKED_NOTE]);
  });
});

describe("the client's chat masking says it cut", () => {
  it("maskChatWithin: a masked text that grows past the limit ends with the shortened note", () => {
    const max = LIMITS.content_max_codepoints;
    const text = "pw=abc123 ".repeat(Math.floor(max / 10));
    const m = maskChatWithin(text, max);
    expect(m.text.length).toBeLessThanOrEqual(max);
    expect(m.text.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(scanSecrets(m.text).hit).toBe(false);
  });
  it("maskChatWithin: a masked text that fits is unchanged by the note", () => {
    const m = maskChatWithin(`token ${TOKEN}`, LIMITS.content_max_codepoints);
    expect(m.text).not.toContain(SHORTENED_NOTE);
  });
  it("the chat route body of a client send says it too", () => {
    const max = LIMITS.content_max_codepoints;
    const body = maskOutgoing("POST", "/v1/conversations/c1/messages", {
      v: 1,
      content: "pw=abc123 ".repeat(Math.floor(max / 10)),
    }) as { content: string };
    expect(body.content.endsWith(SHORTENED_NOTE)).toBe(true);
  });
});

describe("fitAnswer never exceeds its limit", () => {
  it("a limit smaller than the note: cut within the limit, no overflow", () => {
    const out = fitAnswer("word ".repeat(40), 40);
    expect([...out].length).toBeLessThanOrEqual(40);
  });
});
