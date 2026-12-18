// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  collectInstallReceipt,
  failedInstallGuidance,
  installResult,
  limitInstallerDrain,
} from "../src/core/install-recovery.js";

describe("installer recovery receipt", () => {
  it("decides ownership for every two-chunk receipt split, output state and termination", () => {
    const start = "baoboo-install-v1\n";
    const good = start + "recovery\n";
    const states = [
      { wire: "", legacy: true, shown: false },
      { wire: start, legacy: false, shown: false },
      { wire: good, legacy: false, shown: true },
      { wire: good.slice(0, -1), legacy: false, shown: false },
      { wire: good.replace("recovery", "success!"), legacy: false, shown: false },
      { wire: good + "recovery\n", legacy: false, shown: false },
      { wire: good + " ".repeat(96), legacy: false, shown: false },
    ] as const;
    let checked = 0;
    for (const { wire, legacy, shown } of states)
      for (const output of ["", "\r\n \t", "progress", "A diagnostic\n"])
        for (const type of ["normal", "signalled", "channel_error"] as const)
          for (const code of [1, 3, 7, 10, null])
            for (let at = 0; at <= wire.length; at++) {
              const r = collectInstallReceipt();
              r.output(Buffer.from(output));
              r.report(Buffer.from(wire.slice(0, at)));
              if (type === "channel_error") r.invalidate();
              r.report(Buffer.from(wire.slice(at)));
              const signal = type === "signalled" ? "SIGTERM" : null;
              const actual = r.outcome(code, signal);
              const advice =
                type !== "channel_error" && shown
                  ? "shown"
                  : type === "normal" && legacy && output.trim()
                    ? "legacy-output"
                    : "missing";
              expect(actual).toEqual({
                code: code ?? 1,
                kind: signal ? "signalled" : "exited",
                advice,
              });
              checked++;
            }
    expect(checked).toBeGreaterThan(10_000);
  });

  it("recognized installers cannot look legacy if they fail before writing their frame", () => {
    const current = collectInstallReceipt("#!/bin/sh\nreport_update baoboo-install-v1\n");
    const legacy = collectInstallReceipt("#!/bin/sh\n# report_update baoboo-install-v1\n");
    for (const receipt of [current, legacy]) receipt.output(Buffer.from("diagnostic"));
    expect(current.outcome(3, null).advice).toBe("missing");
    expect(legacy.outcome(3, null).advice).toBe("legacy-output");
  });

  it.each([false, true])(
    "bounds inherited streams only after exit, with ordinary close: %s",
    (ordinaryClose) => {
      vi.useFakeTimers();
      try {
        const stdin = { destroy: vi.fn() };
        const stdout = { destroy: vi.fn() };
        const receipt = { destroy: vi.fn() };
        const child = Object.assign(new EventEmitter(), { stdio: [stdin, stdout, null, receipt] });
        limitInstallerDrain(child);
        vi.advanceTimersByTime(10_000);
        expect(receipt.destroy).not.toHaveBeenCalled();
        child.emit("exit");
        vi.advanceTimersByTime(999);
        expect(receipt.destroy).not.toHaveBeenCalled();
        if (ordinaryClose) child.emit("close");
        vi.advanceTimersByTime(1);
        expect(stdout.destroy).toHaveBeenCalledTimes(ordinaryClose ? 0 : 1);
        expect(receipt.destroy).toHaveBeenCalledTimes(ordinaryClose ? 0 : 1);
        expect(stdin.destroy).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("a bare numeric adapter result does not own advice and automatic retry stays single", () => {
    expect(failedInstallGuidance(installResult(1), false, true)).toBe(
      "The update didn't finish. Baoboo couldn't verify what the installer changed. To check this copy, run:\n  baoboo doctor",
    );
    expect(failedInstallGuidance({ code: 3, kind: "exited", advice: "shown" }, false, true)).toBe(
      "The update didn't finish.",
    );
  });
});
