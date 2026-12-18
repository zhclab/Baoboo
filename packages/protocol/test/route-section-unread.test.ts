// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DELIVERY_ROUTES } from "../src/delivery/routes.js";

const ROOT = resolve(import.meta.dirname, "../../..");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test" || name === ".expo") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(?:ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

describe("a route's section text is not read by any code", () => {
  it("no source file reads `.section` from a route definition or a route table", () => {
    const files = ["apps", "packages"].flatMap((top) =>
      readdirSync(join(ROOT, top)).flatMap((pkg) => {
        const src = join(ROOT, top, pkg, "src");
        try {
          return sources(src);
        } catch {
          return [];
        }
      }),
    );
    expect(files.length).toBeGreaterThan(100);
    const readers = files.filter((f) =>
      /\b(?:route|routes|def|ROUTES|[A-Z_]+_ROUTES)(?:\[[^\]]*\]|\.[A-Za-z_]+)*\.section\b/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(readers.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
  it("the delivery routes' sections are plain text", () => {
    for (const r of Object.values(DELIVERY_ROUTES)) expect(typeof r.section).toBe("string");
  });
});
