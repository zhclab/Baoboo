// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { decideAdmission, type AdmissionFacts } from "../src/tasks/admission.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";
import {
  DELIVERY_CLASSES,
  LANE_TABLE,
  PRESENCE_CLASSES,
  WAIT_BOUND_MS,
  classifyDelivery,
  decideLane,
  type DeliveryClass,
  type PresenceClass,
} from "../src/session-bind/lanes.js";
import type { Presence, RegistryEntry } from "../src/session-bind/presence.js";
import { presenceAllowsFork } from "../src/tasks/fork-point.js";
import type { GrantEvaluation } from "../src/session-bind/grants-eval.js";

const BEFORE: Record<PresenceClass, string> = {
  open_starting: "R h R h h h h h h h h h h R R h R",
  open_idle: "R h R L h L h h h h h H h H R h R",
  open_busy: "R h R h h h h h h h h h h R R h R",
  open_shell: "R h R h h h h h h h h h h R R h R",
  open_waiting_prompt: "R h R h h h h h h h h h h R R h R",
  open_waiting_dialog: "R h R h h h h h h h h h h R R h R",
  open_waiting_other: "R h R h h h h h h h h h h R R h R",
  open_headless_run: "R h R h h h h h h h h h h R R h R",
  open_twice: "R h R R R R R R R R R h h R R h R",
  closed: "R h R H h R R H h R R H h H R H H",
  unknown: "R h R R R R R R R R R h h R R h R",
  unchecked_format: "R h R h h h h h h h h h h R R h R",
  unavailable: "R h R h h h h h h h h h h R R h R",
};
const OLD_COLUMNS = DELIVERY_CLASSES.filter(
  (c): c is DeliveryClass => c !== "fork_point" && c !== "codex_fork_point",
);
const letter = { live: "L", headless: "H", hold: "h", refuse: "R" } as const;

describe("nothing but the fork-point columns changed", () => {
  it.each(PRESENCE_CLASSES)("%s: every older column is what it was", (pc) => {
    const now = OLD_COLUMNS.map((dc) => letter[LANE_TABLE[pc][dc]]).join(" ");
    expect(now).toBe(BEFORE[pc]);
  });
  it("the fork-point columns never write into or resume the source", () => {
    for (const pc of PRESENCE_CLASSES)
      for (const dc of ["fork_point", "codex_fork_point"] as const)
        expect(["headless", "hold"]).toContain(LANE_TABLE[pc][dc]);
  });
});

describe("the fork-point columns open only what was measured", () => {
  const open = (dc: DeliveryClass) =>
    PRESENCE_CLASSES.filter((pc) => LANE_TABLE[pc][dc] === "headless");
  it("Claude Code", () => {
    expect(open("fork_point").sort()).toEqual(
      [
        "closed",
        "open_busy",
        "open_idle",
        "open_shell",
        "open_twice",
        "open_waiting_dialog",
        "open_waiting_prompt",
        "unknown",
      ].sort(),
    );
  });
  it("Codex", () => {
    expect(open("codex_fork_point").sort()).toEqual(
      ["closed", "open_busy", "open_idle", "unknown"].sort(),
    );
  });
});

const ctx = {
  rules: BUILTIN_HOST_RULES,
  target: "fork" as const,
  liveAllowed: false,
  resumeAllowed: false,
  liveInFlight: false,
};
const entry: RegistryEntry = {
  pid: 1,
  sessionId: "s",
  status: "busy",
  statusUpdatedAt: 1,
  startedAt: 1,
  kind: "interactive",
  entrypoint: "cli",
  version: "2.1.325",
};
const busy: Presence = { state: "open", activity: "busy", entry };

describe("the old rule applies without a fork point", () => {
  it("a busy Claude Code thread on a version that was not measured waits", () => {
    const d = decideLane(busy, { ...ctx, host: "claude-code", hostVersion: "2.1.325" });
    expect(d.lane).toBe("hold");
    expect(d.cell).toBe("open_busy/fork_nockpt");
  });
  it("a host version outside the checked table holds even with a fork point claimed", () => {
    const d = decideLane(busy, {
      ...ctx,
      host: "claude-code",
      hostVersion: "9.9.9",
      forkPoint: true,
    });
    expect(d.lane).toBe("hold");
    expect(d.cell).toBe("open_busy/unchecked_host");
  });
  it("a Codex thread without a fork point keeps its wait, and refuses at the bound", () => {
    expect(classifyDelivery({ ...ctx, host: "codex", hostVersion: "0.167.1" })).toBe(
      "codex_fork_wait",
    );
    expect(
      classifyDelivery({
        ...ctx,
        host: "codex",
        hostVersion: "0.167.1",
        waitedMs: WAIT_BOUND_MS,
      }),
    ).toBe("codex_fork_waited");
  });
  it("a source that is live-delivered to never uses a fork-point column", () => {
    expect(
      classifyDelivery({
        ...ctx,
        target: "source",
        host: "claude-code",
        hostVersion: "2.1.325",
        forkPoint: true,
      }),
    ).toBe("src_lrf");
  });
});

