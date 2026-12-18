// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AGENT_SETTINGS_DEFAULTS,
  AgentSettingsPatchSchema,
  AgentSettingsSchema,
  AI_STATUS_ACTIVE,
  AI_STATUS_DEVICE_PHASES,
  AI_STATUS_PHASES,
  AiStatusPayloadSchema,
  PostWakeStatusRequestSchema,
  RELAY_LOOP_RULE,
  STATUS_ROUTES,
  isActiveAiStatus,
} from "../src/index.js";
import { expectEvery } from "../../../apps/daemon/test/every.js";

const id = "0193a5c2-7b1e-7000-8000-000000000001";
const base = {
  actor_id: id,
  conversation_id: id,
  message_id: id,
  wake_id: null,
  reason: null,
  detail: null,
  at: "2026-11-11T10:00:00.000Z",
  state: "clear",
};

describe("status payload", () => {
  it("accepts every phase, tolerates an unknown one, and refuses a bad reason or a long detail", () => {
    for (const phase of AI_STATUS_PHASES)
      expect(AiStatusPayloadSchema.safeParse({ ...base, phase }).success).toBe(true);
    expect(AiStatusPayloadSchema.safeParse({ ...base, phase: "from_the_future" }).success).toBe(
      true,
    );
    expect(
      AiStatusPayloadSchema.safeParse({ ...base, phase: "error", reason: "Bad Reason" }).success,
    ).toBe(false);
    expect(
      AiStatusPayloadSchema.safeParse({ ...base, phase: "error", detail: "x".repeat(121) }).success,
    ).toBe(false);
  });
  it("host-neutral: no phase carries a host or vendor name", () => {
    expect(AI_STATUS_PHASES.join(" ")).not.toMatch(
      /claude|codex|chatgpt|deepseek|openai|anthropic/i,
    );
    expectEvery(AI_STATUS_ACTIVE, isActiveAiStatus, "active AI statuses");
    expect(isActiveAiStatus("offline")).toBe(false);
  });
});

describe("device report", () => {
  it("a device may report only what it can know; the server-derived phases are refused", () => {
    for (const phase of AI_STATUS_DEVICE_PHASES)
      expect(PostWakeStatusRequestSchema.safeParse({ v: 1, phase }).success).toBe(true);
    for (const phase of ["delivered", "done", "offline", "paused", "stopped", "timed_out", "clear"])
      expect(PostWakeStatusRequestSchema.safeParse({ v: 1, phase }).success, phase).toBe(false);
    expect(
      PostWakeStatusRequestSchema.safeParse({ v: 1, phase: "error", detail: "ok" }).success,
    ).toBe(true);
  });
  it("routes", () => {
    expect(STATUS_ROUTES.wake_status_post.path).toBe("/v1/wakes/{id}/status");
    expect(STATUS_ROUTES.conversation_ai_status_get.path).toBe("/v1/conversations/{id}/ai-status");
    expect(STATUS_ROUTES.relay_stop.path).toBe("/v1/conversations/{id}/relay-stop");
  });
});

describe("relay settings", () => {
  it("default to the chat's limit; custom needs a 1..100 number; unknown modes are tolerated when read, refused when written", () => {
    expect(AGENT_SETTINGS_DEFAULTS).toMatchObject({ relay_limit: "default", relay_rounds: null });
    expect(AgentSettingsSchema.parse({}).relay_limit).toBe("default");
    expect(AgentSettingsSchema.safeParse({ relay_limit: "from_the_future" }).success).toBe(true);
    expect(
      AgentSettingsPatchSchema.safeParse({ relay_limit: "custom", relay_rounds: 3 }).success,
    ).toBe(true);
    for (const bad of [{ relay_rounds: 0 }, { relay_rounds: 101 }, { relay_limit: "many" }])
      expect(AgentSettingsPatchSchema.safeParse(bad).success).toBe(false);
    expect(RELAY_LOOP_RULE.repeat_max).toBeGreaterThanOrEqual(2);
  });
});
