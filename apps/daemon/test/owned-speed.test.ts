// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasProperAncestorIn, wholeRootBoundary } from "../src/adapters/policy.js";
import type { OwnedStat } from "../src/adapters/policy.js";

describe("wholeRootBoundary with a crowd of owned entries", () => {
  it("20,000 owned apps are grouped in under 1.5 s of string work, and the answer is the same", () => {
    const N = 20_000;
    const apps = Array.from({ length: N }, (_, k) => `/Applications/App-${k}.app`);
    const stat = (p: string): OwnedStat | undefined =>
      p === "/Applications"
        ? { uid: 0, dir: true, link: false }
        : p.startsWith("/Applications/")
          ? { uid: 501, dir: true, link: false }
          : undefined;
    const home = path.join("/Users", "g1reds5-nobody");
    const t0 = performance.now();
    const b = wholeRootBoundary({
      home,
      runFolders: [path.join(home, "work")],
      list: () => [],
      owned: [...apps, "/Applications/App-0.app/Contents", "/Library/Something-Owned"],
      ownedIdentity: { uid: 501, stat },
      ownersOwn: true,
    } as Parameters<typeof wholeRootBoundary>[0]);
    const ms = performance.now() - t0;
    expect(b.refuse).toBeUndefined();
    expect(b.deny).toContain("/Applications");
    expect(b.deny).not.toContain("/Applications/App-0.app/Contents");
    expect(b.deny.length).toBeLessThan(40);
    expect(ms).toBeLessThan(1500);
  });
});

describe("hasProperAncestorIn equals the old scan", () => {
  it("20,000 random lists, 0 differences", () => {
    let seed = 20261206;
    const rnd = (m: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 8) % m;
    };
    const parts = ["a", "b", "ab", "c"];
    const mk = () => {
      const roll = rnd(12);
      if (roll === 0) return "/";
      if (roll === 1) return "";
      const d = 1 + rnd(4);
      return (rnd(8) === 0 ? "" : "/") + Array.from({ length: d }, () => parts[rnd(4)]).join("/");
    };
    const old = (owned: string[], c: string) =>
      owned.some((u) => u !== c && c.startsWith(u.endsWith("/") ? u : u + "/"));
    for (let t = 0; t < 20_000; t++) {
      const owned = Array.from({ length: 1 + rnd(6) }, mk);
      const set = new Set(owned);
      for (const c of owned) expect(hasProperAncestorIn(set, c)).toBe(old(owned, c));
    }
  });
});
