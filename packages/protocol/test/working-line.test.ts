// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { WORKING_LINE_TEMPLATE, workingLine } from "../src/index.js";

describe("working line", () => {
  it("is the live state with its ellipsis", () => {
    expect(WORKING_LINE_TEMPLATE).toBe("{name} is working on it…");
    expect(workingLine('"Rex"')).toBe('"Rex" is working on it…');
  });
});
