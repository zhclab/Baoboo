// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { startWhenFree } from "../src/commands/run-modes.js";

describe("startWhenFree", () => {
  it("the login item waits, then starts when the place is free, and never returns while it is taken", async () => {
    const answers = [false, false, false, true];
    let calls = 0;
    const sleeps: number[] = [];
    const lines: string[] = [];
    const r = await startWhenFree(async () => ({ ok: answers[calls++] ?? true }), {
      service: true,
      out: (l) => lines.push(l),
      sleep: async (ms) => void sleeps.push(ms),
      retryMs: 7,
    });
    expect(r.ok).toBe(true);
    expect(calls).toBe(4);
    expect(sleeps).toEqual([7, 7, 7]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/bind|roster|daemon|wake/i);
  });
  it("a terminal run does not wait", async () => {
    let calls = 0;
    const r = await startWhenFree(async () => ({ ok: (calls++, false) }), {
      service: false,
      out: () => {},
      sleep: async () => {
        throw new Error("must not wait");
      },
    });
    expect(r.ok).toBe(false);
    expect(calls).toBe(1);
  });
  it("the first look that succeeds starts at once", async () => {
    const r = await startWhenFree(async () => ({ ok: true }), { service: true, out: () => {} });
    expect(r.ok).toBe(true);
  });
});
