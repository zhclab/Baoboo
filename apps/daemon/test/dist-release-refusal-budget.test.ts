// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { BAD_SIGNATURE_MESSAGE, fetchSigned } from "../src/core/release-sig.js";

const fixtureKey = Buffer.alloc(32, 7).toString("base64");
const base = "https://release.invalid/fixture";
const name = "latest.json";
const mock = (answer: (url: string) => Response) =>
  (async (url: string) => answer(url)) as typeof fetch;

describe("release fetch refuses bad inputs without consuming the transport retry budget", () => {
  it("does not retry complete bytes with an invalid signature", async () => {
    let requests = 0;
    const f = mock((url) => {
      requests++;
      return new Response(url.endsWith(".sig") ? "not a signature" : "{}");
    });
    await expect(
      fetchSigned(f, base, name, {
        keys: [fixtureKey],
        retryWaitsMs: [1, 2],
        sleep: async () => {
          throw new Error("integrity failure must not retry");
        },
      }),
    ).rejects.toThrow(BAD_SIGNATURE_MESSAGE(name));
    expect(requests).toBe(2);
  });

  it("aborts a retry wait at the whole-artifact deadline", async () => {
    let requests = 0;
    const f = mock((url) => {
      requests++;
      return url.endsWith(".sig") ? new Response("", { status: 404 }) : new Response("{}");
    });
    await expect(
      fetchSigned(f, base, name, {
        keys: [fixtureKey],
        retryWaitsMs: [60_000],
        retryBudgetMs: 250,
      }),
    ).rejects.toThrow(BAD_SIGNATURE_MESSAGE(name));
    expect(requests).toBe(2);
  });

  it("uses the allowed retries for unavailable input but not an explicit refusal", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const f = (status: number) =>
      mock((url) => (url.endsWith(".sig") ? new Response("", { status }) : new Response("{}")));
    await expect(
      fetchSigned(f(404), base, name, { keys: [fixtureKey], retryWaitsMs: [1, 2], sleep }),
    ).rejects.toThrow(BAD_SIGNATURE_MESSAGE(name));
    expect(waits).toEqual([1, 2]);
    waits.length = 0;
    await expect(
      fetchSigned(f(403), base, name, { keys: [fixtureKey], retryWaitsMs: [1, 2], sleep }),
    ).rejects.toThrow(BAD_SIGNATURE_MESSAGE(name));
    expect(waits).toEqual([]);
  });
});
