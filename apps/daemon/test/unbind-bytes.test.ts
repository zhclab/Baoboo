// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  removeInstructionBlock,
  removeReplyRules,
  restoreEffectsReport,
  writeInstructionBlock,
  writeReplyRules,
} from "../src/session-bind/effects.js";
import {
  setAfterAsideForTest,
  setBeforeCommitForTest,
  updateFile,
} from "../src/core/replace-file.js";

const dirs: string[] = [];
afterEach(() => {
  setBeforeCommitForTest(undefined);
  setAfterAsideForTest(undefined);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const scratch = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-byte-preservation-")));
  dirs.push(d);
  return d;
};
const NAME = "CLAUDE.local.md";

describe("invalid UTF-8 is never rewritten", () => {
  it("a Latin-1 CLAUDE.local.md is left byte for byte, bind and unbind, and the report says so", () => {
    const w = scratch();
    const f = path.join(w, NAME);
    const orig = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    fs.writeFileSync(f, orig);
    expect(() => writeInstructionBlock(w, NAME, "Bot", "discuss_only", "ai-1")).toThrow(/UTF-8/);
    expect(fs.readFileSync(f).equals(orig)).toBe(true);
    const rep = restoreEffectsReport(
      { restore: { instructions: { file: f, createdFile: false, holder: "ai-1" } } },
      undefined,
    );
    expect(fs.readFileSync(f).equals(orig)).toBe(true);
    expect(rep.left).toHaveLength(1);
    expect(rep.left[0]!.why).toMatch(/UTF-8/);
  });
  it("positive: a UTF-8 file with a BOM and CRLF keeps both through bind and unbind", () => {
    const w = scratch();
    const f = path.join(w, NAME);
    const orig = "﻿notes café\r\nline two\r\n";
    fs.writeFileSync(f, orig);
    const r = writeInstructionBlock(w, NAME, "Bot", "discuss_only", "ai-1");
    expect(fs.readFileSync(f, "utf8").startsWith("﻿notes café\r\n")).toBe(true);
    removeInstructionBlock(r);
    expect(fs.readFileSync(f, "utf8")).toBe(orig);
  });
});

describe("only what Baoboo wrote is deleted, under the lock", () => {
  it("a note added after the block was written keeps the file (instructions)", () => {
    const w = scratch();
    const r = writeInstructionBlock(w, NAME, "Bot", "discuss_only", "ai-1");
    expect(r.createdFile).toBe(true);
    let done = false;
    setBeforeCommitForTest((file) => {
      if (!done && file === r.file) {
        done = true;
        fs.appendFileSync(file, "\nmy own note\n");
      }
    });
    removeInstructionBlock(r);
    expect(fs.existsSync(r.file)).toBe(true);
    expect(fs.readFileSync(r.file, "utf8")).toContain("my own note");
    expect(fs.readFileSync(r.file, "utf8")).not.toContain("BAOBOO:BEGIN");
  });
  it("updateFile remove: a change between the read and the delete saves the file", () => {
    const w = scratch();
    const f = path.join(w, "x.md");
    fs.writeFileSync(f, "one\n");
    let first = true;
    const out = updateFile(f, (cur) => {
      if (first) {
        first = false;
        fs.appendFileSync(f, "owner added\n");
      }
      return cur === "one\n"
        ? { next: undefined, result: "deleted", remove: true }
        : { next: undefined, result: "kept" };
    });
    expect(out).toBe("kept");
    expect(fs.readFileSync(f, "utf8")).toBe("one\nowner added\n");
  });
  it("positive: a file Baoboo made and the owner never touched is removed", () => {
    const w = scratch();
    const r = writeInstructionBlock(w, NAME, "Bot", "discuss_only", "ai-1");
    removeInstructionBlock(r);
    expect(fs.existsSync(r.file)).toBe(false);
    expect(fs.readdirSync(w).filter((n) => n.includes("baoboo-"))).toEqual([]);
  });
  it("settings: a rule the owner added keeps the file; untouched, it is removed with its folder", () => {
    const w = scratch();
    const p = writeReplyRules(w, "claude-code", undefined)!;
    expect(p.createdFile).toBe(true);
    const doc = JSON.parse(fs.readFileSync(p.file, "utf8"));
    doc.permissions.allow.push("Bash(ls)");
    fs.writeFileSync(p.file, JSON.stringify(doc));
    removeReplyRules(p);
    expect(JSON.parse(fs.readFileSync(p.file, "utf8")).permissions.allow).toEqual(["Bash(ls)"]);
    const w2 = scratch();
    const p2 = writeReplyRules(w2, "claude-code", undefined)!;
    removeReplyRules(p2);
    expect(fs.existsSync(p2.file)).toBe(false);
  });
});

describe("a failed put-back never hides the owner's edits", () => {
  it("when a newer file took the name, the edits stay in a named file and the error says where", () => {
    const w = scratch();
    const f = path.join(w, "x.md");
    fs.writeFileSync(f, "one\n");
    setBeforeCommitForTest((file) => {
      if (file === f) fs.appendFileSync(f, "owner edit\n");
    });
    setAfterAsideForTest((file) => fs.writeFileSync(file, "a newer file\n"));
    let msg = "";
    try {
      updateFile(f, () => ({ next: undefined, result: 1, remove: true as const }));
    } catch (e) {
      msg = (e as Error).message;
    }
    const m = /saved as (\S+\.del)\./.exec(msg);
    expect(m, msg).toBeTruthy();
    expect(fs.readFileSync(m![1]!, "utf8")).toBe("one\nowner edit\n");
    expect(fs.readFileSync(f, "utf8")).toBe("a newer file\n");
  });
});
