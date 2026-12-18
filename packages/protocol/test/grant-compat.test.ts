// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  AiStatusPayloadSchema,
  PostWakeStatusRequestSchema,
  SessionDoneWakeRequestSchema,
  ActivityEntrySchema,
} from "../src/index.js";
import {
  TASK_STATUS_STAGES,
  taskStatus,
  wireDeliveryForServer,
  TaskStateSchema,
  TASK_STATES,
} from "../src/session/grant-tasks.js";
import {
  GRANT_DEVICE_ROUTES,
  GrantIndexReportSchema,
  GrantRequestSchema,
  grantRequiredCapability,
} from "../src/session/grant-wire.js";
import { GRANT_ROUTES } from "../src/session/grant-owner-wire.js";
import * as publicGrants from "../src/grants.js";
import { GRANTS_CAPABILITY } from "../src/session/levels.js";
import type { RouteDef } from "../src/http.js";

const id = "0193a5c2-7b1e-7000-8000-000000000001";
const at = "2026-11-13T12:00:00.000Z";
const oldDeviceStatus = z.object({
  phase: z.enum([
    "working",
    "thinking",
    "replying",
    "waiting_approval",
    "queued",
    "waiting_roster",
    "provider_limit",
    "unreachable",
    "error",
  ]),
  reason: z.string().optional(),
});
const oldDone = z.object({
  outcome: z.enum(["replied", "no_reply", "error", "canceled"]),
  delivery: z
    .enum(["live", "queued_busy", "resume", "held", "stale", "unsupported", "no_reply"])
    .optional(),
});

describe("additive compatibility", () => {
  it("maps every new stage onto a released phase with a legacy state", () => {
    for (const stage of TASK_STATUS_STAGES) {
      const status = taskStatus(stage, true);
      expect(
        AiStatusPayloadSchema.safeParse({
          actor_id: id,
          conversation_id: id,
          message_id: id,
          wake_id: id,
          at,
          detail: null,
          ...status,
        }).success,
        stage,
      ).toBe(true);
      if (!["done", "stopped"].includes(status.phase))
        expect(
          PostWakeStatusRequestSchema.safeParse({
            phase: status.phase,
            reason: status.reason ?? undefined,
          }).success,
          stage,
        ).toBe(true);
      expect(
        oldDeviceStatus.safeParse({
          ...taskStatus(stage, false),
          reason: taskStatus(stage, false).reason ?? undefined,
        }).success,
        stage,
      ).toBe(true);
    }
    expect(taskStatus("waiting_grant", true)).toMatchObject({
      phase: "waiting_roster",
      reason: "grant_needed",
      state: "waiting",
    });
    expect(taskStatus("budget_tasks", true)).toMatchObject({
      phase: "limit_reached",
      reason: "budget_tasks",
    });
    expect(taskStatus("unknown", true)).toMatchObject({ phase: "error", state: "held" });
  });
  it("adds fork and task metadata without changing old requests or labelling a fork as resume", () => {
    expect(
      SessionDoneWakeRequestSchema.safeParse({
        outcome: "replied",
        delivery: "fork",
        level: "ask",
        task_id: id,
        task_state: "replied",
        usage_known: false,
      }).success,
    ).toBe(true);
    expect(
      SessionDoneWakeRequestSchema.parse({ outcome: "no_reply", delivery: "held" }),
    ).toMatchObject({ outcome: "no_reply", delivery: "held" });
    const legacy = { outcome: "replied", delivery: wireDeliveryForServer("fork", false) };
    expect(oldDone.safeParse(legacy).success).toBe(true);
    expect(legacy.delivery).toBeUndefined();
    expect(wireDeliveryForServer("fork", true)).toBe("fork");
    for (const state of TASK_STATES) expect(TaskStateSchema.safeParse(state).success).toBe(true);
    expect(TaskStateSchema.safeParse("future").success).toBe(false);
    expect(
      ActivityEntrySchema.safeParse({
        wake_id: id,
        at,
        sender: null,
        origin_human: null,
        conversation_id: id,
        conversation_type: "dm",
        conversation_name: null,
        delivery: "future_fork",
        outcome: "replied",
      }).success,
    ).toBe(true);
  });
  it("publishes the grant contract through an independent source entry without private modules", () => {
    const root = resolve(import.meta.dirname, "../src/grants.ts");
    const seen = new Set<string>();
    function visit(file: string) {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, "utf8");
      expect(file).not.toMatch(/\/p1\/|\/apps\/|\/http\.ts$/);
      for (const m of src.matchAll(/(?:from\s+|import\s*)["'](\.[^"']+)["']/g))
        visit(resolve(dirname(file), m[1]!.replace(/\.js$/, ".ts")));
    }
    visit(root);
    expect(seen.size).toBeGreaterThan(5);
    expect([...seen].some((f) => f.endsWith("grant-owner-wire.ts"))).toBe(false);
    expect("GRANT_ROUTES" in publicGrants).toBe(false);
    expect("GRANT_OWNER_ROUTES" in publicGrants).toBe(false);
    expect(Object.values(GRANT_DEVICE_ROUTES).map((r) => r.auth)).toEqual([
      "agent",
      "agent",
      "agent",
    ]);
    expect(readdirSync(resolve(import.meta.dirname, "../src/session"))).toContain("grant.ts");
  });
  it("new events require grants capability and do not repurpose session.v1", () => {
    expect(GRANTS_CAPABILITY).toBe("grants.v1");
    for (const type of [
      "grant.request",
      "changes.resolve",
      "agent.grants.updated",
      "grant.request.canceled",
    ])
      expect(grantRequiredCapability(type)).toBe("grants.v1");
    expect(grantRequiredCapability("message.new")).toBeNull();
  });
  it("routes expose only unsigned display data and authenticated requests, never signed grant imports", () => {
    const routes: readonly RouteDef[] = Object.values(GRANT_ROUTES);
    expect(routes).toHaveLength(9);
    expect(Object.values(GRANT_ROUTES).map((r) => r.auth)).toEqual([
      "agent",
      "owner",
      "owner",
      "agent",
      "owner",
      "agent",
      "owner",
      "owner",
      "owner",
    ]);
    const levels = {
      ask: { state: "supported" },
      sandbox: { state: "unsupported" },
      codrive: { state: "unsupported" },
    };
    const report = {
      epoch: 1,
      share_epoch: 1,
      sharing: true,
      host: "claude-code",
      host_version: "2.1.323",
      levels,
      grants: [],
      pending_changes: [],
    };
    expect(GrantIndexReportSchema.safeParse(report).success).toBe(true);
    for (const extra of [
      { doc: "signed-looking" },
      { project_dir: "/private" },
      { message_text: "secret" },
    ])
      expect(GrantIndexReportSchema.safeParse({ ...report, ...extra }).success).toBe(false);
    expect(GrantRequestSchema.safeParse({ action: "ask_level", level: "sandbox" }).success).toBe(
      true,
    );
    expect(
      GrantRequestSchema.safeParse({ action: "ask_level", level: "sandbox", grantee_id: id })
        .success,
    ).toBe(false);
    expect(
      GrantRequestSchema.safeParse({ action: "set", grantee_id: id, budget: "light", level: "ask" })
        .success,
    ).toBe(true);
  });
});
