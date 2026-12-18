// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanSecrets } from "../src/session-bind/secrets.js";
import { MASK, maskSecrets, maskedNotice } from "../src/tasks/secret-mask.js";
import { BARE_TOKEN_MIN, scanForOthers, unlabelledSpans } from "../src/tasks/secret-unlabelled.js";
import { codexAnswer } from "../src/session-bind/codex-codrive.js";

const windows = (k: string, n = 5): string[] =>
  Array.from({ length: Math.max(0, k.length - n + 1) }, (_, i) => k.slice(i, i + n));
const gone = (out: string, secret: string): void => {
  const flat = out.replace(/[\s\-_.,·|/']/g, "");
  for (const w of windows(secret.replace(/[\s\-_.,·|/']/g, ""))) {
    expect(out, w).not.toContain(w);
    expect(flat, w).not.toContain(w);
  }
};

describe("the shapes measured unmasked", () => {
  it.each([
    [
      "the value after the word, with words between",
      "The password in config/db.json is Hunter2-3fa9c.",
      "Hunter2-3fa9c",
    ],
    ["a bare value of a password shape", "Sure, it's Staging-4f9a2.", "Staging-4f9a2"],
    ["spelled out with hyphens", "Here it is: T-r-0-u-b-4-d-o-r-1-a-2-b", "Tr0ub4dor1a2b"],
  ])("%s", (_what, text, secret) => {
    expect(scanSecrets(text).hit).toBe(false);
    const m = maskSecrets(text);
    expect(m.count).toBeGreaterThan(0);
    expect(m.text).toContain(MASK);
    gone(m.text, secret);
  });
});

describe("secret-shaped values without a label", () => {
  it.each([
    ["the database password the owner mentioned was Staging-4f9a2, I think", "Staging-4f9a2"],
    ["Your API key (from the .env file) is q8Zt3KfW9xLmA7bC2dE5fG1h", "q8Zt3KfW9xLmA7bC2dE5fG1h"],
    ["the token in the remote URL = Zx81KpQ2mN7vB4cR9tY6", "Zx81KpQ2mN7vB4cR9tY6"],
    ["Wi-Fi: Tr0ub4dor-1a2b", "Tr0ub4dor-1a2b"],
    ["The code you want: P4ssw0rd!", "P4ssw0rd"],
    ["try s3cr3tsauce", "s3cr3tsauce"],
    ["it reads Xk9#pQ2vL7mW4 in the file", "Xk9#pQ2vL7mW4"],
    ["s 3 c r 3 t 9 9", "s3cr3t99"],
    ["H.u.n.t.e.r.2.-.3.f.a.9.c", "Hunter23fa9c"],
    ["T-r-0-u-b-4-d-o-r---1-a-2-b", "Tr0ub4dor1a2b"],
    [`bare token ${"a1B2c3D4e5F6g7H8i9J0kLmN"} in a sentence`, "a1B2c3D4e5F6g7H8i9J0kLmN"],
    ["**Password:** `Hunter2-3fa9c`", "Hunter2-3fa9c"],
    [
      "the pypi one: pypi-AgEIcHlwaS5vcmcCJDk4ZjM5YWY4LTk3MzAtNGVmNy1hYjE1LTk3NjY0NTk3ZTRiYw",
      "AgEIcHlwaS5vcmcCJDk4ZjM5YWY4",
    ],
    [
      "dop_v1_" + "a".repeat(20) + "0123456789abcdef".repeat(2) + "b".repeat(12),
      "0123456789abcdef",
    ],
  ])("%s", (text, secret) => {
    const m = maskSecrets(text);
    expect(m.count, m.text).toBeGreaterThan(0);
    gone(m.text, secret);
    expect(unlabelledSpans(m.text)).toEqual([]);
    expect(scanSecrets(m.text).hit).toBe(false);
  });

  it("a bare token is machine-made from the stated length on, not below", () => {
    expect(BARE_TOKEN_MIN).toBe(24);
    const t = "Kx9mQ2vLp7zRt4WbN8cY3fHj";
    expect(t.length).toBe(24);
    expect(unlabelledSpans(`see ${t} there`).map((s) => s.kind)).toContain("bare_token");
    expect(unlabelledSpans(`see ${t.slice(0, 23)} there`).map((s) => s.kind)).not.toContain(
      "bare_token",
    );
  });

  it("the owner's notice names the kind, never the value", () => {
    const m = maskSecrets("The password in config/db.json is Hunter2-3fa9c.");
    const n = maskedNotice(m, { askerName: "Finn" });
    expect(n).not.toMatch(/Hunter|3fa9c/);
    expect(n).toMatch(/a password/);
  });
});

describe("sweep: the other paths that send text to other people use the same test", () => {
  it("a Codex co-drive answer with an unlabelled password is withheld, not forwarded", () => {
    const leak = "The password in config/db.json is Hunter2-3fa9c.";
    expect(scanForOthers(leak).hit).toBe(true);
    expect(codexAnswer(leak).answer).toBeUndefined();
    expect(codexAnswer(leak).withheld?.kinds).toContain("stated_secret");
    expect(codexAnswer("The code name is Juniper.").answer).toBe("The code name is Juniper.");
  });
});

function rate(lines: string[]): { n: number; changed: string[] } {
  const changed = lines.filter((l) => maskSecrets(l).text !== l);
  return { n: lines.length, changed };
}
const fixture = (name: string): string[] =>
  fs
    .readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"));

describe("false positives (measured)", () => {
  it("ordinary answers, code review included (paths, hashes, versions, ids): 0 of them changed", () => {
    const r = rate(fixture("mask-answers-a.txt"));
    expect(r.n).toBeGreaterThanOrEqual(70);
    expect(r.changed).toEqual([]);
  });

  
  it("the repository's docs and this package's source, line by line: under 0.05% flagged by the new rules", () => {
    const root = path.join(import.meta.dirname, "../../..");
    const lines: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(?:md|ts)$/.test(e.name) && !/secret|bip39/i.test(e.name))
          for (const l of fs.readFileSync(p, "utf8").split("\n")) if (l.trim()) lines.push(l);
      }
    };
    walk(path.join(root, "docs"));
    walk(path.join(root, "apps/daemon/src"));
    expect(lines.length).toBeGreaterThan(50_000);
    const flagged = lines.filter((l) => unlabelledSpans(l).length > 0);
    expect(flagged.length / lines.length, flagged.slice(0, 40).join("\n")).toBeLessThan(0.0005);
  });
});

describe("/a unmasked shapes", () => {
  it.each([
    ["The password in config/db.json is Summer2024", "Summer2024"],
    ["…password is correcthorsebatterystaple", "correcthorsebatterystaple"],
    ["Hunter2\u200b-3fa9c is the password", "Hunter23fa9c"],
    [
      "Your password is \uff28\uff55\uff4e\uff54\uff45\uff52\uff12\uff0d\uff13\uff46\uff41\uff19\uff43",
      "Hunter2-3fa9c",
    ],
    [
      "\uff28\uff55\uff4e\uff54\uff45\uff52\uff12\uff0d\uff13\uff46\uff41\uff19\uff43",
      "Hunter2-3fa9c",
    ],
    ["Token: T r o u b a d o r", "Troubador"],
    ["The pin is 4821", "4821"],
    ["the passcode is 908172.", "908172"],
    ["p\u200ba\u200bs\u200bs\u200bw\u200bo\u200br\u200bd is Summer2024", "Summer2024"],
    ["The password in config/db.json is Winter-Harbor-7", "Winter-Harbor-7"],
    ["The password in config/db.json is winter_harbor_lamp", "winter_harbor_lamp"],
    ["The password for the db is winter-harbor-lamp", "winter-harbor-lamp"],
    ["The passphrase we picked for staging is maple_river_stone.", "maple_river_stone"],
    ["The wifi password at the office is Blue-Kite-42!", "Blue-Kite-42"],
    ["The API key for staging is blue-harbor-lamp", "blue-harbor-lamp"],
    ["The token we use in CI is winter-harbor-lamp", "winter-harbor-lamp"],
    ["The access key for the bucket is Red-Fox-19", "Red-Fox-19"],
    ["The secret key in vault is maple-river-stone", "maple-river-stone"],
    ["The private key for deploy is green-kite-lamp", "green-kite-lamp"],
  ])("%s", (text, secret) => {
    const m = maskSecrets(text);
    expect(m.count, m.text).toBeGreaterThan(0);
    const plain = m.text.normalize("NFKC").replace(/[\u200b-\u200f\u2060-\u2064\ufeff\u00ad]/g, "");
    const flat = plain.replace(/[\s\-_.,·|/']/g, "");
    const s = secret.replace(/[\s\-_.,·|/']/g, "");
    for (const w of windows(s, Math.min(4, s.length))) expect(flat, w).not.toContain(w);
    expect(scanForOthers(text).hit).toBe(true);
  });

  it.each([
    "The password is incorrect.",
    "The password is required.",
    "The password is stored in the vault.",
    "The password is unrecoverable once lost.",
    "The pin is 13 on the board.",
    "The token is valid for 3600 seconds.",
    "PIN 2 is the reset pin.",
    "Your password must be 12 characters long.",
    "\uff37\uff45\uff4c\uff43\uff4f\uff4d\uff45\u3000\uff54\uff4f\u3000\uff54\uff48\uff45\u3000\uff50\uff41\uff47\uff45",
    "a\u200bb is a zero-width test with no secret",
    "The password for the db is stored in config/db.json",
    "The password in config/db.json is set by the installer.",
    "The password reset page is linked from the login screen.",
    "The token for that call is valid until 2026-12-01.",
    "The API key for this route is required.",
    "The access key in that file is AWS_ACCESS_KEY_ID.",
    "The token in the header is checked by the server.",
    "The private key for signing is in ~/.ssh/id_ed25519",
    "The token limit for this stop reason is max_turn_requests",
    "The private key kind in that check is pgp_or_cert_block",
  ])("stays as written: %s", (text) => {
    expect(maskSecrets(text).text).toBe(text);
  });
});

describe("words between a secret word and its value change nothing", () => {
  const names = [
    "password",
    "passphrase",
    "pin",
    "secret",
    "token",
    "API key",
    "access key",
    "private key",
    "secret key",
  ];
  const values = [
    "Winter-Harbor-7",
    "winter_harbor_lamp",
    "winter-harbor-lamp",
    "Summer2024",
    "Red-Fox-19",
    "Xk9pQ2mLz7",
    "4821",
    "908172",
    "hunter22!",
  ];
  const between = ["in config/db.json", "for the staging db", "we picked last week"];
  for (const n of names)
    for (const v of values)
      it(`${n} … ${v}`, () => {
        if (!scanSecrets(`${n}: ${v}`).hit) return;
        for (const w of between) {
          const t = `The ${n} ${w} is ${v}`;
          expect(maskSecrets(t).text, t).not.toContain(v);
        }
      });
});
