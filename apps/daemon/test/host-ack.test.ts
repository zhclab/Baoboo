// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { StatusReporter } from "../src/status/reporter.js";
import type { StatusReport } from "../src/status/types.js";

async function until(ok: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not within ${ms} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function sink(delays: number[] = []) {
  const got: StatusReport[] = [];
  let i = 0;
  return {
    got,
    sink: {
      post: async (_w: string, r: StatusReport) => {
        await new Promise((res) => setTimeout(res, delays[i++] ?? 0));
        got.push(r);
        return "ok" as const;
      },
    },
  };
}

describe("the host's acknowledgement is never paced away", () => {
  it("placeholder, then the host's ack inside the second, then a failure: all three reach the server, in that order", async () => {
    const s = sink([30, 0, 0]);
    const rep = new StatusReporter({
      wakeId: "w",
      conversationId: "c",
      sink: s.sink as never,
      minIntervalMs: 60_000,
    });
    rep.set({ phase: "working", reason: "starting" });
    rep.set({ phase: "working", reason: "accepted" });
    rep.set({ phase: "error", reason: "host_error" });
    await until(() => s.got.length >= 3, 30_000, "all three posted without pacing");
    expect(s.got.map((r) => `${r.phase}/${r.reason}`)).toEqual([
      "working/starting",
      "working/accepted",
      "error/host_error",
    ]);
    rep.end();
  }, 45_000);

  it("other changes inside the second are still paced (only the newest goes)", async () => {
    const s = sink();
    const rep = new StatusReporter({
      wakeId: "w",
      conversationId: "c",
      sink: s.sink as never,
      minIntervalMs: 60,
    });
    rep.set({ phase: "working" });
    rep.set({ phase: "thinking" });
    rep.set({ phase: "replying" });
    await until(() => s.got.length >= 2, 10_000, "the paced newest status posted");
    await new Promise((r) => setTimeout(r, 150));
    expect(s.got.map((r) => r.phase)).toEqual(["working", "replying"]);
    rep.end();
  }, 30_000);
});
