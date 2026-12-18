// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pidFromFile } from "./pid-file.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const files = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((d) =>
      d.isDirectory()
        ? files(path.join(dir, d.name))
        : /\.(ts|mjs)$/.test(d.name)
          ? [path.join(dir, d.name)]
          : [],
    );

describe("no test signals a pid read from a file unchecked", () => {
  it("pidFromFile refuses an empty, a zero and a half-written file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pid-"));
    try {
      for (const text of ["", "0", "1", "12x", "\n"]) {
        fs.writeFileSync(path.join(dir, "pid"), text);
        expect(() => pidFromFile(path.join(dir, "pid"))).toThrow(/does not hold a process id/);
      }
      fs.writeFileSync(path.join(dir, "pid"), "4242\n");
      expect(pidFromFile(path.join(dir, "pid"))).toBe(4242);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a test file that sends SIGKILL or SIGTERM never reads a pid with Number(readFileSync(...))", () => {
    const self = fileURLToPath(import.meta.url);
    const bad = files(here)
      .filter((f) => f !== self)
      .filter((f) => {
        const s = fs.readFileSync(f, "utf8");
        return (
          /process\.kill\([^)]*"SIG(KILL|TERM)"/.test(s) &&
          /Number\((fs\.)?readFileSync\([^)]*\)(\.trim\(\))?\)(?!\s*\|\|)/.test(s) &&
          !/pid <= 1/.test(s)
        );
      })
      .map((f) => path.relative(here, f));
    expect(bad).toEqual([]);
  });
});
