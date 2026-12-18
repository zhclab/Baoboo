// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { deliveryStateFromLegacy, isTerminalDelivery } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { decideAdmission, type AdmissionFacts } from "../src/tasks/admission.js";
import type { GrantEvaluation } from "../src/session-bind/grants-eval.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";
import { WAIT_BOUND_MS } from "../src/session-bind/lanes.js";
import type { Presence, RegistryEntry } from "../src/session-bind/presence.js";

const entry = (status: string): RegistryEntry => ({
  pid: 4242,
  sessionId: "s1",
  status,
  statusUpdatedAt: 1,
  startedAt: 1,
  kind: "interactive",
  entrypoint: "cli",
  version: "2.1.325",
});
const PRESENCES: Record<string, Presence> = {
  idle: { state: "open", activity: "idle", entry: entry("idle") },
  busy: { state: "open", activity: "busy", entry: entry("busy") },
  starting: { state: "open", activity: "starting", entry: entry("starting") },
  waiting: {
    state: "open",
    activity: "waiting",
    waitingFor: "permission prompt",
    waitCause: "permission_prompt",
    entry: entry("waiting"),
  },
  closed: { state: "closed" },
  twice: { state: "open_twice", pids: [1, 2] },
  unknown: { state: "unknown", why: "registry_unreadable" },
  unavailable: { state: "unavailable" },
};
const grant = (level: "ask" | "codrive"): GrantEvaluation => ({
  ok: true,
  level,
  budget: "standard",
  tool_network: false,
  grants: [{ grant_id: "g1", rev: 1 }],
  charged_actors: ["bob"],
  epoch: 2,
  share_epoch: 1,
  rev_seq: 0,
  store_state: "ok",
});
const facts = (o: Partial<AdmissionFacts>): AdmissionFacts => ({
  fromPinnedOwner: false,
  grantStore: "ok",
  claims: "yes",
  sourcePaused: false,
  grant: grant("ask"),
  budget: { ok: true },
  host: "claude-code",
  hostVersion: "2.1.325",
  rules: BUILTIN_HOST_RULES,
  presence: PRESENCES.idle!,
  atCheckpoint: true,
  liveInFlight: false,
  liveAllowed: true,
  resumeAllowed: true,
  waitedMs: 0,
  ...o,
});
const serverState = (s: { phase: string; reason?: string | null }) =>
  deliveryStateFromLegacy({
    type: "status",
    phase: s.phase as never,
    reason: s.reason ?? null,
    started: false,
  }).state;

describe("a lane hold is reported as waiting, never as an end", () => {
  it("the proof: a fork while the closed session reads 'unknown' (just after /exit)", () => {
    const a = decideAdmission(facts({ presence: PRESENCES.unknown! }));
    expect(a.kind).toBe("hold");
    if (a.kind !== "hold") return;
    expect(a.status.reason).toBe("session_state_unknown");
    expect(isTerminalDelivery(serverState(a.status))).toBe(false);
  });
  it("every lane hold (each presence, Ask and co-drive, with and without a checkpoint, before the bound)", () => {
    let holds = 0;
    for (const [pk, presence] of Object.entries(PRESENCES))
      for (const level of ["ask", "codrive"] as const)
        for (const atCheckpoint of [true, false])
          for (const liveInFlight of [false, true])
            for (const waitedMs of [0, WAIT_BOUND_MS - 1]) {
              const a = decideAdmission(
                facts({ presence, grant: grant(level), atCheckpoint, liveInFlight, waitedMs }),
              );
              if (a.kind !== "hold") continue;
              holds++;
              const st = serverState(a.status);
              expect(
                isTerminalDelivery(st),
                `${pk}/${level}/ckpt=${atCheckpoint}/inflight=${liveInFlight}: ${a.status.phase}/${a.status.reason} -> ${st}`,
              ).toBe(false);
            }
    expect(holds).toBeGreaterThan(10);
  });
  it("at the bound the same cell is a refusal with its reason (the end the sender sees)", () => {
    const a = decideAdmission(facts({ presence: PRESENCES.unknown!, waitedMs: WAIT_BOUND_MS }));
    expect(a.kind).toBe("refuse");
    if (a.kind !== "refuse") return;
    expect(isTerminalDelivery(serverState(a.status))).toBe(true);
  });
});
