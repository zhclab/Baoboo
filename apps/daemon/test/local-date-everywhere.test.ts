// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { localDate } from "../src/core/local-date.js";
import { grantLine } from "../src/commands/access.js";

const realTZ = process.env.TZ;
afterEach(() => {
  if (realTZ === undefined) delete process.env.TZ;
  else process.env.TZ = realTZ;
});

describe("the day a grant ends", () => {
  it("east of UTC an end of 23:59:59Z falls on the next local day, the same in every listing", () => {
    process.env.TZ = "Asia/Tokyo";
    expect(localDate("2026-12-30T23:59:59.000Z")).toBe("2026-12-31");
    const g = {
      grantee: "u2",
      grantee_baoboo_id: "BB-AAAA",
      grantee_name: "Mia",
      level: "ask",
      budget: "per_turn",
      expires_at: "2026-12-30T23:59:59.000Z",
    } as never;
    expect(grantLine(g, "u1", "BB-BBBB", Date.parse("2026-12-01T00:00:00Z"))).toContain(
      "until 2026-12-31",
    );
  });
  it("sweep: no shipped source cuts an expiry to its first 10 characters", () => {
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (
          p.endsWith(".ts") &&
          !p.endsWith("core/local-date.ts") &&
          !p.endsWith("session-bind/grants-content.ts") &&
          /slice\(0, ?10\)/.test(
            fs
              .readFileSync(p, "utf8")
              .split("\n")
              .filter((l) => /expire|until|\be\b|iso/i.test(l))
              .join("\n"),
          )
        )
          hits.push(p);
      }
    };
    walk(path.join(import.meta.dirname, "../src"));
    expect(hits.filter((h) => !h.endsWith("tasks/list-folder.ts"))).toEqual([]);
  });
});
