// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  OWNER_BUSY_WAIT_MS,
  OWNER_DELIVERY_MEASURED,
  OWNER_ROUTE_TABLES,
  OWNER_WAIT_BOUND_MS,
  copyLineBusy,
  openElsewhereLine,
  copyLineTwoWindows,
  failLine,
  forkLaneOpenStub,
  ownerForkLaneOpen,
  ownerRoute,
  type OwnerRouteInput,
  type OwnerRouteTables,
  type OwnerSessionState,
} from "../src/session-bind/owner-route.js";

const base = (o: Partial<OwnerRouteInput>): OwnerRouteInput => ({
  verified: false,
  host: "claude-code",
  version: "2.1.325",
  state: "open_idle",
  waitedMs: 0,
  name: "Bao",
  ...o,
});
const withCopy: OwnerRouteTables = { ...OWNER_ROUTE_TABLES, forkLaneOpen: () => true };
const noCopy: OwnerRouteTables = { ...OWNER_ROUTE_TABLES, forkLaneOpen: forkLaneOpenStub };
const MIN = 60_000;

describe("the verified: false table, with a copy available", () => {
  const cells: Array<[string, Partial<OwnerRouteInput>, ReturnType<typeof ownerRoute>]> = [
    ["Claude Code, open and idle: live", {}, { route: "live" }],
    ["Claude Code, closed: resume", { state: "closed" }, { route: "resume" }],
    [
      "Codex, closed: resume",
      { host: "codex", version: "0.130.0", state: "closed" },
      { route: "resume" },
    ],
    [
      "Claude Code, busy, 1 min: wait",
      { state: "open_busy", waitedMs: MIN },
      { route: "wait", reason: "busy" },
    ],
    [
      "Claude Code, at a prompt, 1 min: wait",
      { state: "open_waiting_prompt", waitedMs: MIN },
      { route: "wait", reason: "waiting_prompt" },
    ],
    [
      "Claude Code, busy, 2 min: the copy",
      { state: "open_busy", waitedMs: OWNER_BUSY_WAIT_MS },
      { route: "copy", line: copyLineBusy("Bao") },
    ],
    [
      "Claude Code, at a prompt, 3 min: the copy",
      { state: "open_waiting_prompt", waitedMs: 3 * MIN },
      { route: "copy", line: copyLineBusy("Bao") },
    ],
    [
      "Codex, open idle: waits for it to close (never a copy for the owner)",
      { host: "codex", state: "open_idle" },
      { route: "wait", reason: "open_elsewhere", line: openElsewhereLine("Codex") },
    ],
    [
      "Codex, open busy: waits for it to close (never a copy for the owner)",
      { host: "codex", state: "open_busy" },
      { route: "wait", reason: "open_elsewhere", line: openElsewhereLine("Codex") },
    ],
    [
      "two windows: the copy",
      { state: "open_twice" },
      { route: "copy", line: copyLineTwoWindows("Bao") },
    ],
  ];
  for (const [name, o, want] of cells)
    it(name, () => expect(ownerRoute(base(o), withCopy)).toEqual(want));

  it("the open Codex conversation and busy read-only copy explain what happened", () => {
    expect(openElsewhereLine("Codex")).toBe(
      "This conversation is open in Codex. Baoboo can't answer from it while it is open there yet. Close it there. Baoboo can try again if the request is still waiting and access allows it.",
    );
    expect(copyLineBusy("Bao")).toBe(
      "Bao was busy, so this answer comes from a read-only copy of the conversation. Your message is not in the conversation.",
    );
  });
  it("an open Codex thread: no bound of its own, never a copy, never a failure; closed: resume", () => {
    for (const t of [OWNER_ROUTE_TABLES, withCopy])
      for (const waitedMs of [0, OWNER_WAIT_BOUND_MS, 23 * 60 * MIN])
        for (const state of ["open_idle", "open_busy", "open_waiting_prompt"] as const)
          expect(
            ownerRoute(base({ host: "codex", version: "0.130.0", state, waitedMs }), t),
          ).toEqual({
            route: "wait",
            reason: "open_elsewhere",
            line: openElsewhereLine("Codex"),
          });
    expect(ownerRoute(base({ host: "codex", state: "closed" }), withCopy)).toEqual({
      route: "resume",
    });
  });
});

describe("the copy is not available in that state", () => {
  const notLive: Array<Partial<OwnerRouteInput>> = [
    { state: "open_busy", waitedMs: 5 * MIN },
    { state: "open_waiting_prompt", waitedMs: 5 * MIN },
    { state: "open_twice" },
    { state: "unknown" },
  ];
  for (const o of notLive)
    it(`${o.host ?? "claude-code"} ${o.state}: keeps waiting with the true reason, then at 60 minutes says so plainly`, () => {
      expect(ownerRoute(base(o), noCopy)).toMatchObject({ route: "wait" });
      expect(ownerRoute(base({ ...o, waitedMs: OWNER_WAIT_BOUND_MS - 1 }), noCopy)).toMatchObject({
        route: "wait",
      });
      expect(ownerRoute(base({ ...o, waitedMs: OWNER_WAIT_BOUND_MS }), noCopy)).toEqual({
        route: "fail",
        line: failLine("Bao"),
      });
    });
  it("the bound is today's 60-minute busy bound", () => expect(OWNER_WAIT_BOUND_MS).toBe(60 * MIN));
  it("open idle Claude Code and closed sessions are unaffected by the copy", () => {
    expect(ownerRoute(base({}))).toEqual({ route: "live" });
    expect(ownerRoute(base({ state: "closed" }))).toEqual({ route: "resume" });
  });
});

