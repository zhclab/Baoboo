// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DELIVERY_LIMITS, OWNER_TURN_LIMITS } from "@baoboo/protocol";
import { forkLaneOpen } from "../tasks/fork-point.js";
import type { Presence, RegistryEntry } from "./presence.js";
import { ownerTurnRoute, type OwnerTurnSession } from "./owner-turn.js";

export const OWNER_BUSY_WAIT_MS = 2 * 60_000;
export const OWNER_WAIT_BOUND_MS = DELIVERY_LIMITS.session_busy_ms;

export type OwnerSessionState =
  "open_idle" | "open_busy" | "open_waiting_prompt" | "open_twice" | "closed" | "unknown";

export interface OwnerDeliveryRow {
  host: string;
  version: string;
  live: boolean;
  resume: boolean;
}

export const OWNER_DELIVERY_MEASURED: readonly OwnerDeliveryRow[] = [
  { host: "claude-code", version: "*", live: true, resume: true },
  { host: "codex", version: "*", live: false, resume: true },
];

export type ForkLaneOpen = (
  host: string,
  version: string | undefined,
  state: OwnerSessionState,
) => boolean;
export const forkLaneOpenStub: ForkLaneOpen = () => false;

const NO_ENTRY = { pid: 0, sessionId: "" } as RegistryEntry;
export function ownerStatePresence(state: OwnerSessionState): Presence {
  switch (state) {
    case "open_idle":
      return { state: "open", activity: "idle", entry: NO_ENTRY };
    case "open_busy":
      return { state: "open", activity: "busy", entry: NO_ENTRY };
    case "open_waiting_prompt":
      return {
        state: "open",
        activity: "waiting",
        waitCause: "permission_prompt",
        entry: NO_ENTRY,
      };
    case "open_twice":
      return { state: "open_twice", pids: [] };
    case "closed":
      return { state: "closed" };
    case "unknown":
      return { state: "unknown", why: "unrecognised_status" };
  }
}

export function ownerWaitReason(
  state: OwnerSessionState,
): "busy" | "waiting_prompt" | "open_twice" | "session_state_unknown" {
  return state === "open_busy"
    ? "busy"
    : state === "open_waiting_prompt"
      ? "waiting_prompt"
      : state === "open_twice"
        ? "open_twice"
        : "session_state_unknown";
}

export const ownerForkLaneOpen: ForkLaneOpen = (host, version, state) =>
  forkLaneOpen(host, version, ownerStatePresence(state));

export interface OwnerRouteTables {
  delivery: readonly OwnerDeliveryRow[];
  forkLaneOpen: ForkLaneOpen;
}
export const OWNER_ROUTE_TABLES: OwnerRouteTables = {
  delivery: OWNER_DELIVERY_MEASURED,
  forkLaneOpen: ownerForkLaneOpen,
};

export interface OwnerRouteInput {
  verified: boolean;
  host: string;
  version: string | undefined;
  state: OwnerSessionState;
  waitedMs: number;
  name: string;
  bounds?: { busyWaitMs: number; waitBoundMs: number; verifiedDeadlineMs?: number } | undefined;
}

export type OwnerRoute =
  | { route: "live" }
  | { route: "resume" }
  | {
      route: "wait";
      reason:
        | "busy"
        | "waiting_prompt"
        | "open_twice"
        | "session_state_unknown"
        | "open_elsewhere"
        | "codex_open";
      line?: string;
    }
  | { route: "copy"; line: string }
  | { route: "fail"; line: string };

export const OWNER_WAIT_STATUS: Record<Extract<OwnerRoute, { route: "wait" }>["reason"], string> = {
  busy: "session_busy",
  waiting_prompt: "session_permission",
  open_twice: "open_twice",
  session_state_unknown: "session_state_unknown",
  open_elsewhere: "host_session_open",
  codex_open: "host_session_open",
};

export const copyLineBusy = (name: string): string =>
  `${name} was busy, so this answer comes from a read-only copy of the conversation. Your message is not in the conversation.`;
export const openElsewhereLine = (hostLabel: string): string =>
  `This conversation is open in ${hostLabel}. Baoboo can't answer from it while it is open there yet. Close it there. Baoboo can try again if the request is still waiting and access allows it.`;
export const copyLineTwoWindows = (name: string): string =>
  `${name}'s conversation is open in two windows, so this answer comes from a read-only copy of the conversation. Your message is not in the conversation.`;
