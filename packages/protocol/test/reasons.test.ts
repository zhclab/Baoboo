// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { askTruthExact, ASK_TRUTH_LINES, DELIVERY_REASONS } from "../src/index.js";

describe("a line for every stored reason", () => {
  const rows = Object.entries(DELIVERY_REASONS).flatMap(([state, reasons]) =>
    [...new Set<string>(reasons as readonly string[])].map((reason) => [state, reason] as const),
  );
  it.each(rows)("%s.%s has a row of its own", (state, reason) => {
    const row = askTruthExact(state as never, reason);
    expect(row, `${state}.${reason}`).toBeDefined();
    for (const s of [row!.asker, row!.owner, row!.fix]) expect(s.length).toBeGreaterThan(10);
    expect(row!.asker).not.toMatch(/a Baoboo rule stopped/);
  });
});

describe("a row that says the question waits is never an ended state's", () => {
  it("no row of an ended state reads as waiting (the old refused.owner_limit says it was not delivered)", () => {
    const waiting = Object.entries(ASK_TRUTH_LINES)
      .filter(([, r]) => /waits in line|will wait/i.test(r.asker))
      .map(([k]) => k);
    expect(
      waiting.filter((k) => !k.startsWith("queued.") && !k.startsWith("on_computer.")),
    ).toEqual([]);
  });
});

describe("the presence entry keeps own_use_only on the wire", () => {
  it("keeps own_use_only: true and drops anything else", async () => {
    const { PresenceEntrySchema } = await import("../src/conversations.js");
    const base = {
      actor_id: "0190a000-0000-7000-8000-000000000001",
      state: "offline",
      activity: "idle",
    };
    expect(PresenceEntrySchema.parse({ ...base, own_use_only: true }).own_use_only).toBe(true);
    expect(
      PresenceEntrySchema.parse({ ...base, own_use_only: "yes" }).own_use_only,
    ).toBeUndefined();
    expect(PresenceEntrySchema.parse(base).own_use_only).toBeUndefined();
  });
});

describe("the live presence event keeps own_use_only", () => {
  it("keeps own_use_only: true", async () => {
    const { PresenceEventSchema } = await import("../src/events.js");
    const probe = Object.keys(PresenceEventSchema.shape);
    expect(probe.length).toBeGreaterThan(0);
    const payload = PresenceEventSchema.shape.payload;
    const base = {
      actor_id: "0190a000-0000-7000-8000-000000000001",
      state: "offline",
      activity: "idle",
      at: "2026-12-14T19:00:00.000Z",
    };
    expect(payload.parse({ ...base, own_use_only: true }).own_use_only).toBe(true);
    expect(payload.parse(base).own_use_only).toBeUndefined();
  });
});
