// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HELP, restoreDataCommand } from "../src/commands/restore-data.js";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function home(): string {
  const d = fs.mkdtempSync(path.join(process.env.BAOBOO_TEST_RUN_ROOT ?? os.tmpdir(), "rd-"));
  made.push(d);
  fs.writeFileSync(path.join(d, "marker"), "x");
  return d;
}
const listing = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String).sort();

describe("baoboo restore-data and its options", () => {
  for (const flag of ["--help", "-h"])
    it(`${flag} says what the command does and how to use it, exit 0, nothing read as a version or changed`, async () => {
      const h = home();
      const before = listing(h);
      const said: string[] = [];
      expect(await restoreDataCommand({ home: h, argv: [flag], out: (l) => said.push(l) })).toBe(0);
      expect(said).toEqual([...HELP]);
      expect(said.join("\n")).not.toMatch(/no data version/);
      expect(listing(h)).toEqual(before);
    });

  it("--help next to a version is still only the help", async () => {
    const h = home();
    const said: string[] = [];
    expect(
      await restoreDataCommand({ home: h, argv: ["1", "--help"], out: (l) => said.push(l) }),
    ).toBe(0);
    expect(said).toEqual([...HELP]);
  });

  it("another option is refused as an option, never taken for a version; nothing is changed", async () => {
    const h = home();
    const before = listing(h);
    const said: string[] = [];
    expect(await restoreDataCommand({ home: h, argv: ["--force"], out: (l) => said.push(l) })).toBe(
      1,
    );
    expect(said).toEqual(["Unknown option --force. Nothing was changed.", HELP[0]]);
    expect(listing(h)).toEqual(before);
  });
});
