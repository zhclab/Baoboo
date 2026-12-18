// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLAUDE_INSTRUCTION_FILE,
  CLAUDE_LOCAL_SETTINGS,
  removeInstructionBlock,
  removeReplyRules,
  writeInstructionBlock,
  writeReplyRules,
} from "../src/session-bind/effects.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-twoai-")));
  dirs.push(d);
  return d;
};

const A = "31650872";
const B = "44102291";
const read = (f: string): string => fs.readFileSync(f, "utf8");

describe("two AIs in one project folder", () => {
  it("each AI has its own instruction block; stopping one leaves the other's", () => {
    const wd = tmp();
    const ra = writeInstructionBlock(wd, CLAUDE_INSTRUCTION_FILE, "Claude", "collaborate", A);
    const rb = writeInstructionBlock(wd, CLAUDE_INSTRUCTION_FILE, "Claude 2", "collaborate", B);
    const file = path.join(wd, CLAUDE_INSTRUCTION_FILE);
    expect(read(file)).toContain(`ai=${A}`);
    expect(read(file)).toContain(`ai=${B}`);

    removeInstructionBlock(ra);
    expect(read(file)).not.toContain(`ai=${A}`);
    expect(read(file)).toContain(`ai=${B}`);

    removeInstructionBlock(rb);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("the reply rules stay until the last AI stops", () => {
    const wd = tmp();
    const home = tmp();
    const a = { home, ai: "aaaa" };
    const b = { home, ai: "bbbb" };
    const pa = writeReplyRules(wd, "claude-code", a);
    const pb = writeReplyRules(wd, "claude-code", b);
    expect(pa).toBeDefined();
    const file = path.join(wd, CLAUDE_LOCAL_SETTINGS);
    const before = read(file);
    expect(before).toContain("im_");

    removeReplyRules(pa!, a);
    expect(read(file)).toBe(before);

    removeReplyRules(pb!, b);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("an owner's own rules in the file survive the last stop", () => {
    const wd = tmp();
    const home = tmp();
    const file = path.join(wd, CLAUDE_LOCAL_SETTINGS);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ permissions: { allow: ["Bash(ls)"] } }));
    const a = { home, ai: "aaaa" };
    const b = { home, ai: "bbbb" };
    const pa = writeReplyRules(wd, "claude-code", a)!;
    const pb = writeReplyRules(wd, "claude-code", b)!;
    removeReplyRules(pb, b);
    removeReplyRules(pa, a);
    expect(JSON.parse(read(file)).permissions.allow).toEqual(["Bash(ls)"]);
  });
});

describe("a file the owner already had is never deleted, a file Baoboo made is", () => {
  const share = (wd: string, name: string, holder: string) =>
    writeInstructionBlock(wd, CLAUDE_INSTRUCTION_FILE, name, "collaborate", holder);
  const orders = [
    ["first AI stops first", [0, 1]],
    ["second AI stops first", [1, 0]],
  ] as const;

  for (const [what, content] of [
    ["an empty file", ""],
    ["a file of blank lines", "\n\n"],
  ] as const) {
    it(`one AI: ${what} of the owner's survives share and stop`, () => {
      const wd = tmp();
      const file = path.join(wd, CLAUDE_INSTRUCTION_FILE);
      fs.writeFileSync(file, content);
      removeInstructionBlock(share(wd, "Claude", A));
      expect(fs.existsSync(file)).toBe(true);
      expect(read(file).trim()).toBe("");
    });

    for (const [order, [first, second]] of orders)
      it(`two AIs, ${order}: ${what} of the owner's survives`, () => {
        const wd = tmp();
        const file = path.join(wd, CLAUDE_INSTRUCTION_FILE);
        fs.writeFileSync(file, content);
        const r = [share(wd, "Claude", A), share(wd, "Claude 2", B)];
        removeInstructionBlock(r[first]!);
        removeInstructionBlock(r[second]!);
        expect(fs.existsSync(file)).toBe(true);
        expect(read(file).trim()).toBe("");
      });
  }

  for (const [order, [first, second]] of orders)
    it(`two AIs, ${order}: a file Baoboo made goes with the last of them`, () => {
      const wd = tmp();
      const r = [share(wd, "Claude", A), share(wd, "Claude 2", B)];
      removeInstructionBlock(r[first]!);
      removeInstructionBlock(r[second]!);
      expect(fs.existsSync(path.join(wd, CLAUDE_INSTRUCTION_FILE))).toBe(false);
    });

  it("an AI writing its own block again keeps what is known about the file", () => {
    const made = tmp();
    share(made, "Claude", A);
    removeInstructionBlock(share(made, "Claude", A));
    expect(fs.existsSync(path.join(made, CLAUDE_INSTRUCTION_FILE))).toBe(false);

    const owners = tmp();
    fs.writeFileSync(path.join(owners, CLAUDE_INSTRUCTION_FILE), "");
    share(owners, "Claude", A);
    removeInstructionBlock(share(owners, "Claude", A));
    expect(read(path.join(owners, CLAUDE_INSTRUCTION_FILE))).toBe("");
  });
});
