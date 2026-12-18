// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { refusesSignal } from "./signal-guard.js";

describe("refusesSignal", () => {
  it("refuses a real signal to pid 0, to -1 and to the caller's own group", () => {
    for (const sig of ["SIGTERM", "SIGKILL", 9, undefined])
      for (const pid of [0, -1, -4242]) expect(refusesSignal(pid, sig, 4242)).toBe(true);
  });

  it("allows signal 0, another process, another group, and the group itself's leader by pid", () => {
    expect(refusesSignal(0, 0, 4242)).toBe(false);
    expect(refusesSignal(-4242, 0, 4242)).toBe(false);
    expect(refusesSignal(1234, "SIGTERM", 4242)).toBe(false);
    expect(refusesSignal(-1234, "SIGKILL", 4242)).toBe(false);
    expect(refusesSignal(4242, "SIGTERM", 4242)).toBe(false);
  });

  it("refuses what Node turns into 0, -1 or the own group: empty and blank strings, false, [], numeric strings", () => {
    for (const pid of ["", "0", " ", "-0", false, [], [0], "-1", "-4242", [-4242], " -4242 "])
      expect(refusesSignal(pid, "SIGTERM", 4242), JSON.stringify(pid)).toBe(true);
    for (const sig of ["", false, null]) expect(refusesSignal("", sig, 4242)).toBe(true);
  });

  it("leaves alone what Node itself refuses (it throws before signalling) and real other pids given as strings", () => {
    for (const pid of [null, undefined, "abc", 0.5, {}, "4243"])
      expect(refusesSignal(pid, "SIGTERM", 4242), JSON.stringify(pid)).toBe(false);
  });

  it("with the group unknown, still refuses 0 and -1", () => {
    expect(refusesSignal(0, "SIGTERM", undefined)).toBe(true);
    expect(refusesSignal(-1, "SIGTERM", undefined)).toBe(true);
    expect(refusesSignal(-4242, "SIGTERM", undefined)).toBe(false);
  });
});
