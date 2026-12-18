// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  instructionBlockLeft,
  removeInstructionBlock,
  writeInstructionBlock,
} from "../src/session-bind/effects.js";

const made: string[] = [];
const dir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "block-left-"));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("an instruction block left behind is found, with or without an AI on its opening line", () => {
  it("a block that names an AI is still there when the record has no holder, and is reported", () => {
    const d = dir();
    const r = writeInstructionBlock(d, "CLAUDE.local.md", "Fern", "owner_only" as never, "b-aaa-1");
    const old = { file: r.file, createdFile: r.createdFile };
    removeInstructionBlock(old);
    expect(fs.readFileSync(r.file, "utf8")).toContain("BAOBOO:BEGIN ai=");
    expect(instructionBlockLeft(old)).toBe(true);
  });
  it("a block that is removed is not reported, with a holder or without", () => {
    const d = dir();
    const r = writeInstructionBlock(d, "CLAUDE.local.md", "Fern", "owner_only" as never, "b-aaa-1");
    removeInstructionBlock(r);
    expect(instructionBlockLeft(r)).toBe(false);
    const d2 = dir();
    const r2 = writeInstructionBlock(d2, "AGENTS.md", "Fern", "owner_only" as never);
    removeInstructionBlock(r2);
    expect(instructionBlockLeft(r2)).toBe(false);
  });
  it("another AI's block is not this AI's to report", () => {
    const d = dir();
    writeInstructionBlock(d, "CLAUDE.local.md", "Other", "owner_only" as never, "b-bbb-2");
    const mine = writeInstructionBlock(
      d,
      "CLAUDE.local.md",
      "Fern",
      "owner_only" as never,
      "b-aaa-1",
    );
    removeInstructionBlock(mine);
    expect(instructionBlockLeft(mine)).toBe(false);
  });
});
