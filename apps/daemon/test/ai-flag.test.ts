// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { parseArgs } from "node:util";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../src/cli.js";
import { cliErrorText } from "../src/core/cli-error.js";

describe("an unknown flag is named, not met with 'try again'", () => {
  it("says which option and where the list is", () => {
    let err: unknown;
    try {
      parseArgs({ args: ["--nope"], options: { ai: { type: "string" } } });
    } catch (e) {
      err = e;
    }
    const text = cliErrorText(err);
    expect(text).toMatch(/option --nope/);
    expect(text).toMatch(/baoboo --help/);
    expect(text).not.toMatch(/Try again/);
  });
});

describe("--ai next to --agent", () => {
  const src = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  for (const name of ["service", "connect", "allow", "access", "roster"])
    it(`${name} takes --ai`, () => {
      const a = src.indexOf(`case "${name}": {`);
      const b = src.indexOf('\n      case "', a + 10);
      const seg = src.slice(a, b);
      expect(seg).toMatch(/ai: \{ type: "string" \}/);
      expect(seg).not.toMatch(/agent: values\.agent/);
    });
});

describe("review: --ai and --agent with different answers are refused", () => {
  const src = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  it("the guard sits before the command switch and says to use only --ai", () => {
    const g = src.indexOf("name the same AI, but you gave two different ones");
    expect(g).toBeGreaterThan(0);
    expect(g).toBeLessThan(src.indexOf("switch (cmd) {"));
    expect(src).toMatch(/Use only --ai\./);
  });
});

describe("review: the guard in a real call (throwaway home)", () => {
  it("two different AIs: exit 2 and the message; the same AI twice goes on", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "ai-flag-"));
    const orig = process.env.BAOBOO_HOME;
    process.env.BAOBOO_HOME = home;
    const w = process.stderr.write.bind(process.stderr);
    let err = "";
    process.stderr.write = ((c: string) => ((err += c), true)) as typeof process.stderr.write;
    try {
      expect(await main(["status", "--ai", "a", "--agent", "b"])).toBe(2);
      expect(err).toMatch(/two different ones\. Use only --ai\./);
      err = "";
      await main(["status", "--ai", "a", "--agent=a"]);
      expect(err).not.toMatch(/two different ones/);
    } finally {
      process.stderr.write = w;
      if (orig === undefined) delete process.env.BAOBOO_HOME;
      else process.env.BAOBOO_HOME = orig;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
