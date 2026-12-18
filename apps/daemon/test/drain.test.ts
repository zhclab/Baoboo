// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { drainBoundMs, drainBoundNotice, waitUntilIdle } from "../src/commands/run-drain.js";

describe("a drain that does not end", () => {
  it("ends at its bound and says what happened", async () => {
    const t0 = Date.now();
    expect(await waitUntilIdle(() => true, 300, 20)).toBe("bound");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(drainBoundNotice(drainBoundMs([{ wake_timeout_minutes: 20 }]))).toMatch(
      /^waited \d+ min for its answer to finish, then stopped anyway; that answer did not finish\.$/,
    );
    expect(drainBoundMs([])).toBe(10 * 60_000 + 30_000);
    expect(Number.isFinite(drainBoundMs([{ wake_timeout_minutes: 600 }]))).toBe(true);
  });
  it("ends at once when nothing runs", async () => {
    expect(await waitUntilIdle(() => false, 60_000, 20)).toBe("idle");
  });
});
