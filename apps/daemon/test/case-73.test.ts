// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it } from "vitest";
import { localDay, localStamp } from "../src/core/local-time.js";
import { namesOf } from "../src/commands/roster.js";
import { recentAdditions } from "../src/session-bind/roster-audit.js";
import { hostRulesStatusSentence } from "../src/session-bind/host-rules.js";
import type { AgentContext } from "../src/core/agent-context.js";

const TZ0 = process.env.TZ;
afterEach(() => {
  if (TZ0 === undefined) delete process.env.TZ;
  else process.env.TZ = TZ0;
});

describe("days are the owner's own days", () => {
  const AT = "2026-11-12T23:30:00.000Z";
  it("localDay follows the computer's time zone", () => {
    process.env.TZ = "Pacific/Kiritimati";
    expect(localDay(AT)).toBe("2026-11-13");
    process.env.TZ = "Pacific/Pago_Pago";
    expect(localDay(AT)).toBe("2026-11-12");
    expect(localDay("not a time")).toBe("not a time");
  });
  it("recent additions say the owner's day, and two additions on one local day are one sentence", () => {
    const row = (at: string) => ({
      at,
      added: ["a"],
      removed: [],
      counter: 1,
      how: "helper-dialog",
    });
    const rows = [row("2026-11-12T23:30:00.000Z"), row("2026-11-13T00:30:00.000Z")] as never;
    const now = Date.parse("2026-11-14T00:00:00.000Z");
    process.env.TZ = "Pacific/Kiritimati";
    expect(recentAdditions(rows, { now })).toEqual([
      "2 friends were allowed on 2026-11-13 via the Baoboo confirmation window on this computer",
    ]);
    process.env.TZ = "Pacific/Pago_Pago";
    expect(recentAdditions(rows, { now })).toEqual([
      "2 friends were allowed on 2026-11-12 via the Baoboo confirmation window on this computer",
    ]);
  });
  it("the expired-list sentence says the owner's day", () => {
    process.env.TZ = "Pacific/Kiritimati";
    const s = hostRulesStatusSentence({ kind: "expired", expiredAt: Date.parse(AT) } as never);
    expect(s).toContain("expired on 2026-11-13,");
  });
  it("a clock time is local too (no 'UTC')", () => {
    process.env.TZ = "Pacific/Kiritimati";
    expect(localStamp(AT)).toBe("2026-11-13 13:30");
  });
});

describe("past its bound the names lookup stops asking", () => {
  it("the request is aborted and no next page is asked for", async () => {
    let calls = 0;
    let aborted = false;
    const ctx = {
      api: {
        request: (_m: string, _p: string, o: { signal?: AbortSignal }) => {
          calls++;
          return new Promise((_res, rej) => {
            o.signal?.addEventListener("abort", () => {
              aborted = true;
              rej(new Error("aborted"));
            });
          });
        },
      },
    } as unknown as AgentContext;
    const who = await namesOf(ctx, ["0190a1b2-0000-7000-8000-000000000009"], 30);
    await new Promise((r) => setTimeout(r, 50));
    expect(aborted).toBe(true);
    expect(calls).toBe(1);
    expect(who("0190a1b2-0000-7000-8000-000000000009")).toBe(
      "Unknown person (internal ID 0190a1b2-0000-7000-8000-000000000009).",
    );
  });
});
