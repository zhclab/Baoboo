// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { GateRefusal } from "../core/migrate/gate.js";
import { shellQuoted } from "./app-entry.js";
import { OLD_COPY_STOP_KEY, OLD_COPY_TERMINAL } from "../core/update-words.js";

export type ReadinessObservation =
  | { code: 0; reason: "ready"; version: string }
  | { code: 1; reason: "no_reply" }
  | { code: 2; reason: "other_version"; version: string }
  | { code: 3; reason: "starting" }
  | {
      code: 4;
      reason:
        | "holder"
        | "draining"
        | "migration"
        | "restore"
        | "socket_failed"
        | "protocol"
        | "not_allowed"
        | "unverified";
    }
  | { code: 7; reason: GateRefusal["reason"]; refusal: GateRefusal }
  | { code: 8; reason: "inconclusive" };

export type ReadyCode = ReadinessObservation["code"];
export type SetupMode =
  "service" | "manual" | "pairing" | "migration" | "linux" | "check" | "install-only" | "restart";
export type ServiceRefusal =
  | "no_screen"
  | "foreign"
  | "other_copy"
  | "declined"
  | "refused"
  | "unsupported"
  | "unknown"
  | "gave_up"
  | "failed";
export type RestartRefusal = ServiceRefusal | "busy" | "not_stopped";
export type RestartObservation =
  | { kind: "requested" }
  | { kind: "stopped" }
  | { kind: "none" }
  | { kind: "refused"; reason: RestartRefusal; detail?: string };

type Attempt = "no" | "yes" | "failed" | "stopped";
type Outcome =
  | ReadinessObservation
  | { code: 5; reason: "not_installed" }
  | { code: 6; reason: "migration_failed" }
  | { code: 9; reason: "handoff_failed" }
  | { code: 0 | 2; reason: "ready" | "other_version"; version?: string };
type Action =
  | "none"
  | "service install"
  | "service status"
  | "service restart"
  | "run"
  | "run --stop"
  | "status --ready"
  | "setup"
  | "doctor"
  | "page"
  | "migrate"
  | "guard";

const modes: readonly SetupMode[] = [
  "service",
  "manual",
  "pairing",
  "migration",
  "linux",
  "check",
  "install-only",
  "restart",
];
const actions: Record<Outcome["code"], readonly Action[]> = {
  0: ["none", "none", "none", "doctor", "none", "none", "none", "none"],
  1: ["service install", "run", "setup", "service install", "run", "status --ready", "none", "run"],
  2: Array(8).fill("run --stop"),
  3: Array(8).fill("status --ready"),
  4: Array(8).fill("status --ready"),
  5: Array(8).fill("page"),
  6: Array(8).fill("migrate"),
  7: Array(8).fill("guard"),
  8: Array(8).fill("status --ready"),
  9: Array(8).fill("setup"),
};
const heldSentence: Record<Extract<ReadinessObservation, { code: 4 }>["reason"], string> = {
  holder: "Baoboo started but isn't answering. Give it a moment, then check again.",
  draining: "Baoboo answered, but is finishing work before it stops or restarts.",
  migration:
    "Baoboo is still updating and isn't answering yet. Give it a moment, then check again.",
  restore:
    "Baoboo is still restoring your data and isn't answering yet. Give it a moment, then check again.",
  socket_failed: "Baoboo is running but not answering this check.",
  protocol: "Baoboo couldn't verify an answer from its background program.",
  not_allowed: "Baoboo couldn't verify an answer from its background program.",
  unverified: "Baoboo couldn't verify an answer from its background program.",
};
const serviceRecovery: Partial<Record<RestartRefusal, readonly [Action, string]>> = {
  no_screen: [
    "service install",
    "Baoboo couldn't check or start its login item here. Log in on the Mac's own screen and open Terminal there.",
  ],
  foreign: ["service status", "Baoboo left a login item it did not make alone."],
  other_copy: [
    "service status",
    "The login item points to another copy of Baoboo or another data folder. It was left alone.",
  ],
  unknown: ["service status", "Baoboo couldn't verify the login item."],
  gave_up: ["service status", "The service manager stopped restarting Baoboo."],
  refused: [
    "service install",
    "Baoboo did not change its login item. Use your own Terminal without sudo.",
  ],
};

