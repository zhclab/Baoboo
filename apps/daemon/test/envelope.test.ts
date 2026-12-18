// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { REPLY_FOOTER, buildEnvelope, stripInvisibles } from "../src/session-bind/envelope.js";

const base = {
  nonce: "n1",
  chatId: "0193a5c2-7b1e-7000-8000-0000000c0002",
  chatName: "Dev group",
  fromName: "Bob",
  fromBaobooId: "10306254",
  role: "friend" as const,
  mode: "collaborate" as const,
  flagged: false,
  text: "hi",
};

describe("envelope", () => {
  it("Persian ZWNJ, the emoji joiner and stay", () => {
    expect(stripInvisibles("می‌خواهم")).toContain("‌");
    expect(stripInvisibles("\u{1F468}‍\u{1F469}")).toBe("\u{1F468}‍\u{1F469}");
    expect(stripInvisibles("❤️")).toBe("❤️");
  });
  it("bidi overrides, isolates and stray joiners are still removed", () => {
    expect(stripInvisibles("a‮b⁦c⁩d")).toBe("abcd");
    expect(stripInvisibles("a‍b‌c")).toBe("abc");
  });
  it("one 2,500-character CJK line is not cut", () => {
    const line = "\u4f60".repeat(2500);
    const out = buildEnvelope({ ...base, text: line });
    expect(out).toContain(line);
  });
  it("a long text is cut on a whole character", () => {
    const out = buildEnvelope({ ...base, text: "\u{1F600}".repeat(40_000) });
    expect(out).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });
  it("footer asks for a reply in the message's language", () => {
    expect(REPLY_FOOTER).toContain("Reply in the language the message is written in.");
    expect(buildEnvelope(base)).toContain("Reply in the language the message is written in.");
  });
});
