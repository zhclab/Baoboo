// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve(__dirname, "../packaging/install.sh");
const APP_STEP =
  "On a supported Mac, you can install the Baoboo app if it's offered. To use this installer, install Node.js 22 or newer, open a new Terminal window and run the command again.";
const NODE_PAGE = "https://nodejs.org/en/download";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function fake(bin: string, name: string, body: string): void {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function run(os_: "Darwin" | "Linux", node: string | null, npm = true) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-bin-"));
  dirs.push(bin);
  fake(bin, "uname", `echo ${os_}`);
  if (node !== null) fake(bin, "node", node === "!fail" ? "exit 1" : `echo ${node}`);
  if (npm) fake(bin, "npm", "exit 0");
  const r = spawnSync("/bin/sh", [SCRIPT], {
    env: { PATH: bin, HOME: bin, BAOBOO_DL_BASE: "https://example.invalid/dl" },
    encoding: "utf8",
  });
  return { code: r.status, err: r.stderr.trim(), out: r.stdout.trim() };
}

function plainOneSentence(text: string): void {
  expect(text.split("\n")).toHaveLength(1);
  expect(text).not.toMatch(/baoboo install:|\bnvm\b|\bfnm\b|brew|\b(bind|roster|daemon|wake)\b/i);
  expect(text).toMatch(/^[\x20-\x7e]+$/);
}

describe("install.sh: Node.js missing, too old, or fine", () => {
  it("no Node.js on a Mac: one sentence that sends you to the Baoboo app, which needs no Node.js", () => {
    const r = run("Darwin", null);
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      `This installer needs Node.js 22 or newer. Terminal couldn't find it. ${APP_STEP}`,
    );
    plainOneSentence(r.err);
  });
  it("Node.js 20 on a Mac: the same next step", () => {
    const r = run("Darwin", "20.11.1");
    expect(r.code).toBe(1);
    expect(r.err).toContain("The Node.js Terminal found is older.");
    expect(r.err).toContain(APP_STEP);
    plainOneSentence(r.err);
  });
  it("no Node.js on Linux: the official download page, then run the command again", () => {
    const r = run("Linux", null);
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      `This installer needs Node.js 22 or newer. Terminal couldn't find it. Install Node.js from ${NODE_PAGE}, then open a new terminal and run this command again.`,
    );
    plainOneSentence(r.err);
  });
  it("Node.js 18 on Linux: too old, with the download page", () => {
    const r = run("Linux", "18.19.0");
    expect(r.code).toBe(1);
    expect(r.err).toContain("The Node.js Terminal found is older.");
    expect(r.err).toContain(NODE_PAGE);
    plainOneSentence(r.err);
  });
  it("a Node.js whose version can't be read (garbage, empty, or node fails) is never called older", () => {
    for (const v of ["garbage", "", "!fail", "v22.1.0"]) {
      const linux = run("Linux", v);
      expect(linux.code, v).toBe(1);
      expect(linux.err, v).not.toContain("older");
      expect(linux.err, v).toBe(
        `This installer needs Node.js 22 or newer. Terminal found Node.js but couldn't read its version. Install Node.js from ${NODE_PAGE}, then open a new terminal and run this command again.`,
      );
      plainOneSentence(linux.err);
      const mac = run("Darwin", v);
      expect(mac.code, v).toBe(1);
      expect(mac.err, v).toBe(
        `This installer needs Node.js 22 or newer. Terminal found Node.js but couldn't read its version. ${APP_STEP}`,
      );
      plainOneSentence(mac.err);
    }
  });
  it("Node.js 22 without npm: says Node.js is missing a part and where to get it", () => {
    const r = run("Linux", "22.0.0", false);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Your Node.js is missing a part this command needs");
    expect(r.err).toContain(NODE_PAGE);
    plainOneSentence(r.err);
  });
  it("Node.js 22 and 24 pass the check (this unreleased copy then stops at its missing release key, before any download)", () => {
    for (const v of ["22.0.0", "24.3.1"]) {
      const r = run("Darwin", v);
      expect(r.err).not.toMatch(/Node\.js 22 or newer/);
      expect(r.err).toContain("carries no release key");
      expect(r.code).toBe(1);
    }
  });
});

describe("install.ps1: a Node.js version it can't read is not called too old", () => {
  it("says it could not read the version before any too-old verdict, and the verdict needs a read version", () => {
    const ps = fs.readFileSync(path.resolve(__dirname, "../packaging/install.ps1"), "utf8");
    const unread = ps.indexOf("could not read the version of the Node.js on this computer");
    const old = ps.indexOf("is too old. Baoboo needs Node.js 22 or newer");
    expect(unread).toBeGreaterThan(0);
    expect(old).toBeGreaterThan(unread);
    expect(ps).not.toContain("$NodeMajor = 0");
    expect(ps).toContain("$NodeMajor = [int]$Matches[1]");
  });
});