const restartServiceRecovery: Partial<Record<RestartRefusal, readonly [Action, string]>> = {
  ...serviceRecovery,
  no_screen: [
    "service restart",
    "Baoboo could not restart its login item here. Log in on the Mac's own screen and open Terminal there.",
  ],
  refused: [
    "service restart",
    "Baoboo did not change its login item. Use your own Terminal without sudo.",
  ],
  busy: [
    "status --ready",
    "Baoboo did not answer the restart request in time, so a restart was not confirmed.",
  ],
  not_stopped: [
    "run",
    `An earlier copy of Baoboo may still be running. Stop it in ${OLD_COPY_TERMINAL} (${OLD_COPY_STOP_KEY}), or restart this computer, before starting this copy.`,
  ],
  failed: ["service status", "Baoboo could not restart its login item."],
};

export const INCONCLUSIVE = { code: 8, reason: "inconclusive" } as const;
export const NO_REPLY = { code: 1, reason: "no_reply" } as const;
export const readinessVersion = (v: string): boolean =>
  v.length <= 128 && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$(?![\s\S])/.test(v);

export function serviceReportDetail(detail: string): string {
  return detail
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 240);
}

export function readinessReport(
  observation: ReadinessObservation,
  channel: "readiness" | "service" = "readiness",
): string {
  const { code, reason } = observation;
  const version = "version" in observation ? observation.version : "-";
  const restoreTo = code === 7 ? (observation.refusal.restoreTo ?? "-") : "-";
  return [`baoboo-${channel}-v1`, code, reason, version, restoreTo].join(" ");
}

export function readinessDecision(
  observation: Outcome,
  mode: SetupMode,
  options: {
    token?: boolean;
    expected?: string;
    attempt?: Attempt;
    service?: RestartRefusal;
    canHandoff?: boolean;
  } = {},
): {
  action: Action;
  sentence: string;
  expected?: string;
  continuation?: string;
  prefix?: string;
  pageCopy?: string;
  handoff: boolean;
} {
  const { code } = observation;
  if (code === 7) return { action: "guard", sentence: observation.refusal.message, handoff: false };
  if (mode === "service" && (options.service === "declined" || options.service === "unsupported"))
    mode = code === 0 && options.token ? "pairing" : "manual";
  const actual = "version" in observation ? observation.version : undefined;
  const service = options.service && serviceRecovery[options.service];
  const laterReadinessCheck = code === 3 || code === 4 || (mode === "service" && code === 8);
  const restartCause =
    mode === "restart" &&
    options.service &&
    (code === 1 || code === 2 || laterReadinessCheck || code === 8)
      ? restartServiceRecovery[options.service]
      : undefined;
  const serviceCause =
    mode === "service" && (code <= 2 || laterReadinessCheck) ? service : undefined;
  const special = restartCause ?? serviceCause;
  const restartPending =
    mode === "restart" && code === 1 && options.attempt === "yes" && !options.service;
  let action =
    laterReadinessCheck || restartPending
      ? "status --ready"
      : (special?.[0] ?? actions[code][modes.indexOf(mode)]!);
  const wantsHandoff =
    !special &&
    ((code === 0 && (mode === "service" || mode === "pairing")) ||
      (code === 1 && mode === "pairing"));
  const handoff = wantsHandoff && options.canHandoff !== false;
  if (code === 0 && wantsHandoff && !handoff) action = "setup";
  if (options.token && action === "setup") action = "page";
  const otherVersion = actual
    ? `Version ${actual} of Baoboo is still answering${options.expected ? `, not ${options.expected}` : ""}.`
    : "Another version of Baoboo is still answering, not this one.";
  const observedSentence = [
    actual ? `Baoboo is ready (version ${actual}).` : "Baoboo is ready.",
    restartPending
      ? "A restart was requested, but this version has not answered yet."
      : mode === "service" && options.attempt === "failed"
        ? "Baoboo couldn't load its background job."
        : mode === "manual" && options.attempt === "stopped"
          ? "Baoboo was stopped for the update."
          : mode === "service" && options.attempt === "yes"
            ? "Baoboo did not finish starting. It is not answering yet."
            : mode === "manual" || mode === "linux" || mode === "restart"
              ? "Baoboo is not running in the background."
              : "Baoboo is not answering yet.",
    otherVersion,
    "Baoboo is still starting and has not answered yet.",
    code === 4 ? heldSentence[observation.reason] : "",
    "This copy of Baoboo is not installed or is incomplete.",
    "Your Baoboo data from the earlier version is not updated yet, so the new version cannot start.",
    "",
    "Baoboo couldn't verify whether the background program is ready.",
    "Setup did not finish.",
  ][code]!;
  const sentence =
    special && (laterReadinessCheck || code === 2)
      ? observedSentence + " " + special[1]
      : (special?.[1] ?? observedSentence);
  return {
    action,
    sentence,
    handoff,
    ...(code === 6 ? { prefix: "To finish, run:" } : {}),
    ...(code === 9 && action === "setup" ? { prefix: "To try again, run:" } : {}),
    ...(code === 1 && mode === "manual" && options.attempt === "stopped"
      ? { prefix: "To start it again, run:" }
      : {}),
    ...(code === 9 && action === "page"
      ? {
          pageCopy:
            "Couldn't finish connecting this Mac. Copy the command again from the Baoboo page and paste it here.",
        }
      : {}),
    ...(action === "status --ready" && options.expected ? { expected: options.expected } : {}),
    ...(code === 6
      ? { continuation: "Then paste the install command again." }
      : options.token && action !== "none" && action !== "page" && action !== "setup"
        ? {
            continuation:
              action === "run --stop"
                ? "Once the other copy has stopped, paste the install command from the Baoboo page again."
                : "Once Baoboo is ready, paste the install command from the Baoboo page again.",
          }
        : {}),
  };
}

