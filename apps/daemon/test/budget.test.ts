// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ASK_CONCURRENT_DEFAULT,
  BUDGET_LIMITS,
  RUN_GUARD_MS,
  type GrantLevel,
} from "@baoboo/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { TaskStore } from "../src/tasks/task-store.js";
import {
  decideAdmission,
  type AdmissionFacts,
  type BudgetVerdict,
} from "../src/tasks/admission.js";
import type { GrantEvaluation } from "../src/session-bind/grants-eval.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";

const HOUR = 3_600_000;
const T0 = 1_800_000_000_000;

let store: Store;
let tasks: TaskStore;
let n = 0;
beforeEach(() => {
  store = new Store(":memory:");
  tasks = new TaskStore(store);
});
afterEach(() => store.close());

const admit = (
  level: GrantLevel,
  now: number,
  o: { charged?: string[]; hop?: number; budget?: "light" | "standard" | "heavy" } = {},
): BudgetVerdict => {
  n += 1;
  return tasks.admit({
    task_id: `t${n}`,
    wake_id: `w${n}`,
    message_id: `m${n}`,
    conversation_id: "c1",
    grantee: o.charged?.[0] ?? "bob",
    origin_human: null,
    level,
    lane: level === "codrive" ? "live" : "fork",
    budget: o.budget ?? "heavy",
    grants: [{ grant_id: "g1", rev: 1 }],
    charged: o.charged ?? ["bob"],
    host: "claude-code",
    host_version: "2.1.325",
    source_session: "s1",
    hop_count: o.hop ?? 0,
    now,
  });
};

describe("TaskStore: no request budget by default; co-drive passes everything but relay steps", () => {
  it("one Ask friend goes past every old number (10/40/150 a day, 60 an hour, 300 a day for the AI): all admitted", () => {
    for (const budget of ["light", "standard", "heavy"] as const)
      for (let i = 0; i < 70; i++)
        expect(admit("ask", T0 + i * 1000, { budget, charged: [`bob-${budget}`] }), budget).toEqual(
          {
            ok: true,
          },
        );
    for (let i = 0; i < 400; i++)
      expect(admit(i % 2 ? "ask" : "sandbox", T0 + HOUR + i * 60_000, { budget: "light" })).toEqual(
        {
          ok: true,
        },
      );
  });

  it("one co-drive friend runs past every old count", () => {
    for (let i = 0; i < 400; i++) expect(admit("codrive", T0 + i * 1000)).toEqual({ ok: true });
  });

  it("the relay steps still stop a relay that is too deep, co-drive included", () => {
    const steps = BUDGET_LIMITS.standard.relay_steps;
    for (const level of ["ask", "codrive"] as const) {
      expect(admit(level, T0, { budget: "standard", hop: steps })).toEqual({ ok: true });
      expect(admit(level, T0, { budget: "standard", hop: steps + 1 })).toEqual({
        ok: false,
        reason: "relay_steps",
      });
    }
    expect(
      tasks.check({ charged: ["bob"], budget: "light", hop_count: 3, now: T0, level: "codrive" }),
    ).toEqual({ ok: false, reason: "relay_steps" });
  });

  it("the defaults are no limit, 3 at a time and no clock but the absolute end", () => {
    for (const p of Object.values(BUDGET_LIMITS)) {
      expect(p.requests_per_person_per_day).toBeNull();
      expect(p.fresh_tokens_per_person_per_day).toBeNull();
      expect(p.concurrent_per_ai).toBe(ASK_CONCURRENT_DEFAULT);
      expect(p.ask_runtime_ms).toBe(RUN_GUARD_MS);
    }
  });
});

const grant = (level: GrantLevel): GrantEvaluation => ({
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
const facts = (level: GrantLevel, budget: BudgetVerdict): AdmissionFacts => ({
  fromPinnedOwner: false,
  grantStore: "ok",
  claims: "yes",
  sourcePaused: false,
  grant: grant(level),
  budget,
  host: "claude-code",
  hostVersion: "2.1.325",
  rules: BUILTIN_HOST_RULES,
  presence: {
    state: "open",
    activity: "idle",
    entry: {
      pid: 4242,
      sessionId: "s1",
      status: "idle",
      statusUpdatedAt: 1,
      startedAt: 1,
      kind: "interactive",
      entrypoint: "cli",
      version: "2.1.325",
    },
  },
  atCheckpoint: true,
  liveInFlight: false,
  liveAllowed: true,
  resumeAllowed: true,
  waitedMs: 0,
  askSupported: true,
});

describe("admission step 4: co-drive", () => {
  const usageReasons = ["budget_tasks", "budget_usage", "ai_hourly", "ai_daily"] as const;
  it("a co-drive delivery is never refused by a request or usage budget", () => {
    for (const reason of usageReasons) {
      const a = decideAdmission(facts("codrive", { ok: false, reason }));
      expect(a.kind, reason).toBe("run");
    }
  });
  it("Ask is refused by every one of them", () => {
    for (const reason of usageReasons) {
      const a = decideAdmission(facts("ask", { ok: false, reason }));
      expect(a.kind, reason).toBe("refuse");
    }
  });
  it("relay steps still refuse co-drive", () => {
    expect(decideAdmission(facts("codrive", { ok: false, reason: "relay_steps" }))).toMatchObject({
      kind: "refuse",
      status: { phase: "limit_reached", reason: "relay_steps" },
    });
  });
});
