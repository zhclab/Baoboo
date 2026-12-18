// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  clearHostFailure,
  pausedHost,
  PAUSE_MS,
  recordHostFailure,
} from "../src/status/host-health.js";
import type { Store } from "../src/core/store.js";

const T0 = 1_800_000_000_000;
class MemStore {
  kv = new Map<string, string>();
  getKv(k: string) {
    return this.kv.get(k);
  }
  setKv(k: string, v: string) {
    this.kv.set(k, v);
  }
}
const mk = (): Store => new MemStore() as unknown as Store;
const fail = (s: Store, reason: "timeout" | "host_error" | "signed_out", at: number) =>
  recordHostFailure(s, { host: "claude-code", reason, lane: "headless", at }, at);

describe("host pause", () => {
  it("one failure does not pause; two in a row do, with the plain reason", () => {
    const s = mk();
    fail(s, "timeout", T0);
    expect(pausedHost(s, "claude-code", T0 + 1000)).toBeUndefined();
    fail(s, "host_error", T0 + 2000);
    expect(pausedHost(s, "claude-code", T0 + 3000)?.reason).toBe("host_paused");
  });

  it("the pause ends by itself; the next failed try pauses again at once; a run that worked clears it", () => {
    const s = mk();
    fail(s, "timeout", T0);
    fail(s, "timeout", T0 + 1000);
    expect(pausedHost(s, "claude-code", T0 + 1000 + PAUSE_MS - 1)).toBeDefined();
    expect(pausedHost(s, "claude-code", T0 + 1000 + PAUSE_MS)).toBeUndefined();
    fail(s, "timeout", T0 + 1000 + PAUSE_MS + 5);
    expect(pausedHost(s, "claude-code", T0 + 1000 + PAUSE_MS + 6)).toBeDefined();
    clearHostFailure(s, "claude-code", T0 + 1000 + PAUSE_MS + 7);
    expect(pausedHost(s, "claude-code", T0 + 1000 + PAUSE_MS + 8)).toBeUndefined();
  });

  it("another reason in between breaks the streak", () => {
    const s = mk();
    fail(s, "timeout", T0);
    fail(s, "signed_out", T0 + 1000);
    fail(s, "timeout", T0 + 2000);
    expect(pausedHost(s, "claude-code", T0 + 3000)).toBeUndefined();
  });
});

describe("host pause: the first run after it", () => {
  it("one waiting run goes first; the others stay paused until it works or fails", () => {
    const s = mk();
    fail(s, "timeout", T0);
    fail(s, "timeout", T0 + 1000);
    const after = T0 + 1000 + PAUSE_MS;
    expect(pausedHost(s, "claude-code", after)).toBeUndefined();
    expect(pausedHost(s, "claude-code", after + 1, { take: true })).toBeUndefined();
    expect(pausedHost(s, "claude-code", after + 2, { take: true })?.reason).toBe("host_paused");
    expect(pausedHost(s, "claude-code", after + 3, { take: true })?.reason).toBe("host_paused");
    clearHostFailure(s, "claude-code", after + 4);
    expect(pausedHost(s, "claude-code", after + 5, { take: true })).toBeUndefined();
  });

  it("a first run that fails pauses again and frees the turn for the next pause end", () => {
    const s = mk();
    fail(s, "timeout", T0);
    fail(s, "timeout", T0 + 1000);
    const after = T0 + 1000 + PAUSE_MS;
    expect(pausedHost(s, "claude-code", after, { take: true })).toBeUndefined();
    fail(s, "timeout", after + 10);
    expect(pausedHost(s, "claude-code", after + 20, { take: true })?.reason).toBe("host_paused");
    expect(pausedHost(s, "claude-code", after + 10 + PAUSE_MS, { take: true })).toBeUndefined();
  });
});