export function restartRecovery(
  proof: Extract<RestartObservation, { kind: "refused" }>,
  expected?: string,
): ReturnType<typeof readinessDecision> {
  return readinessDecision(INCONCLUSIVE, "restart", {
    service: proof.reason,
    ...(expected ? { expected } : {}),
  });
}

export function readinessGuidance(decision: ReturnType<typeof readinessDecision>): string {
  const { action, sentence, expected, continuation, prefix, pageCopy } = decision;
  if (action === "none" || action === "guard") return sentence;
  if (action === "page")
    return pageCopy ?? `${sentence} Paste the install command from the Baoboo page again.`;
  const command = `baoboo ${action}${expected ? ` --expect ${shellQuoted(expected)}` : ""}`;
  return `${sentence} ${prefix ?? (action === "run --stop" ? "Stop the other copy first:" : "Next, run:")}\n  ${command}${continuation ? `\n${continuation}` : ""}`;
}

export function loginServiceGuidance(reason?: ServiceRefusal): string {
  const recovery = reason && serviceRecovery[reason];
  return readinessGuidance({
    action: recovery ? recovery[0] : "service install",
    sentence: recovery
      ? `Baoboo is running now. ${recovery[1]}`
      : "Baoboo is running now, but setup could not confirm that it starts when you log in.",
    handoff: false,
  });
}

export async function waitForReadiness(o: {
  probe: (ms: number) => Promise<ReadinessObservation>;
  wait: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<ReadinessObservation> {
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const end = now() + 30_000;
  let last: ReadinessObservation = INCONCLUSIVE;
  for (;;) {
    const left = end - now();
    if (left <= 0) return last;
    const next = await o.probe(Math.min(1500, left));
    if (now() >= end) return last;
    if (next.code !== 8) last = next;
    if (
      next.code !== 3 &&
      !(next.code === 4 && (next.reason === "holder" || (next.reason === "draining" && o.wait))) &&
      !((next.code === 1 || next.code === 8) && o.wait)
    )
      return last;
    await sleep(Math.min(1000, end - now()));
  }
}
