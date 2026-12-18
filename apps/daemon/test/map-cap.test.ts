// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { MAP_CAP, capMap, capSet } from "../src/session-bind/dispatcher.js";

describe("per-wake bookkeeping is bounded", () => {
  it("a map past the cap drops the OLDEST entries and keeps the newest", () => {
    const m = new Map<number, string>();
    for (let i = 0; i < MAP_CAP + 10; i++) {
      m.set(i, "x");
      capMap(m);
    }
    expect(m.size).toBe(MAP_CAP);
    expect(m.has(0)).toBe(false);
    expect(m.has(9)).toBe(false);
    expect(m.has(10)).toBe(true);
    expect(m.has(MAP_CAP + 9)).toBe(true);
  });
  it("a set past the cap behaves the same, and a set under it is untouched", () => {
    const s = new Set<number>();
    for (let i = 0; i < MAP_CAP + 3; i++) {
      s.add(i);
      capSet(s);
    }
    expect(s.size).toBe(MAP_CAP);
    expect(s.has(2)).toBe(false);
    expect(s.has(3)).toBe(true);
    const small = new Set([1, 2, 3]);
    capSet(small);
    expect(small.size).toBe(3);
  });
});
