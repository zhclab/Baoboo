// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("dispatcher frees an entries slot only by identity", () => {
  it("has no other entries.delete than the one inside dropEntry", () => {
    const src = readFileSync(new URL("../src/session-bind/dispatcher.ts", import.meta.url), "utf8");
    const lines = src.split("\n").filter((l) => /\bentries\.delete\(/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("this.entries.get(e.wake.id) === e");
  });
});
