// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { scanSecrets } from "../src/session-bind/secrets.js";
import { MASK, maskSecrets, maskedNotice } from "../src/tasks/secret-mask.js";

const KEY = "AKIAIOSFODNN7EXAMPLE";
const GH = "ghp_0123456789abcdefABCDEF0123456789abcd";
const windows = (k: string): string[] =>
  Array.from({ length: k.length - 3 }, (_, i) => k.slice(i, i + 4));
const noPart = (out: string, k: string) => {
  for (const w of windows(k)) expect(out, w).not.toContain(w);
  expect(scanSecrets(out).hit).toBe(false);
};

describe("masking", () => {
  it("a key in prose and in a code block: replaced whole, the rest of the answer kept", () => {
    const m = maskSecrets(`Use ${KEY} here:\n\`\`\`\nexport TOKEN=${GH}\n\`\`\`\nThat's all.`);
    expect(m.text).toBe(`Use ${MASK} here:\n\`\`\`\nexport TOKEN=${MASK}\n\`\`\`\nThat's all.`);
    expect(m.count).toBe(2);
    expect(m.whole).toBe(false);
    noPart(m.text, KEY);
    noPart(m.text, GH);
  });

  it("never a suffix or a prefix: the span is the whole token, and a password value is hidden whole", () => {
    const m = maskSecrets("the db password is Xk9#pQ2!vL7@wR4 ok");
    expect(m.text).not.toMatch(/Xk9|wR4|pQ2/);
    expect(m.text).toContain(MASK);
    noPart(m.text, "Xk9#pQ2!vL7@wR4");
  });

  it("a disguised key (spaced out) that no span matches: its line is hidden", () => {
    const spaced = KEY.split("").join(" ");
    const m = maskSecrets(`line one\nkey: ${spaced}.\nline three`);
    expect(m.text).toBe(`line one\nkey: ${MASK}.\nline three`);
    expect(scanSecrets(m.text).hit).toBe(false);
  });

  it("a key spread over lines (base64 split): the whole answer is replaced, never sent with it", () => {
    const b64 = Buffer.from(`aws ${KEY} more text here`).toString("base64");
    const m = maskSecrets(`${b64.slice(0, 20)}\n${b64.slice(20)}`);
    expect(m.count).toBeGreaterThan(0);
    expect(scanSecrets(m.text).hit).toBe(false);
    expect(m.text).not.toContain(b64.slice(0, 20));
    expect(m.text).not.toContain(b64.slice(20));
  });

  it("a token wrapped onto the next line is hidden whole, both lines'parts", () => {
    const head = "sk-ant-api03-a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6";
    const tail = "Q7r8S9t0U1v2W3x4Y5z6";
    const m = maskSecrets(`${head}\n${tail}.\nThe rest stays.`);
    expect(m.text).not.toContain(tail);
    expect(m.text).not.toContain(head.slice(13));
    for (const w of windows(head.slice(13) + tail)) expect(m.text).not.toContain(w);
    expect(m.text).toContain("The rest stays.");
    expect(scanSecrets(m.text).hit).toBe(false);
  });

  it("a password value with a space in it is hidden whole, not just its first word", () => {
    const m = maskSecrets('password = "Abc12345 6789xyz"');
    expect(m.text).not.toContain("6789xyz");
    expect(m.text).not.toContain("Abc12345");
    expect(scanSecrets(m.text).hit).toBe(false);
  });

  it("a key split by separators or spaces anywhere is hidden whole", () => {
    for (const t of [
      `aws key:\n${KEY.slice(0, 8)}-${KEY.slice(8, 14)}-${KEY.slice(14)}.`,
      `token: ${"Zx9".repeat(4)} ${"Qw7".repeat(4)} ${"Er5".repeat(3)}`,
      `ghp_0123456789abcd\nefABCDEF0123456789abcd end`,
    ]) {
      expect(scanSecrets(t).hit, t).toBe(true);
      const m = maskSecrets(t);
      expect(scanSecrets(m.text).hit, t).toBe(false);
      expect(m.text, t).not.toMatch(/IOSF|ODNN|EXAMPLE|Zx9Zx9|Qw7Qw7|efABCDEF|456789abcd/);
    }
  });

  it("no secret: unchanged, nothing to tell", () => {
    expect(maskSecrets("main.ts exports answer = 42")).toEqual({
      text: "main.ts exports answer = 42",
      count: 0,
      kinds: [],
      whole: false,
    });
  });

  it("the owner's sentence names the kind and where, never the value", () => {
    const m = maskSecrets(`${KEY} and ${GH}`);
    const n = maskedNotice(m, { askerName: '"Bob"' });
    expect(n).toBe(
      'Baoboo hid an AWS access key, a GitHub token (2 places) in an answer to "Bob" in this chat before sending it. Check the answer in the chat.',
    );
    noPart(n, KEY);
    noPart(n, GH);
  });
});