describe("exactly one place, and a copy answer always says so", () => {
  const states: OwnerSessionState[] = [
    "open_idle",
    "open_busy",
    "open_waiting_prompt",
    "open_twice",
    "closed",
    "unknown",
  ];
  it("every state, host, wait and copy availability yields one route; a copy always carries the not-in-the-session line", () => {
    for (const host of ["claude-code", "codex", "claude-desktop", "something-new"])
      for (const state of states)
        for (const waitedMs of [0, MIN, OWNER_BUSY_WAIT_MS, 30 * MIN, OWNER_WAIT_BOUND_MS])
          for (const t of [OWNER_ROUTE_TABLES, withCopy]) {
            const r = ownerRoute(base({ host, state, waitedMs }), t);
            expect(["live", "resume", "wait", "copy", "fail"]).toContain(r.route);
            if (r.route === "copy")
              expect(r.line).toMatch(/Your message is not in the conversation\.$/);
            if (r.route === "live" || r.route === "resume")
              expect(Object.keys(r)).toEqual(["route"]);
          }
  });
  it("an unlisted host can neither take live delivery nor resume", () => {
    expect(ownerRoute(base({ host: "something-new" }))).toMatchObject({ route: "wait" });
    expect(ownerRoute(base({ host: "something-new", state: "closed" }))).toMatchObject({
      route: "wait",
    });
  });
});

describe("it moves up by itself: the table decides, not the host name", () => {
  it("list live delivery for Codex at a version: the open-Codex row becomes live, nothing else changes", () => {
    const t: OwnerRouteTables = {
      ...OWNER_ROUTE_TABLES,
      delivery: [
        ...OWNER_DELIVERY_MEASURED,
        { host: "codex", version: "0.140.0", live: true, resume: true },
      ],
    };
    expect(ownerRoute(base({ host: "codex", version: "0.140.0", state: "open_idle" }), t)).toEqual({
      route: "live",
    });
    expect(
      ownerRoute(base({ host: "codex", version: "0.130.0", state: "open_idle" }), t),
    ).toMatchObject({ route: "wait" });
    expect(
      ownerRoute(base({ host: "codex", version: "0.140.0", state: "open_busy", waitedMs: MIN }), t),
    ).toEqual({
      route: "wait",
      reason: "busy",
    });
  });
  it("take live delivery away from Claude Code in the table: its open row is no longer live", () => {
    const t: OwnerRouteTables = {
      ...OWNER_ROUTE_TABLES,
      delivery: OWNER_DELIVERY_MEASURED.map((r) =>
        r.host === "claude-code" ? { ...r, live: false } : r,
      ),
    };
    expect(ownerRoute(base({}), t)).toMatchObject({ route: "wait" });
  });
});

describe("verified (the earlier change's place): never more than the unverified route", () => {
  it("a verified message: live, resume, waits (busy, prompt, two windows) without a copy, until its deadline", () => {
    for (const t of [OWNER_ROUTE_TABLES, withCopy]) {
      expect(ownerRoute(base({ verified: true }), t)).toEqual({ route: "live" });
      expect(ownerRoute(base({ verified: true, state: "closed" }), t)).toEqual({ route: "resume" });
      expect(
        ownerRoute(base({ verified: true, state: "open_busy", waitedMs: 3 * MIN }), t),
      ).toEqual({ route: "wait", reason: "busy" });
      expect(
        ownerRoute(base({ verified: true, state: "open_waiting_prompt", waitedMs: 3 * MIN }), t),
      ).toEqual({
        route: "wait",
        reason: "waiting_prompt",
      });
      expect(
        ownerRoute(base({ verified: true, state: "open_twice", waitedMs: 3 * MIN }), t),
      ).toEqual({ route: "wait", reason: "open_twice" });
      expect(
        ownerRoute(base({ verified: true, state: "open_busy", waitedMs: 25 * 60 * MIN }), t).route,
      ).toBe("fail");
    }
    for (const t of [OWNER_ROUTE_TABLES, withCopy])
      expect(ownerRoute(base({ verified: true, host: "codex", state: "open_idle" }), t)).toEqual({
        route: "wait",
        reason: "codex_open",
      });
    const codexLive = {
      ...OWNER_ROUTE_TABLES,
      delivery: OWNER_ROUTE_TABLES.delivery.map((d) =>
        d.host === "codex" ? { ...d, live: true } : d,
      ),
    };
    expect(
      ownerRoute(base({ verified: true, host: "codex", state: "open_idle" }), codexLive),
    ).toEqual({
      route: "live",
    });
  });
});

describe("the product table is the earlier change's real forkLaneOpen", () => {
  it("is not the stub", () => {
    expect(OWNER_ROUTE_TABLES.forkLaneOpen).toBe(ownerForkLaneOpen);
    expect(OWNER_ROUTE_TABLES.forkLaneOpen).not.toBe(forkLaneOpenStub);
  });
  it("Claude Code 2.1.325 (a measured fork point), busy past the 2-minute wait: the read-only copy", () => {
    expect(ownerRoute(base({ state: "open_busy", waitedMs: 5 * MIN }))).toEqual({
      route: "copy",
      line: copyLineBusy("Bao"),
    });
  });
  it("Claude Code 2.1.325 open in two windows: the copy, with its own line", () => {
    expect(ownerRoute(base({ state: "open_twice" }))).toEqual({
      route: "copy",
      line: copyLineTwoWindows("Bao"),
    });
  });
  it("no copy where measured none: another version, Codex, an unknown state", () => {
    expect(
      ownerRoute(base({ state: "open_busy", waitedMs: 5 * MIN, version: "2.1.999" })),
    ).toMatchObject({
      route: "wait",
    });
    expect(ownerForkLaneOpen("codex", "0.167.1", "open_busy")).toBe(false);
    expect(ownerForkLaneOpen("claude-code", "2.1.325", "unknown")).toBe(false);
  });
});
