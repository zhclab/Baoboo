// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it, vi } from "vitest";
import { fenceOnPause } from "../src/commands/run.js";

const d = (busy: boolean) => ({ busy: () => busy, disconnectAll: vi.fn() });

describe("fenceOnPause", () => {
  it("bound 0 (a pause) disconnects the busy dispatchers only", () => {
    const a = d(true);
    const b = d(false);
    fenceOnPause([a, b], 0);
    expect(a.disconnectAll).toHaveBeenCalledWith("unbind");
    expect(b.disconnectAll).not.toHaveBeenCalled();
  });
  it("an update restart (bound > 0) fences nothing", () => {
    const a = d(true);
    fenceOnPause([a], 30_000);
    expect(a.disconnectAll).not.toHaveBeenCalled();
  });
});

import { readFileSync } from "node:fs";
describe("drain calls the fence", () => {
  const src = readFileSync(new URL("../src/commands/run.ts", import.meta.url), "utf8");
  const from = src.indexOf("drain: async (boundMs = bound) => {");
  const body = src.slice(from, src.indexOf("// --- /MA2", from));
  it("fences with the dispatchers and the bound, inside the 'bound' branch, before stopAll", () => {
    const wait = body.indexOf('=== "bound"');
    const fence = body.indexOf("fenceOnPause(dispatchers.values(), boundMs)");
    const stop = body.indexOf("stopAll();");
    expect(wait).toBeGreaterThan(-1);
    expect(fence).toBeGreaterThan(wait);
    expect(stop).toBeGreaterThan(fence);
    expect(body.slice(wait, fence)).not.toMatch(/^\s*}\s*$/m);
  });
});