const grant = (level: "ask" | "codrive" | "sandbox"): GrantEvaluation => ({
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
  presence: busy,
  atCheckpoint: false,
  liveInFlight: false,
  liveAllowed: true,
  resumeAllowed: true,
  waitedMs: 0,
  askSupported: true,
  ...o,
});

describe("admission", () => {
  it("a busy thread with a fork point: Ask runs in a fork", () => {
    const a = decideAdmission(facts({ forkPointReady: true }));
    expect(a.kind === "run" && a.lane).toBe("fork");
  });
  it("co-drive never uses the fork point: a busy thread keeps it waiting", () => {
    expect(decideAdmission(facts({ forkPointReady: true, grant: grant("codrive") })).kind).toBe(
      "hold",
    );
  });
  it("Sandbox never uses the fork point", () => {
    expect(
      decideAdmission(
        facts({ forkPointReady: true, grant: grant("sandbox"), sandboxSupported: true }),
      ).kind,
    ).toBe("hold");
  });

  describe("after /clear or a new conversation", () => {
    const paused = { sourcePaused: true, sourceSwitched: true, forkPointReady: true };
    it("Ask keeps answering from the shared conversation", () => {
      const a = decideAdmission(facts(paused));
      expect(a.kind === "run" && a.lane).toBe("fork");
    });
    it("a revocation still holds: nothing runs", () => {
      const a = decideAdmission(
        facts({ ...paused, grant: { ok: false, reason: "permission_changed", store_state: "ok" } }),
      );
      expect(a.kind).not.toBe("run");
    });
    it("sharing stopped still holds: nothing runs", () => {
      const a = decideAdmission(
        facts({ ...paused, grant: { ok: false, reason: "sharing_stopped", store_state: "ok" } }),
      );
      expect(a.kind).not.toBe("run");
    });
    it("co-drive stays paused", () => {
      const a = decideAdmission(facts({ ...paused, grant: grant("codrive") }));
      expect(a.kind === "hold" && a.reason).toBe("source_switched");
    });
    it("a pause that holds is reported as a wait, never in a phase the server reads as an end (real host, step 19)", () => {
      for (const o of [{ sourceSwitched: false }, { forkPointReady: false }]) {
        const a = decideAdmission(facts({ ...paused, ...o }));
        expect(a.kind).toBe("hold");
        expect(a.kind === "hold" && a.status).toEqual({
          phase: "queued",
          reason: "source_switched",
        });
      }
      const end = decideAdmission(
        facts({ ...paused, forkPointReady: false, waitedMs: WAIT_BOUND_MS }),
      );
      expect(end.kind).toBe("refuse");
    });
    it("a pause that is not a clean conversation switch stays paused", () => {
      const a = decideAdmission(facts({ ...paused, sourceSwitched: false }));
      expect(a.kind === "hold" && a.reason).toBe("source_switched");
    });
    it("without a fork point Ask stays paused, and says why", () => {
      const a = decideAdmission(facts({ ...paused, forkPointReady: false }));
      expect(a.kind === "hold" && a.reason).toBe("source_switched");
    });
  });
});

describe("the Codex fork state under the earlier change's names", () => {
  it("both Codex 'running' whys admit a fork; any other unknown does not", () => {
    expect(presenceAllowsFork("codex", { state: "unknown", why: "host_app_open" })).toBe(true);
    expect(presenceAllowsFork("codex", { state: "unknown", why: "codex_running" })).toBe(true);
    expect(presenceAllowsFork("codex", { state: "unknown", why: "no_process_list" })).toBe(false);
    expect(presenceAllowsFork("claude-code", { state: "unknown", why: "host_app_open" })).toBe(
      false,
    );
  });
});
