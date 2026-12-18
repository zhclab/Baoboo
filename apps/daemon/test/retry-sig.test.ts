// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { fetchSigned, BAD_SIGNATURE_MESSAGE } from "../src/core/release-sig.js";
import { makeTestReleaseKey, signingFetch } from "./release-test-key.js";

const KEY = makeTestReleaseKey();
const good = signingFetch(KEY, (async () => new Response("{}")) as unknown as typeof fetch);

describe("fetchSigned: quiet retries", () => {
  it("a signature that is not there yet is waited for, then accepted", async () => {
    let n = 0;
    const waits: number[] = [];
    const f = (async (url: string) => {
      if (url.endsWith(".sig") && n++ < 2) return new Response("no", { status: 404 });
      return good(url);
    }) as unknown as typeof fetch;
    const b = await fetchSigned(f, "https://dl.test/x", "latest.json", {
      keys: [KEY.pub],
      retryWaitsMs: [1, 2, 3],
      sleep: async (ms) => void waits.push(ms),
    });
    expect(b.toString()).toBe("{}");
    expect(waits).toEqual([1, 2]);
  });
  it("still wrong after every wait: the same plain sentence as before", async () => {
    const f = (async (url: string) =>
      url.endsWith(".sig")
        ? new Response("no", { status: 404 })
        : new Response("{}")) as unknown as typeof fetch;
    await expect(
      fetchSigned(f, "https://dl.test/x", "latest.json", {
        keys: [KEY.pub],
        retryWaitsMs: [1, 1],
        sleep: async () => undefined,
      }),
    ).rejects.toThrow(BAD_SIGNATURE_MESSAGE("latest.json"));
  });
  it("with no retries given it fails at once (as before); no key is never retried", async () => {
    let calls = 0;
    const f = (async () => (
      calls++,
      new Response("x", { status: 500 })
    )) as unknown as typeof fetch;
    await expect(fetchSigned(f, "https://dl.test/x", "a", { keys: [KEY.pub] })).rejects.toThrow(
      "500",
    );
    expect(calls).toBe(1);
    await expect(
      fetchSigned(f, "https://dl.test/x", "a", { keys: [], retryWaitsMs: [1] }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});
