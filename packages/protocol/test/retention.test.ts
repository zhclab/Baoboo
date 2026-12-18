// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RETENTION_DAYS } from "../src/index.js";

describe("retention table", () => {
  it("every timer is a whole number of days, at least one", () => {
    for (const [k, v] of Object.entries(RETENTION_DAYS)) {
      expect(Number.isInteger(v), k).toBe(true);
      expect(v, k).toBeGreaterThanOrEqual(1);
    }
  });

  it("every timer is read by code outside this package's table (the programs' source)", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === "dist") continue;
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.(ts|tsx)$/.test(e.name)) files.push(f);
      }
    };
    for (const app of ["server", "daemon"]) walk(path.join(root, "apps", app, "src"));
    const text = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    for (const k of Object.keys(RETENTION_DAYS))
      expect(text, `RETENTION_DAYS.${k} is not read by any code`).toMatch(
        new RegExp(`RETENTION_DAYS(\\.${k}\\b|\\[["']${k}["']\\])`),
      );
  });
});
