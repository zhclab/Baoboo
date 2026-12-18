// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  ASK_FOR_FRIENDS,
  GRANT_WAIT_MS,
  decideAdmission,
  hostLevelsFor,
  type AdmissionFacts,
  type BudgetVerdict,
} from "../src/tasks/admission.js";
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

const okGrant = (level: "ask" | "sandbox" | "codrive"): GrantEvaluation => ({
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
const GRANTS: Record<string, GrantEvaluation> = {
  ask: okGrant("ask"),
  codrive: okGrant("codrive"),
  sandbox: okGrant("sandbox"),
  no_grant: { ok: false, reason: "no_grant", store_state: "ok" },
  damaged: { ok: false, reason: "grant_store_unavailable", store_state: "damaged" },
  level_unsupported: { ok: false, reason: "level_unsupported", store_state: "ok" },
  stopped: { ok: false, reason: "sharing_stopped", store_state: "ok" },
  not_allowed: { ok: false, reason: "not_allowed", store_state: "ok" },
};
const BUDGETS: Record<string, BudgetVerdict> = {
  ok: { ok: true },
  tasks: { ok: false, reason: "budget_tasks" },
  usage: { ok: false, reason: "budget_usage" },
};

function facts(o: Partial<AdmissionFacts> = {}): AdmissionFacts {
  return {
    fromPinnedOwner: false,
    grantStore: "ok",
    claims: "yes",
    sourcePaused: false,
    grant: GRANTS.ask!,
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
  };
}

describe("admission table", () => {
  const cells: Array<{ f: AdmissionFacts; a: ReturnType<typeof decideAdmission> }> = [];
  for (const owner of [false, true])
    for (const store of ["missing", "ok", "damaged"] as const)
      for (const claims of ["yes", "no", "unavailable"] as const)
        for (const paused of [false, true])
          for (const [gk, grant] of Object.entries(GRANTS))
            for (const [, budget] of Object.entries(BUDGETS))
              for (const [, presence] of Object.entries(PRESENCES))
                for (const hostVersion of ["2.1.325", "2.1.399", undefined])
                  for (const ckpt of [true, false])
                    for (const waited of [0, WAIT_BOUND_MS, GRANT_WAIT_MS]) {
                      if (store === "missing" && gk !== "no_grant") continue;
                      const f = facts({
                        fromPinnedOwner: owner,
                        grantStore: store,
                        claims,
                        sourcePaused: paused,
                        grant,
                        budget,
                        presence,
                        hostVersion,
                        atCheckpoint: ckpt,
                        waitedMs: waited,
                      });
                      cells.push({ f, a: decideAdmission(f) });
                    }

  it(`decides every one of ${">"}10k cells, and only run/hold/refuse/legacy`, () => {
    expect(cells.length).toBeGreaterThan(10_000);
    for (const c of cells) expect(["run", "hold", "refuse", "legacy"]).toContain(c.a.kind);
  });

  it("legacy only for the owner's own account (the switch) or an AI with no grant store", () => {
    for (const { f, a } of cells)
      if (a.kind === "legacy") expect(f.fromPinnedOwner || f.grantStore === "missing").toBe(true);
    for (const { f, a } of cells)
      if (f.fromPinnedOwner && f.claims === "yes" && !f.sourcePaused)
        expect(a).toEqual({ kind: "legacy", why: "owner" });
    for (const { f, a } of cells)
      if (f.fromPinnedOwner && f.claims === "yes" && f.sourcePaused)
        expect(a.kind !== "legacy" && a.kind !== "run" && a.reason).toBe("source_switched");
    for (const { f, a } of cells) if (f.claims !== "yes") expect(a.kind).not.toBe("legacy");
  });

  it("nothing runs without an ok grant, the session claim, no pause and an open budget (co-drive: no budget but relay steps)", () => {
    for (const { f, a } of cells) {
      if (a.kind !== "run") continue;
      expect(f.grant.ok).toBe(true);
      expect(f.claims).toBe("yes");
      expect(f.sourcePaused).toBe(false);
      if (f.grant.ok && f.grant.level === "codrive")
        expect(f.budget.ok || f.budget.reason !== "relay_steps").toBe(true);
      else expect(f.budget.ok).toBe(true);
      expect(f.grantStore).toBe("ok");
    }
  });

  it("Ask runs only as a fork; the live session is written only for co-drive; sandbox never runs", () => {
    for (const { f, a } of cells) {
      if (a.kind !== "run") continue;
      if (f.grant.ok && f.grant.level === "ask") expect(a.lane).toBe("fork");
      if (a.lane === "live" || a.lane === "resume") expect(a.level).toBe("codrive");
      expect(a.level).not.toBe("sandbox");
    }
  });

  it("an unlisted host version never runs: it holds, then refuses after the bound", () => {
    for (const { f, a } of cells) {
      if (f.hostVersion === "2.1.325") continue;
      expect(a.kind).not.toBe("run");
    }
    const held = decideAdmission(facts({ hostVersion: "2.1.399" }));
    expect(held).toMatchObject({ kind: "hold", reason: "host_unchecked" });
    expect(held.kind === "hold" && held.status).toEqual({
      phase: "queued",
      reason: "host_unchecked",
    });
    const over = decideAdmission(facts({ hostVersion: "2.1.399", waitedMs: WAIT_BOUND_MS }));
    expect(over).toMatchObject({ kind: "refuse", reason: "host_unchecked" });
  });

  it("every hold has a reason and a device phase; past every bound nothing holds", () => {
    const phases = new Set([
      "queued",
      "waiting_roster",
      "unreachable",
      "waiting_approval",
      "working",
    ]);
    for (const { f, a } of cells) {
      if (a.kind === "hold") {
        expect(a.reason).toBeTruthy();
        expect(phases.has(a.status.phase)).toBe(true);
        expect(f.waitedMs).toBeLessThan(GRANT_WAIT_MS);
      }
      if (a.kind === "refuse") {
        expect(a.reason).toBeTruthy();
        expect(a.status.phase).not.toBe("stopped");
      }
    }
  });

  it("rows: identity", () => {
    expect(decideAdmission(facts({ claims: "no" }))).toMatchObject({
      kind: "refuse",
      reason: "source_conflict",
    });
    expect(decideAdmission(facts({ claims: "unavailable" }))).toMatchObject({
      kind: "hold",
      reason: "checking_sharing",
    });
    expect(
      decideAdmission(facts({ claims: "unavailable", waitedMs: WAIT_BOUND_MS })),
    ).toMatchObject({ kind: "refuse", reason: "cannot_check_sharing" });
    expect(decideAdmission(facts({ sourcePaused: true }))).toMatchObject({
      kind: "hold",
      reason: "source_switched",
    });
  });

  it("rows: grant", () => {
    expect(decideAdmission(facts({ grant: GRANTS.no_grant }))).toMatchObject({
      kind: "hold",
      status: { phase: "waiting_roster", reason: "grant_needed" },
    });
    expect(
      decideAdmission(facts({ grant: GRANTS.no_grant, waitedMs: GRANT_WAIT_MS })),
    ).toMatchObject({ kind: "refuse", delivery: "held" });
    expect(decideAdmission(facts({ grantStore: "damaged", grant: GRANTS.damaged }))).toMatchObject({
      kind: "hold",
    });
    expect(decideAdmission(facts({ grant: GRANTS.level_unsupported }))).toMatchObject({
      kind: "refuse",
      status: { phase: "unreachable", reason: "level_unsupported" },
    });
    expect(decideAdmission(facts({ grant: GRANTS.sandbox }))).toMatchObject({
      kind: "refuse",
      reason: "level_unsupported",
    });
    expect(decideAdmission(facts({ grant: GRANTS.stopped }))).toMatchObject({
      kind: "refuse",
      reason: "sharing_stopped",
    });
  });

  it("rows: budget", () => {
    expect(decideAdmission(facts({ budget: BUDGETS.tasks }))).toMatchObject({
      kind: "refuse",
      status: { phase: "limit_reached", reason: "budget_tasks" },
    });
    expect(decideAdmission(facts({ budget: BUDGETS.usage }))).toMatchObject({
      kind: "refuse",
      status: { phase: "limit_reached", reason: "budget_usage" },
    });
  });

  it("rows: presence and lane", () => {
    expect(decideAdmission(facts())).toMatchObject({ kind: "run", lane: "fork", level: "ask" });
    expect(decideAdmission(facts({ presence: PRESENCES.closed }))).toMatchObject({
      kind: "run",
      lane: "fork",
    });
    expect(decideAdmission(facts({ atCheckpoint: false }))).toMatchObject({
      kind: "hold",
      reason: "busy",
    });
    expect(decideAdmission(facts({ atCheckpoint: false, waitedMs: WAIT_BOUND_MS }))).toMatchObject({
      kind: "refuse",
      reason: "no_checkpoint",
    });
    expect(decideAdmission(facts({ presence: PRESENCES.busy }))).toMatchObject({ kind: "hold" });
    expect(decideAdmission(facts({ presence: PRESENCES.twice }))).toMatchObject({ kind: "hold" });
    const cd = { grant: GRANTS.codrive };
    expect(decideAdmission(facts(cd))).toMatchObject({ kind: "run", lane: "live" });
    expect(decideAdmission(facts({ ...cd, presence: PRESENCES.closed }))).toMatchObject({
      kind: "run",
      lane: "resume",
    });
    expect(decideAdmission(facts({ ...cd, liveInFlight: true }))).toMatchObject({
      kind: "hold",
      reason: "earlier_message",
    });
    expect(decideAdmission(facts({ ...cd, presence: PRESENCES.twice }))).toMatchObject({
      kind: "refuse",
      reason: "open_twice",
    });
    expect(decideAdmission(facts({ ...cd, presence: PRESENCES.unknown }))).toMatchObject({
      kind: "refuse",
      reason: "session_state_unknown",
    });
  });

  it("host levels: Ask only on Claude Code on macOS; sandbox nowhere yet; co-drive not on Codex", () => {
    expect(hostLevelsFor("claude-code", "darwin", true).ask.state).toBe("supported");
    expect(hostLevelsFor("claude-code", "darwin").ask.state).toBe(
      ASK_FOR_FRIENDS ? "supported" : "unsupported",
    );
    expect(hostLevelsFor("claude-code", "darwin", false).ask).toEqual({
      state: "unsupported",
      reason: "not_available_yet",
    });
    expect(hostLevelsFor("claude-code", "linux").ask.state).toBe("unsupported");
    expect(hostLevelsFor("codex", "darwin").ask.state).toBe("unsupported");
    expect(hostLevelsFor("claude-desktop", "darwin").ask.state).toBe("unsupported");
    for (const h of ["claude-code", "codex", "claude-desktop"] as const)
      expect(hostLevelsFor(h, "darwin").sandbox.state).toBe("unsupported");
    expect(hostLevelsFor("codex", "darwin").codrive.state).toBe("unsupported");
  });
});
