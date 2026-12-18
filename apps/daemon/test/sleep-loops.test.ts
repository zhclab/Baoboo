// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { AwakeStopwatch, MAX_STEP_MS, stopwatchForPoll } from "../src/core/awake.js";
import { ChannelPusher } from "../src/mcp/channel.js";
import { CodexHost } from "../src/session-bind/codex-host.js";

const HOUR = 3_600_000;
afterEach(() => vi.restoreAllMocks());

function clock() {
  let t = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => t);
  return { jump: (ms: number) => void (t += ms), tick: (ms: number) => void (t += ms) };
}

describe("stopwatchForPoll", () => {
  it("counts at most 20 polls of a gap (at least 1 s, at most MAX_STEP_MS)", () => {
    let t = 0;
    const now = () => t;
    const w = stopwatchForPoll(250, now);
    t += 2 * HOUR;
    expect(w.elapsed()).toBe(5_000);
    expect(w.slept).toBe(true);
    let u = 0;
    const big = stopwatchForPoll(60_000, () => u);
    u += HOUR;
    expect(big.elapsed()).toBe(MAX_STEP_MS);
    const tiny = stopwatchForPoll(1, () => u);
    u += HOUR;
    expect(tiny.elapsed()).toBe(1_000);
    expect(new AwakeStopwatch(() => 0)).toBeInstanceOf(AwakeStopwatch);
  });
});

describe("the channel push wait across a sleep", () => {
  it("the session takes the push after the wake: started, not released for lateness", async () => {
    const c = clock();
    const scans: string[] = ["none", "none", "started"];
    const released: string[] = [];
    const p = Object.create(ChannelPusher.prototype) as ChannelPusher;
    Object.assign(p, {
      o: { ackMs: 15_000, busyMs: 10 * 60_000, ackPollMs: 1 },
      stopped: false,
      log: { info: () => undefined, warn: () => undefined },
      scanTag: () => {
        const s = scans.shift() ?? "started";
        if (s === "none" && scans.length === 1)
          c.jump(2 * HOUR);
        else c.tick(250);
        return s;
      },
      release: async (_w: string, why: string) => void released.push(why),
    });
    const r = await (
      p as unknown as { awaitTurn(w: string, t: string, o: number): Promise<string> }
    ).awaitTurn("w1", "tag", 0);
    expect(released).toEqual([]);
    expect(r).toBe("started");
  });
});

describe("the Codex turn wait across a sleep", () => {
  it("the nonce shows up after the wake: the turn is read, not 'not seen'", async () => {
    const c = clock();
    let looks = 0;
    const h = Object.create(CodexHost.prototype) as CodexHost;
    Object.assign(h, {
      d: { pollMs: 500, sleep: async () => void (looks === 1 ? c.jump(2 * HOUR) : c.tick(500)) },
      peekTurn: () => {
        looks++;
        return looks < 3
          ? { seen: false, complete: false }
          : { seen: true, complete: true, text: "the answer" };
      },
    });
    expect(await h.awaitTurn("n1", { nonceTimeoutMs: 20_000 })).toEqual({
      status: "reply",
      text: "the answer",
    });
  });

  it("a turn still not seen after 20 s of awake time is 'not seen' as before", async () => {
    const c = clock();
    const h = Object.create(CodexHost.prototype) as CodexHost;
    Object.assign(h, {
      d: { pollMs: 500, sleep: async () => void c.tick(500) },
      peekTurn: () => ({ seen: false, complete: false }),
    });
    expect(await h.awaitTurn("n1", { nonceTimeoutMs: 20_000 })).toEqual({ status: "not_seen" });
  });
});
