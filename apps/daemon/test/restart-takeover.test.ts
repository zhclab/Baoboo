// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { takeWake, takerRow } from "../src/core/wake-report.js";

const W = "0193a5c2-7b1e-7000-8000-0000000a0001";
const put = (s: Store, value: string) =>
  s.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)").run(`wk3.taker.${W}`, value);
const deadPid = (): number => spawnSync(process.execPath, ["-e", "0"]).pid ?? 999_999;

describe("an engine row left by an engine process that is gone", () => {
  it("is taken over by the new engine (its own claim, given back on catch-up)", () => {
    const s = new Store(":memory:");
    put(s, `engine|${Date.now() - 5000}|${deadPid()}|taken|0`);
    expect(takeWake(s, W, "engine")).toBe(true);
    expect(takerRow(s, W)).toMatchObject({ who: "engine", pid: process.pid, state: "taken" });
    s.close();
  });

  it("is NOT taken over while that process lives, nor when a session (channel) holds it, nor once its hand-off was refused", () => {
    const s = new Store(":memory:");
    put(s, `engine|${Date.now()}|${process.ppid}|taken|0`);
    expect(takeWake(s, W, "engine")).toBe(false);
    put(s, `channel|${Date.now()}|${deadPid()}|taken|0`);
    expect(takeWake(s, W, "engine")).toBe(false);
    put(s, `engine|${Date.now()}|${deadPid()}|done|0`);
    expect(takeWake(s, W, "engine")).toBe(false);
    s.close();
  });
});
