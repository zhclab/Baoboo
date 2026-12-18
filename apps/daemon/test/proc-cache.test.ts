// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it } from "vitest";
import { forgetProcessIdentities, keptExecutable, processInfo } from "../src/core/proc.js";

afterEach(() => forgetProcessIdentities());

describe("the program is kept, the start time never", () => {
  it("many looks at one process read its program once", () => {
    let reads = 0;
    const read = () => (reads++, "/usr/local/bin/claude");
    for (let i = 0; i < 50; i++)
      expect(keptExecutable(4242, 1_000, read)).toBe("/usr/local/bin/claude");
    expect(reads).toBe(1);
  });
  it("the same pid with another start time is another process: its program is read again", () => {
    let n = 0;
    const read = () => (++n === 1 ? "/usr/local/bin/claude" : "/usr/bin/other");
    expect(keptExecutable(4242, 1_000, read)).toBe("/usr/local/bin/claude");
    expect(keptExecutable(4242, 9_000, read)).toBe("/usr/bin/other");
  });
  it("no start time: nothing is kept", () => {
    let reads = 0;
    const read = () => (reads++, "/x");
    keptExecutable(4242, undefined, read);
    keptExecutable(4242, undefined, read);
    expect(reads).toBe(2);
  });
  it("processInfo asks for the start time on every look (nothing kept between looks)", () => {
    let calls = 0;
    let start = 1_000;
    const ps = () => (calls++, { alive: true, start: "x", startEpochMs: start });
    expect(processInfo(process.pid, { platform: "darwin", ps }).startEpochMs).toBe(1_000);
    start = 2_000;
    expect(processInfo(process.pid, { platform: "darwin", ps }).startEpochMs).toBe(2_000);
    expect(calls).toBe(2);
  });
});