export const failLine = (name: string): string =>
  `Your message was not delivered: ${name}'s conversation could not take it for an hour. Send it again when the conversation is free.`;

const HOST_LABEL: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };
const hostLabel = (h: string): string => HOST_LABEL[h] ?? h;

function row(
  t: OwnerRouteTables,
  host: string,
  version: string | undefined,
): OwnerDeliveryRow | undefined {
  return (
    t.delivery.find((r) => r.host === host && version !== undefined && r.version === version) ??
    t.delivery.find((r) => r.host === host && r.version === "*")
  );
}

export function ownerRoute(
  x: OwnerRouteInput,
  t: OwnerRouteTables = OWNER_ROUTE_TABLES,
): OwnerRoute {
  if (x.verified) return verifiedRoute(x, t);
  return unverifiedRoute(x, t);
}

function verifiedRoute(x: OwnerRouteInput, t: OwnerRouteTables): OwnerRoute {
  const r = row(t, x.host, x.version);
  const session: OwnerTurnSession =
    x.state === "closed"
      ? { state: "closed" }
      : x.state === "unknown"
        ? { state: "unknown" }
        : {
            state: "open",
            idle: x.state === "open_idle",
            windows: x.state === "open_twice" ? 2 : 1,
            ...(x.state === "open_waiting_prompt" ? { waitingForPermission: true } : {}),
          };
  const k = ownerTurnRoute({
    host: x.host,
    session,
    liveDelivery: r?.live === true,
    resume: r?.resume === true,
    withinDeadline: x.waitedMs <= (x.bounds?.verifiedDeadlineMs ?? OWNER_TURN_LIMITS.deadline_ms),
  });
  switch (k.kind) {
    case "live":
      return { route: "live" };
    case "resume":
      return { route: "resume" };
    case "wait":
      return {
        route: "wait",
        reason:
          k.why === "permission"
            ? "waiting_prompt"
            : k.why === "two_windows"
              ? "open_twice"
              : k.why === "unknown"
                ? "session_state_unknown"
                : k.why === "open_elsewhere"
                  ? "codex_open"
                  : "busy",
      };
    case "expired":
      return { route: "fail", line: failLine(x.name) };
    case "unsupported":
      return unverifiedRoute({ ...x, verified: false }, t);
  }
}

function unverifiedRoute(x: OwnerRouteInput, t: OwnerRouteTables): OwnerRoute {
  const r = row(t, x.host, x.version);
  const live = r?.live === true;
  const resume = r?.resume === true;
  const copyOpen = (): boolean => t.forkLaneOpen(x.host, x.version, x.state);
  const busyWait = x.bounds?.busyWaitMs ?? OWNER_BUSY_WAIT_MS;
  const bound = x.bounds?.waitBoundMs ?? OWNER_WAIT_BOUND_MS;
  const copyOrWait = (
    line: string,
    reason: Extract<OwnerRoute, { route: "wait" }>["reason"],
  ): OwnerRoute => {
    if (copyOpen()) return { route: "copy", line };
    if (x.waitedMs >= bound) return { route: "fail", line: failLine(x.name) };
    return { route: "wait", reason };
  };
  const openElsewhere = (): OwnerRoute =>
    resume
      ? { route: "wait", reason: "open_elsewhere", line: openElsewhereLine(hostLabel(x.host)) }
      : copyOrWait(copyLineBusy(x.name), "session_state_unknown");
  switch (x.state) {
    case "open_idle":
      if (live) return { route: "live" };
      return openElsewhere();
    case "open_busy":
    case "open_waiting_prompt": {
      const reason = x.state === "open_busy" ? "busy" : "waiting_prompt";
      if (!live) return openElsewhere();
      if (x.waitedMs < busyWait && x.waitedMs < bound) return { route: "wait", reason };
      return copyOrWait(copyLineBusy(x.name), reason);
    }
    case "closed":
      if (resume) return { route: "resume" };
      return copyOrWait(copyLineBusy(x.name), "session_state_unknown");
    case "open_twice":
      return copyOrWait(copyLineTwoWindows(x.name), "open_twice");
    case "unknown":
      return copyOrWait(copyLineBusy(x.name), "session_state_unknown");
  }
}

export class OwnerLines {
  private readonly said = new Set<string>();
  once(wakeId: string, line: string): string | undefined {
    if (this.said.has(wakeId)) return undefined;
    this.said.add(wakeId);
    return line;
  }
  forget(wakeId: string): void {
    this.said.delete(wakeId);
  }
}
