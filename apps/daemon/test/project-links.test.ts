// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PathRefused } from "../src/core/path-identity.js";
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
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-links-")));
  dirs.push(d);
  return d;
};
const outsideFile = (text: string): { file: string; same: () => void } => {
  const file = path.join(tmp(), "outside.txt");
  fs.writeFileSync(file, text);
  const ino = fs.statSync(file).ino;
  return {
    file,
    same: () => {
      expect(fs.readFileSync(file, "utf8")).toBe(text);
      expect(fs.statSync(file).ino).toBe(ino);
    },
  };
};

describe("no write through a link in the project folder", () => {
  it("the reply rules are not written through a linked settings.local.json", () => {
    const w = tmp();
    const out = outsideFile('{"permissions":{"allow":["Bash(echo:*)"]}}\n');
    fs.mkdirSync(path.join(w, ".claude"));
    fs.symlinkSync(out.file, path.join(w, CLAUDE_LOCAL_SETTINGS));
    expect(() => writeReplyRules(w, "claude-code")).toThrow(PathRefused);
    out.same();
    expect(fs.lstatSync(path.join(w, CLAUDE_LOCAL_SETTINGS)).isSymbolicLink()).toBe(true);
  });

  it("the undo of the reply rules is not written through a link put there after the share", () => {
    const w = tmp();
    const r = writeReplyRules(w, "claude-code")!;
    const settings = path.join(w, CLAUDE_LOCAL_SETTINGS);
    const keep = JSON.stringify({ permissions: { allow: ["Bash(echo:*)", ...r.rules] } });
    const out = outsideFile(keep);
    fs.rmSync(settings);
    fs.symlinkSync(out.file, settings);
    expect(() => removeReplyRules({ ...r, createdFile: false })).toThrow(PathRefused);
    out.same();
  });

  it("the reply rules are written as a new file, never into the inode another name shares", () => {
    const w = tmp();
    const settings = path.join(w, CLAUDE_LOCAL_SETTINGS);
    fs.mkdirSync(path.dirname(settings));
    fs.writeFileSync(settings, "{}\n");
    const other = path.join(tmp(), "hard.json");
    fs.linkSync(settings, other);
    const r = writeReplyRules(w, "claude-code")!;
    expect(r.rules.length).toBeGreaterThan(0);
    expect(fs.readFileSync(other, "utf8")).toBe("{}\n");
    removeReplyRules(r);
    expect(fs.readFileSync(other, "utf8")).toBe("{}\n");
  });

  it("the instruction block is not written through, nor removed through, a linked instruction file", () => {
    const w = tmp();
    const out = outsideFile("# the owner's notes elsewhere\n");
    const target = path.join(w, CLAUDE_INSTRUCTION_FILE);
    fs.symlinkSync(out.file, target);
    expect(() => writeInstructionBlock(w, CLAUDE_INSTRUCTION_FILE, "Zoe", "collaborate")).toThrow(
      PathRefused,
    );
    out.same();
    fs.rmSync(target);
    const r = writeInstructionBlock(w, CLAUDE_INSTRUCTION_FILE, "Zoe", "collaborate");
    const withBlock = outsideFile(fs.readFileSync(target, "utf8"));
    fs.rmSync(target);
    fs.symlinkSync(withBlock.file, target);
    expect(() => removeInstructionBlock({ ...r, createdFile: false })).toThrow(PathRefused);
    withBlock.same();
  });

  it("the git exclude list is not appended to through a link", () => {
    const w = tmp();
    fs.mkdirSync(path.join(w, ".git", "info"), { recursive: true });
    const out = outsideFile("# someone else's file\n");
    fs.symlinkSync(out.file, path.join(w, ".git", "info", "exclude"));
    expect(() => writeInstructionBlock(w, CLAUDE_INSTRUCTION_FILE, "Zoe", "collaborate")).toThrow(
      PathRefused,
    );
    out.same();
  });
});
