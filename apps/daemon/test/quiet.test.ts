// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { QuietWatch } from "../src/headless/quiet.js";
import { makeApprove } from "../src/headless/approve.js";

const clock = () => {
  let t = 0;
  return { now: () => t, add: (ms: number) => (t += ms) };
};

describe("QuietWatch", () => {
  it("notices once after the notice time, stops after the stop time", () => {
    const c = clock();
    const q = new QuietWatch({ noticeMs: 100, stopMs: 300, now: c.now });
    const seen: string[] = [];
    q.start({ onNotice: () => seen.push("notice"), onStop: () => seen.push("stop") });
    c.add(99);
    q.check();
    c.add(2);
    q.check();
    q.check();
    expect(seen).toEqual(["notice"]);
    c.add(200);
    q.check();
    q.check();
    expect(seen).toEqual(["notice", "stop"]);
    q.stop();
  });

  it("output starts the silence again (and a later quiet is noticed again)", () => {
    const c = clock();
    const q = new QuietWatch({ noticeMs: 100, stopMs: 300, now: c.now });
    const seen: string[] = [];
    q.start({ onNotice: () => seen.push("notice"), onStop: () => seen.push("stop") });
    c.add(150);
    q.check();
    q.touch();
    c.add(150);
    q.check();
    expect(seen).toEqual(["notice", "notice"]);
    q.stop();
  });

  it("time spent waiting for the owner is not silence", () => {
    const c = clock();
    const q = new QuietWatch({ noticeMs: 100, stopMs: 300, now: c.now });
    const seen: string[] = [];
    q.start({ onNotice: () => seen.push("notice"), onStop: () => seen.push("stop") });
    const release = q.hold();
    c.add(5000);
    q.check();
    expect(seen).toEqual([]);
    release();
    release();
    c.add(50);
    q.check();
    expect(seen).toEqual([]);
    c.add(60);
    q.check();
    expect(seen).toEqual(["notice"]);
    q.stop();
  });

  it("the approver holds the clock while a step is decided, and releases it after", async () => {
    let holds = 0;
    const approve = makeApprove({
      holdQuiet: () => {
        holds++;
        return () => {
          holds--;
        };
      },
      othersRun: true,
      api: {} as never,
      store: {} as never,
      wakeId: "w",
      conversationId: "c",
      policy: { exec_policy: "readonly" } as never,
    });
    const p = approve({ tool_name: "Bash", input: { command: "ls" } } as never);
    const during = holds;
    await p.catch(() => undefined);
    expect(during).toBe(1);
    expect(holds).toBe(0);
    expect(approve.localOnly).toBe(true);
  });
});
