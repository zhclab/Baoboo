// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { nextReconnect, RECONNECT_STREAK_START } from "@baoboo/protocol";
import { ApiClient } from "../src/api/client.js";

describe("retry waits are spread", () => {
  it("20 requests answered 503 together wait 20 different times before the first retry", async () => {
    const waits: number[] = [];
    const fetchFn = (async () =>
      new Response(
        JSON.stringify({ v: 1, error: { code: "unavailable", message: "later", retryable: true } }),
        { status: 503, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const api = new ApiClient({
      baseUrl: "http://127.0.0.1:1",
      fetch: fetchFn,
      maxRetries: 1,
      retryBaseMs: 1000,
      sleep: async (ms) => void waits.push(ms),
    });
    await Promise.allSettled(
      Array.from({ length: 20 }, () => api.request("GET", "/v1/me", { auth: false })),
    );
    expect(waits).toHaveLength(20);
    expect(new Set(waits).size).toBeGreaterThan(10);
    expect(Math.max(...waits)).toBeLessThan(1000);
    const buckets = new Map<number, number>();
    for (const w of waits)
      buckets.set(Math.floor(w / 100), (buckets.get(Math.floor(w / 100)) ?? 0) + 1);
    expect(Math.max(...buckets.values())).toBeLessThan(14);
  });

  it("200 sockets closed 4500 with retry_after_ms start at different times, none before the server's time", () => {
    const delays = Array.from({ length: 200 }, () =>
      nextReconnect(RECONNECT_STREAK_START, 4500, { code: "unavailable", retry_after_ms: 2000 }),
    ).map((s) => s.delayMs);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(2000);
    const buckets = new Set(delays.map((d) => Math.floor(d / 50)));
    expect(buckets.size).toBeGreaterThan(5);
    const second = Array.from({ length: 200 }, () =>
      nextReconnect({ attempt: 1, hintUsed: true }, 4500, {
        code: "unavailable",
        retry_after_ms: 2000,
      }),
    ).map((s) => s.delayMs);
    expect(new Set(second.map((d) => Math.floor(d / 100))).size).toBeGreaterThan(8);
  });
});
