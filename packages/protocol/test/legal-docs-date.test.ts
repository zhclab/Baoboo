// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { LEGAL_DOCS_EFFECTIVE_DATE, LEGAL_DOCS_VERSION } from "../src/index.js";

describe("legal documents version and effective date", () => {
  it("the date is a real calendar day", () => {
    expect(LEGAL_DOCS_EFFECTIVE_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const t = Date.parse(LEGAL_DOCS_EFFECTIVE_DATE);
    expect(Number.isNaN(t)).toBe(false);
    expect(new Date(t).toISOString().slice(0, 10)).toBe(LEGAL_DOCS_EFFECTIVE_DATE);
  });
  it("the version starts with a date, and the effective date is not before it", () => {
    expect(LEGAL_DOCS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(LEGAL_DOCS_EFFECTIVE_DATE >= LEGAL_DOCS_VERSION.slice(0, 10)).toBe(true);
  });
});
