// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { maskChatText, maskChatWithin, maskOutgoing, realPathAfter } from "../src/api/outgoing.js";
import { outgoingReply, REPLY_MASKED_NOTE } from "../src/mcp/handlers.js";
import { scanSecrets } from "../src/session-bind/secrets.js";
import { maskSecrets } from "../src/tasks/secret-mask.js";

const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const PW = "Xk9mP2vL7qR4nT8wZ3";
const C1 = "0193a5c2-7b1e-7000-8000-0000000c0001";
const MISSING = "wrote /Users/example/fixtures/session-x7Kq9mZ2vL4pR8tWq3jH6/missing/allowed.txt";
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mask-chat-")));
const DIR = path.join(ROOT, "fixture-run", "files", "session-x7Kq9mZ2vL4pR8tWq3jH6");
fs.mkdirSync(DIR, { recursive: true });
const FILE = path.join(DIR, "allowed.txt");
fs.writeFileSync(FILE, "hello");
const WROTE = `wrote ${FILE}`;
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const SLASH_SECRETS = [
  "export AWS_SECRET_ACCESS_KEY=/k3jH8sL2mQ9vX4tR7wZ1pN6bC5dF0gYeU2iO8a",
  "API key = /a8F3kL9qZ2xW7vB4nM6tR1yU5cD0sGhJ",
  "my db password is /Xk9mQ2vL7pR4tZ8wN3sJ6",
  "the secret token: ~/Qx7Lm2Xk9vP4tR8wN3sJ6bC5",
];
const chain = (n: number): string => {
  let t = "end of chain";
  for (let i = n; i >= 1; i--) t = `MENTION ${i % 2 ? "73019284" : "48213957"} ${t}`;
  return t;
};
const SEED =
  "legal winner thank year wave sausage worth useful legal winner thank yellow abandon ability able about above absent";

const sent = (content: string) =>
  (
    maskOutgoing("POST", `/v1/conversations/${C1}/messages`, { v: 1, type: "text", content }) as {
      content: string;
    }
  ).content;

describe("chat text masked, ordinary chat unchanged", () => {
  it("the controls: the scanner flags both ordinary texts, and plain masking changed them", () => {
    expect(scanSecrets(WROTE).kinds).toEqual(["keyword_near_high_entropy"]);
    expect(maskSecrets(WROTE).text).not.toBe(WROTE);
    expect(scanSecrets(chain(40)).kinds).toEqual(["seed_phrase"]);
    expect(maskSecrets(chain(40)).text).not.toBe(chain(40));
  });

  it("e2e e-permissions: an AI saying which file it wrote (a real path only the heuristic flags) is sent as written", () => {
    expect(maskChatText(WROTE).count).toBe(0);
    expect(sent(WROTE)).toBe(WROTE);
    const notes: string[] = [];
    expect(outgoingReply(WROTE, false, notes)).toBe(WROTE);
    expect(notes).toEqual([]);
    expect(sent(`saved ${FILE} and the folder ${DIR}/`)).toBe(
      `saved ${FILE} and the folder ${DIR}/`,
    );
  });

  it("a value after a key name that starts with / or ~/ is masked", () => {
    for (const c of SLASH_SECRETS) {
      const value = c.slice(c.search(/[~/]/));
      expect(scanSecrets(c).hit, c).toBe(true);
      expect(maskSecrets(c).text, c).not.toContain(value.slice(2));
      const out = sent(c);
      expect(out, c).not.toContain(value.slice(2));
      expect(scanSecrets(out).hit, c).toBe(false);
      const notes: string[] = [];
      expect(outgoingReply(c, false, notes), c).not.toContain(value.slice(2));
      expect(notes).toEqual([REPLY_MASKED_NOTE]);
    }
  });

  it("only a real path is set aside: one that does not exist here, a one-part one, or one after a key name is masked", () => {
    expect(sent(MISSING)).not.toBe(MISSING);
    const asValue = `the password is ${FILE}`;
    expect(scanSecrets(asValue).hit).toBe(true);
    expect(sent(asValue)).not.toBe(asValue);
    expect(realPathAfter("wrote ", FILE)).toBe(true);
    expect(realPathAfter("wrote ", `${FILE}.`)).toBe(true);
    expect(fs.existsSync("/tmp")).toBe(true);
    expect(realPathAfter("wrote ", "/tmp")).toBe(false);
    expect(realPathAfter("wrote ", `${FILE}-gone`)).toBe(false);
    expect(realPathAfter("the password is ", FILE)).toBe(false);
    expect(realPathAfter("wrote ", `.${FILE}`)).toBe(false);
    expect(sent("token: /x7Kq9mZ2vL4pR8tWq3jH6")).not.toContain("x7Kq9mZ2vL4pR8tWq3jH6");
  });

  it("e2e w2-relay-unbound: an AI relay chain (one seed word said again and again with IDs) is sent as written", () => {
    for (const n of [12, 30, 40]) {
      expect(sent(chain(n))).toBe(chain(n));
      expect(outgoingReply(chain(n), false, [])).toBe(chain(n));
    }
  });

  it("still masked: a token in a path, a key assignment, a token near a path, a real seed phrase, a password in a URL", () => {
    const cases = [
      `wrote /tmp/${TOKEN}/a.txt`,
      `DB_PASSWORD=${PW} in /etc/app/conf`,
      `the token is ${TOKEN}, see /Users/example/fixtures/notes.txt`,
      `my password is ${PW}`,
      `https://example.com/login?password=${PW}`,
      `https://user:${PW}@example.com/repo`,
      `the key is ${PW} (in ./secrets/a9B3c7D1e5F2/key.txt)`,
    ];
    for (const c of cases) {
      const out = sent(c);
      expect(out, c).not.toContain(TOKEN);
      expect(out, c).not.toContain(PW);
      expect(scanSecrets(out).hit, c).toBe(false);
      const notes: string[] = [];
      expect(outgoingReply(c, false, notes)).not.toContain(PW);
      expect(notes).toEqual([REPLY_MASKED_NOTE]);
    }
    const seed = sent(SEED);
    expect(seed).not.toContain("sausage");
    expect(scanSecrets(seed).hit).toBe(false);
  });

  it("a relay chain that also carries a secret: masked", () => {
    const out = sent(`${chain(30)} and ${TOKEN}`);
    expect(out).not.toContain(TOKEN);
  });

  it("within the message limit once masked; the owner's own text as written", () => {
    const max = 40;
    const m = maskChatWithin(`pw=abc123 and so on and so on, a long line`, max);
    expect([...m.text].length).toBeLessThanOrEqual(max);
    expect(m.text).not.toContain("abc123");
    expect(outgoingReply(`token ${TOKEN}`, true, [])).toBe(`token ${TOKEN}`);
  });
});
