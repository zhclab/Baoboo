// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pidFromFile } from "./pid-file.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-pidfile-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name: string, text: string): string => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, text);
  return f;
};

describe("pidFromFile", () => {
  it("reads a process id, with or without a trailing newline", () => {
    expect(pidFromFile(file("a", "4242\n"))).toBe(4242);
    expect(pidFromFile(file("b", "77"))).toBe(77);
  });

  it("refuses an empty file (the race that sent SIGTERM to group 0), 0, 1, negatives and anything else", () => {
    for (const [name, text] of <Array<[string, string]>>[
      ["empty", ""],
      ["blank", " \n"],
      ["zero", "0"],
      ["init", "1"],
      ["negative", "-5"],
      ["half", "12 3"],
      ["word", "pid"],
      ["fraction", "3.5"],
    ])
      expect(() => pidFromFile(file(name, text))).toThrow(/does not hold a process id/);
  });
});
