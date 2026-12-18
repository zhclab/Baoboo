// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { StatusReporter } from "../src/status/reporter.js";
import { apiStatusSink, STATUS_POST_TIMEOUT_MS } from "../src/status/sink.js";
import type { StatusReport } from "../src/status/types.js";

async function until(ok: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not within ${ms} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("every status post has a time limit", () => {
  it("a first post that hangs for ever: the host's ack and the failure behind it still reach the server, in order", async () => {
    const got: string[] = [];
    let first = true;
    const rep = new StatusReporter({
      wakeId: "w",
      conversationId: "c",
      minIntervalMs: 1000,
      postTimeoutMs: 50,
      sink: {
        post: (_w: string, r: StatusReport) => {
          if (first) {
            first = false;
            return new Promise<never>(() => undefined);
          }
          got.push(`${r.phase}/${r.reason}`);
          return Promise.resolve();
        },
      },
    });
    rep.set({ phase: "working", reason: "starting" });
    rep.set({ phase: "working", reason: "accepted" });
    rep.set({ phase: "error", reason: "host_error" });
    await until(() => got.length >= 2, 10_000, "the ack and the failure posted past the hung post");
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toEqual(["working/accepted", "error/host_error"]);
    rep.end();
  }, 30_000);

  it(
    "the real sink gives each request a signal that aborts within its limit",
    async () => {
      const signals: (AbortSignal | undefined)[] = [];
      const sink = apiStatusSink(
        {
          api: {
            request: (_m: string, _p: string, o: { signal?: AbortSignal }) => {
              signals.push(o.signal);
              return new Promise((_, no) =>
                o.signal?.addEventListener("abort", () => no(new Error("aborted"))),
              );
            },
          },
        } as never,
        { timeoutMs: 50 },
      );
      const t0 = Date.now();
      expect(await sink.post("w", { phase: "working", reason: "accepted" })).toBe("failed");
      expect(Date.now() - t0).toBeLessThan(STATUS_POST_TIMEOUT_MS / 2);
      expect(signals[0]).toBeInstanceOf(AbortSignal);
      expect(signals[0]!.aborted).toBe(true);
    },
    3 * STATUS_POST_TIMEOUT_MS,
  );
});

describe("the head/hand-off report has a time limit", () => {
  it("a report that never answers ends `failed` within its bound (the wake is dropped, never handed to a host)", async () => {
    const { reportWakeDetailed, mayHandOff } = await import("../src/core/wake-report.js");
    const signals: (AbortSignal | undefined)[] = [];
    const t = {
      api: {
        request: (_m: string, _p: string, o: { signal?: AbortSignal }) => {
          signals.push(o.signal);
          return new Promise((_, no) =>
            o.signal?.addEventListener("abort", () => no(new Error("aborted"))),
          );
        },
      },
      store: { getKv: () => null, setKv: () => undefined },
      serverHas: () => true,
    };
    const r = await reportWakeDetailed(
      t as never,
      "w",
      { kind: "hand_off", lane: "headless" } as never,
      undefined,
      {
        timeoutMs: 50,
      },
    );
    expect(r.result).toBe("failed");
    expect(mayHandOff(r.result as never)).toBe(false);
    expect(signals[0]!.aborted).toBe(true);
  }, 5_000);
});
