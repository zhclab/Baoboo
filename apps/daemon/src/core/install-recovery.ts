// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readinessGuidance } from "../commands/install-readiness.js";

export const INSTALL_REPORT_ENV = { BAOBOO_UPDATE_REPORT: "1" } as const;
const INSTALL_REPORT = "baoboo-install-v1\n";
const ADVICE_REPORT = INSTALL_REPORT + "recovery\n";

export type InstallRun = {
  code: number;
  kind: "exited" | "signalled" | "launch_failed";
  advice: "shown" | "legacy-output" | "missing";
};

export function installResult(result: number | InstallRun): InstallRun {
  return typeof result === "number" ? { code: result, kind: "exited", advice: "missing" } : result;
}

export function collectInstallReceipt(script = "") {
  const expectsReceipt = /^report_update baoboo-install-v1\r?$/m.test(script);
  let legacyOutput = false;
  let report = "";
  let invalid = false;
  return {
    output(bytes: Buffer) {
      if (!legacyOutput)
        legacyOutput = bytes.some((byte) => byte !== 32 && !(byte >= 9 && byte <= 13));
    },
    report(bytes: Buffer) {
      if (invalid) return;
      if (report.length + bytes.length > ADVICE_REPORT.length) {
        invalid = true;
        return;
      }
      report += bytes.toString("latin1");
      if (!ADVICE_REPORT.startsWith(report)) invalid = true;
    },
    invalidate() {
      invalid = true;
    },
    outcome(code: number | null, signal: NodeJS.Signals | null): InstallRun {
      const advice =
        invalid || (report !== "" && report !== ADVICE_REPORT)
          ? "missing"
          : report === ADVICE_REPORT
            ? "shown"
            : !signal && !expectsReceipt && legacyOutput
              ? "legacy-output"
              : "missing";
      return { code: code ?? 1, kind: signal ? "signalled" : "exited", advice };
    },
  };
}

export function limitInstallerDrain(child: {
  stdio: readonly ({ destroy(): unknown } | null | undefined)[];
  once(event: "exit" | "close", listener: () => void): unknown;
}): void {
  let drain: NodeJS.Timeout | undefined;
  child.once("exit", () => {
    drain = setTimeout(() => {
      for (const pipe of child.stdio.slice(1)) pipe?.destroy();
    }, 1_000);
    drain.unref();
  });
  child.once("close", () => clearTimeout(drain));
}

export function failedInstallGuidance(
  result: InstallRun,
  force = false,
  automatic = false,
): string {
  const lead = automatic ? "The update didn't finish." : "The update did not finish.";
  if (result.advice !== "missing") return lead;
  if (result.kind === "launch_failed" && !automatic)
    return (
      "Baoboo couldn't start the installer. To try again, run:\n  baoboo update" +
      (force ? " --force" : "")
    );
  return readinessGuidance({
    handoff: false,
    action: "doctor",
    sentence:
      result.kind === "signalled"
        ? "The installer was interrupted. Baoboo couldn't verify what changed."
        : `${lead} Baoboo couldn't verify what the installer changed.`,
    prefix: "To check this copy, run:",
  });
}
