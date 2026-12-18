// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { WakeDoneOutcome } from "../core/wakes.js";
import type { ParsedRun } from "./cli-types.js";
import { cutMasked } from "../api/outgoing.js";

export interface RunFacts {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  parsed: ParsedRun;
  recorded?: WakeDoneOutcome;
  cli: string;
  timeoutMinutes: number;
}

export function mapOutcome(f: RunFacts): { outcome?: WakeDoneOutcome; error?: string } {
  if (f.cancelled) return {};
  if (f.recorded === "replied") return { outcome: "replied" };
  if (f.timedOut) return { outcome: "error", error: `timed out after ${f.timeoutMinutes} minutes` };
  if (f.spawnError)
    return { outcome: "error", error: cutMasked(`cannot start ${f.cli}: ${f.spawnError}`, 300) };
  if (f.parsed.failed || f.exitCode !== 0) {
    if (f.recorded === "no_reply") return { outcome: "no_reply" };
    const why =
      f.parsed.error ??
      (f.exitCode === 0
        ? `${f.cli} produced no usable result`
        : `${f.cli} exited with code ${f.exitCode ?? "null"}`);
    return { outcome: "error", error: cutMasked(why, 300) };
  }
  return { outcome: f.recorded ?? "no_reply" };
}
