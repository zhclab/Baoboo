// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = (f: string): string => fs.readFileSync(path.join(__dirname, "..", "src", f), "utf8");
describe('confined Claude runs carry --setting-sources ""', () => {
  for (const f of ["headless/claude-cli.ts", "tasks/ask-claude.ts"])
    it(f, () => expect(src(f)).toMatch(/"--setting-sources",\s*""/));
});
