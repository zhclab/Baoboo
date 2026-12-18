// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { WakeTracker } from "../src/core/wakes.js";

const err = (code: string, status: number) =>
  new ApiError({ code, message: code, retryable: false, status, fromServer: true });

function rig(code: string, status: number) {
  const api = {
    request: async () => {
      throw err(code, status);
    },
  };
  const lost = vi.fn();
  const t = new WakeTracker(api as never, { onLost: lost, renewEveryMs: 3_600_000 });
  t.adopt({
    wake: { id: "w1", conversation_id: "c1" },
    policy: { sender_relation: "friend" },
  } as never);
  return { t, lost };
}

describe("a lease_expired answer on renew stops the run", () => {
  it("lease_expired (a lapsed lease, or a cancelled wake: the same answer)", async () => {
    const { t, lost } = rig("lease_expired", 409);
    await t.renewAll();
    expect(lost).toHaveBeenCalledWith("w1");
    expect(t.get("w1")).toBeUndefined();
    t.stop();
  });
  it("not_found stops it too", async () => {
    const { t, lost } = rig("not_found", 404);
    await t.renewAll();
    expect(lost).toHaveBeenCalledWith("w1");
    t.stop();
  });
  it("no tracker in the program opts out of that (the two answers cannot be told apart on this computer)", () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n);
        return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
      });
    const src = walk(fileURLToPath(new URL("../src", import.meta.url)));
    const hits = src.filter((f) => /keepOnLapse/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});
