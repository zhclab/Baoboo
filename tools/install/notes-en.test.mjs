// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { cleanNotes } from "./make-install-files.mjs";

describe("release notes", () => {
  it("are one short sentence", () => {
    expect(cleanNotes("  Answers keep\n running.  ")).toBe("Answers keep running.");
    expect(cleanNotes("")).toBeUndefined();
    expect(cleanNotes(undefined)).toBeUndefined();
    expect(cleanNotes("x".repeat(400)).length).toBeLessThanOrEqual(120);
  });
});
