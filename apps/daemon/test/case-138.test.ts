// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LEVEL_LABEL, NOTE_SANDBOX } from "../src/session-bind/grants-content.js";

const root = path.join(__dirname, "..");

describe("more jargon cases", () => {
  it("the level's name, its note and its approval card say no Sandbox", () => {
    expect(LEVEL_LABEL.sandbox).not.toMatch(/sandbox/i);
    expect(NOTE_SANDBOX).not.toMatch(/sandbox/i);
    const src = fs.readFileSync(path.join(root, "src/session-bind/grants-content.ts"), "utf8");
    expect(src).not.toMatch(/question: `[^`]*sandbox/i);
    expect(src).not.toMatch(/allow: "[^"]*sandbox/i);
  });
  it("install.sh still names the programs one can install to check a download, and the folder-of-your-own route", () => {
    const sh = fs.readFileSync(path.join(root, "packaging/install.sh"), "utf8");
    expect(sh).toContain("(sha256sum, shasum or openssl). Install one of them");
    expect(sh).toContain('npm config set prefix \\"\\$HOME/.npm-global\\"');
    expect(sh).toContain("  npm config get prefix\n  npm root -g\n");
  });
  it("the settled lifecycle line for a protected run is unchanged", () => {
    const src = fs.readFileSync(path.join(root, "src/status/lifecycle.ts"), "utf8");
    expect(src).toContain(
      'sandbox_denied: "Its app needs access that a protected run does not give."',
    );
  });
});
