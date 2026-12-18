// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { FAILURE_SENTENCES } from "../src/status/lifecycle.js";

describe("failure sentences fit the 120-character status cut", () => {
  it("the sentences wrote are at most 120 characters", () => {
    for (const k of [
      "not_started",
      "protected_folder",
      "project_not_readable",
      "volume_not_measured",
      "project_gone",
      "closed_place_unchecked",
    ] as const)
      expect(FAILURE_SENTENCES[k]!.length).toBeLessThanOrEqual(120);
  });
  it("the chat shows these to the asking friend, so each says who acts (its owner)", () => {
    for (const k of ["project_not_readable", "volume_not_measured", "project_gone"] as const)
      expect(FAILURE_SENTENCES[k]!, k).toMatch(/Its owner can/);
  });
  it("not_started still says where to look", () => {
    expect(FAILURE_SENTENCES.not_started).toMatch(/logs folder/);
  });
});
