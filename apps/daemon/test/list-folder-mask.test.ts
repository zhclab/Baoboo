// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { maskChatText } from "../src/api/outgoing.js";
import { listProjectFolder } from "../src/tasks/list-folder.js";

const ORDINARY = [
  "README.md",
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "token-utils.ts",
  "password-reset.ts",
  "api-key-notes.md",
  "secret-santa.txt",
  "keyboard-shortcuts.md",
  "release-2026-12-13-build-4f9a1c7e2b.tgz",
  "0123456789abcdef0123456789abcdef.png",
  "IMG_20261213_141500.jpg",
  "very-long-name-with-many-words-in-it-for-the-quarterly-planning-review.docx",
  "src",
  "docs",
  "dist",
];
let root: string;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bb-listmask-"));
  for (const n of ORDINARY) {
    if (["src", "docs", "dist"].includes(n)) fs.mkdirSync(path.join(root, n));
    else fs.writeFileSync(path.join(root, n), "x");
  }
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=x");
  fs.writeFileSync(path.join(root, "id_rsa"), "KEY");
  fs.writeFileSync(path.join(root, "server.pem"), "KEY");
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("a folder listing through the secret masker", () => {
  it("keeps every ordinary file name whole and still hides the secret paths", async () => {
    const r = await listProjectFolder(root, undefined);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = maskChatText(r.text);
    for (const n of ORDINARY) expect(out.text).toContain(n);
    expect(out.text).not.toContain("[hidden");
    expect(out.count).toBe(0);
    for (const hidden of [".env", "id_rsa", "server.pem"]) expect(out.text).not.toContain(hidden);
  });

  it("a name that looks like `token=abc` or `password: x` is left out with a line saying so; the rest stays whole", async () => {
    const odd = [
      "token=abc.txt",
      "password: x.txt",
      "api_key=1.json",
      "my token=abc.txt",
      "secret=a b.txt",
    ];
    for (const n of odd) fs.writeFileSync(path.join(root, n), "x");
    const r = await listProjectFolder(root, undefined);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = maskChatText(r.text);
    expect(out.count).toBe(0);
    expect(out.text).toBe(r.text);
    for (const n of ORDINARY) expect(out.text).toContain(n);
    for (const n of odd) expect(out.text).not.toContain(n);
    expect(out.text).toContain("Some entries are not shown");
    for (const n of odd) fs.rmSync(path.join(root, n));
  });

  it("the header counts only the entries the listing can show", async () => {
    const sub = path.join(root, "counted");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "a.txt"), "x");
    fs.writeFileSync(path.join(sub, "b.txt"), "x");
    fs.writeFileSync(path.join(sub, "token=abc.txt"), "x");
    const r = await listProjectFolder(root, "counted");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.text).toContain("2 entries, newest first.");
    expect(r.text).toContain("Some entries are not shown");
  });

  it("a folder with only ordinary names says nothing about hidden entries", async () => {
    const sub = path.join(root, "plain");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "a.txt"), "x");
    const r = await listProjectFolder(root, "plain");
    expect(r.ok && r.text).not.toContain("not shown");
  });

  it("secret-file names left out by rule are said once as 'some', never named or counted", async () => {
    fs.writeFileSync(path.join(root, "secrets.json"), "{}");
    fs.writeFileSync(path.join(root, "tokens.json"), "{}");
    const r = await listProjectFolder(root, undefined);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.text).not.toMatch(/secrets\.json|tokens\.json|\.env|id_rsa|server\.pem/);
    expect(r.text).toContain("Some entries are not shown");
    expect(maskChatText(r.text).count).toBe(0);
  });
});
