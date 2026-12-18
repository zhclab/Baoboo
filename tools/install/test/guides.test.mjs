// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8").replace(/\s+/g, " ").replace(/> /g, "");

describe("guides do not state release facts they cannot know", () => {
  for (const f of ["README.md"]) {
    it(`${f}: no notarisation or unsigned-disk-image claim`, () => {
      const t = read(f);
      expect(t).not.toMatch(/not notarised by Apple|no notarised download|unsigned \.dmg/i);
    });
    it(`${f}: the administrator password is "usually" not needed`, () => {
      const t = read(f);
      expect(t).not.toMatch(/\(no administrator password\)/);
    });
  }
  it("README.md and the guides never say Codex is coming soon", () => {
    for (const f of ["README.md", "FAQ.md", "docs/SECURITY_MODEL.md", "WHAT_FRIENDS_SEE.md"])
      expect(read(f)).not.toContain("Codex is coming soon");
  });
});
