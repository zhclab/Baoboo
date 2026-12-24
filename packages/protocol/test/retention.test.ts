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

  });
