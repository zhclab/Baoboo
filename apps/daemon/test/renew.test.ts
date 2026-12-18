// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import type { ApiClient } from "../src/api/client.js";
import { WakeTracker, type ActiveWake } from "../src/core/wakes.js";

const verdict = (reason?: string) =>
  new ApiError({
    code: "lease_expired",
    message: "x",
    retryable: false,
    status: 409,
    fromServer: true,
    details: reason ? { reason } : undefined,
  });
const offline = () =>
  new ApiError({ code: "server_error", message: "down", retryable: true, status: 503 });

function rig(
  answer: (n: number) => unknown,
  opts: { renewEveryMs?: number; renewRetryMs?: number } = {},
) {
  let calls = 0;
  const api = {
    request: vi.fn(async () => {
      const r = answer(++calls);
      if (r instanceof Error) throw r;
      return r;
    }),
  } as unknown as ApiClient;
  const lost: string[] = [];
  const t = new WakeTracker(api, { ...opts, onLost: (id) => lost.push(id), log: quiet });
  const finished: string[] = [];
  const life = { finish: () => finished.push("finish"), close: () => undefined };
  (t as unknown as { active: Map<string, ActiveWake> }).active.set("w1", {
    wake: { id: "w1" },
    claim: {},
    replied: false,
    lifecycle: life,
  } as unknown as ActiveWake);
  (t as unknown as { ensureRenewTimer(): void }).ensureRenewTimer();
  return {
    t,
    api,
    lost,
    finished,
    held: () => (t as unknown as { active: Map<string, ActiveWake> }).active.has("w1"),
  };
}
const quiet = { debug() {}, info() {}, warn() {}, error() {} } as never;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("lease renewal", () => {
  it("a lapsed lease keeps the run: no onLost, still held, no further renews", async () => {
    const r = rig(() => verdict("lapsed"), { renewEveryMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.lost).toEqual([]);
    expect(r.finished).toEqual([]);
    expect(r.held()).toBe(true);
    expect(r.api.request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.api.request).toHaveBeenCalledTimes(1);
    r.t.stop();
  });

  it.each([["withdrawn"], [undefined]])(
    "lease_expired with reason %s still stops the run",
    async (reason) => {
      const r = rig(() => verdict(reason), { renewEveryMs: 1000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.lost).toEqual(["w1"]);
      expect(r.finished).toEqual(["finish"]);
      expect(r.held()).toBe(false);
      r.t.stop();
    },
  );

  it("a failed renew without a verdict is retried after renewRetryMs, not at the next long tick", async () => {
    const r = rig((n) => (n <= 2 ? offline() : {}), {
      renewEveryMs: 480_000,
      renewRetryMs: 20_000,
    });
    await vi.advanceTimersByTimeAsync(480_000);
    expect(r.api.request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(r.api.request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.api.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(r.api.request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(r.api.request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(480_000);
    expect(r.api.request).toHaveBeenCalledTimes(4);
    expect(r.lost).toEqual([]);
    expect(r.held()).toBe(true);
    r.t.stop();
  });

  it("the lapse after a failed renew (sleep) still keeps the run", async () => {
    const r = rig((n) => (n === 1 ? offline() : verdict("lapsed")), {
      renewEveryMs: 1000,
      renewRetryMs: 100,
    });
    await vi.advanceTimersByTimeAsync(1100);
    expect(r.api.request).toHaveBeenCalledTimes(2);
    expect(r.lost).toEqual([]);
    expect(r.held()).toBe(true);
    r.t.stop();
  });
  it("a refusal the server meant (403) is not retried", async () => {
    const r = rig(
      () =>
        new ApiError({
          code: "forbidden",
          message: "no",
          retryable: false,
          status: 403,
          fromServer: true,
        }),
      { renewEveryMs: 1000, renewRetryMs: 100 },
    );
    await vi.advanceTimersByTimeAsync(1100);
    await vi.advanceTimersByTimeAsync(500);
    expect(r.api.request).toHaveBeenCalledTimes(1);
    r.t.stop();
  });
});
