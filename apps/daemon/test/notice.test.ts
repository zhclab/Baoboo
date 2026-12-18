// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { drainBoundNotice } from "../src/commands/run-drain.js";

describe("drainBoundNotice", () => {
  it("says seconds under a minute and minutes from then on", () => {
    expect(drainBoundNotice(20_000)).toMatch(/waited 20 s for its answer/);
    expect(drainBoundNotice(30 * 60_000)).toMatch(/waited 30 min for its answer/);
  });
});
