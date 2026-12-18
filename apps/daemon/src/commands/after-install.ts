// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readLock, type LockInfo } from "../core/lock.js";
import { isOldBaobooHolder, processFacts, type ProcessFacts } from "../core/holder-identity.js";
import { lockFiles, stopOldCopies } from "../core/stop-old-copy.js";
import { stopBackground, type StopResult } from "./background-control.js";
import { restartLoginService } from "./service.js";
import type { RestartObservation } from "./install-readiness.js";

export interface AfterInstallDeps {
  restartService: (
    say: (l: string) => void,
    observe?: (proof: RestartObservation) => void,
  ) => Promise<"restarted" | "needed" | "failed" | "none">;
  observe?: (proof: RestartObservation) => void;
  holder: (file: string) => LockInfo | undefined;
  identify: (pid: number) => Promise<ProcessFacts>;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  stopCurrent: (out: (l: string) => void) => Promise<StopResult>;
  waitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export const STOPPED_OLD =
  "The copy of Baoboo that was running (the old version) has stopped. To start the new version, run:\n  baoboo run";
export const NOT_STOPPED_OLD =
  "An old copy of Baoboo is still running. Stop it (press Ctrl-C in the Terminal window where it runs, or restart this computer), then run:\n  baoboo run";

export async function restartAfterInstall(
  home: string,
  out: (l: string) => void,
  over: Partial<AfterInstallDeps> = {},
): Promise<number> {
  const d: AfterInstallDeps = {
    restartService: (say, observe) =>
      restartLoginService(undefined, {
        say,
        home,
        why: "restart",
        ...(observe ? { observe } : {}),
      }),
    holder: readLock,
    identify: processFacts,
    kill: (pid, s) => process.kill(pid, s),
    stopCurrent: (o) => stopBackground(home, { out: o }),
    ...over,
  };
  let said = false;
  const say = (l: string): void => {
    said = true;
    out(l);
  };
  const proof: { value?: RestartObservation } = {};
  const r = await d
    .restartService(
      say,
      d.observe
        ? (value) => {
            proof.value = value;
          }
        : undefined,
    )
    .catch(() => (d.observe ? ("failed" as const) : ("none" as const)));
  if (proof.value?.kind === "refused") {
    d.observe?.(proof.value);
    return 1;
  }
  if (r === "restarted") {
    d.observe?.({ kind: "requested" });
    if (!said) out("The background job restarted.");
    return 0;
  }
  if (r === "failed") {
    d.observe?.({ kind: "refused", reason: "failed" });
    return 1;
  }
  const files = lockFiles(home);
  const holders = files.map((f) => d.holder(f)).filter((h): h is LockInfo => !!h);
  if (!holders.length) {
    d.observe?.({ kind: "none" });
    return 0;
  }
  if (!holders.some((h) => !h.kernel && h.pid > 0)) {
    const s = await d.stopCurrent(out).catch(() => "timeout" as const);
    if (s === "stopped" || s === "none") {
      if (s === "stopped") out(STOPPED_OLD);
      d.observe?.({ kind: s });
      return 0;
    }
    out(NOT_STOPPED_OLD);
    d.observe?.({ kind: "refused", reason: "not_stopped" });
    return 1;
  }
  if ((await stopOldCopies(home, d, "all")) !== "stopped") {
    out(NOT_STOPPED_OLD);
    d.observe?.({ kind: "refused", reason: "not_stopped" });
    return 1;
  }
  out(STOPPED_OLD);
  d.observe?.({ kind: "stopped" });
  return 0;
}

export { isOldBaobooHolder };
