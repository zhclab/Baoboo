// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { readCapped, UPDATE_LIMITS } from "../src/core/read-capped.js";
import { fetchSigned } from "../src/core/release-sig.js";

const endless = () => {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      sent += 64 * 1024;
      c.enqueue(new Uint8Array(64 * 1024));
    },
  });
  return { res: new Response(body), sent: () => sent };
};

describe("reading with a byte limit", () => {
  it("returns what fits, whole", async () => {
    const b = crypto.randomBytes(5000);
    expect((await readCapped(new Response(b), 5000)).equals(b)).toBe(true);
  });
  it("a declared size over the limit is refused without reading", async () => {
    const res = new Response("x", { headers: { "content-length": "9999" } });
    await expect(readCapped(res, 10)).rejects.toThrow(/larger than expected/);
  });
  it("a body that never ends is cut at the limit", async () => {
    const e = endless();
    await expect(readCapped(e.res, 1024 * 1024)).rejects.toThrow(/larger than expected/);
    expect(e.sent()).toBeLessThan(4 * 1024 * 1024);
  });
  it("the limits are far above what is published and finite", () => {
    expect(UPDATE_LIMITS.packageBytes).toBe(256 * 1024 * 1024);
    expect(UPDATE_LIMITS.signedFileBytes).toBe(16 * 1024 * 1024);
    expect(UPDATE_LIMITS.noteBytes).toBe(64 * 1024);
  });
  it("a signed file that never ends is refused before any signature is checked", async () => {
    const f = (async () => endless().res) as unknown as typeof fetch;
    await expect(fetchSigned(f, "https://x", "latest.json", { keys: ["k"] })).rejects.toThrow(
      /larger than expected/,
    );
  });
});
