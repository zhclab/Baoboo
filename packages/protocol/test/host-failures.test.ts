// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AgentDeliveryResponseSchema,
  BLOCKING_HOST_FAILURES,
  DELIVERY_REASONS,
  HOST_FAILURES,
  HOST_FAILURE_FORBIDDEN_WORDS,
  HOST_FAILURE_REASONS,
  ReadinessSchema,
  isHostFailureReason,
} from "../src/index.js";

describe("HOST_FAILURES", () => {
  it("every reason has a plain full line and an owner fix; none says crashed or an internal word, none names a vendor", () => {
    for (const r of HOST_FAILURE_REASONS) {
      const i = HOST_FAILURES[r];
      expect(r).toMatch(/^[a-z0-9_]{1,40}$/);
      for (const t of [r, i.full, i.ownerFix])
        expect(t, r).not.toMatch(HOST_FAILURE_FORBIDDEN_WORDS);
      expect(i.full, r).not.toMatch(
        /claude|codex|antigravity|openai|anthropic|google|gemini|\byou\b/i,
      );
      expect(i.full.length, r).toBeLessThanOrEqual(120);
      expect(i.resend === "now", r).toBe(i.heals);
    }
    expect(isHostFailureReason("model_unavailable")).toBe(true);
    expect(isHostFailureReason("crashed")).toBe(false);
  });

  it("only a verdict on the host blocks the next message; a hook or a full disk never does", () => {
    expect([...BLOCKING_HOST_FAILURES].sort()).toEqual(
      [
        "host_config",
        "host_needs_setup",
        "host_unchecked",
        "model_unavailable",
        "signed_out",
      ].sort(),
    );
    for (const r of BLOCKING_HOST_FAILURES) expect(HOST_FAILURES[r].heals, r).toBe(false);
    expect(HOST_FAILURES.hook_blocked.blocksHost).toBe(false);
    expect(HOST_FAILURES.disk_full.blocksHost).toBe(false);
    expect(HOST_FAILURES.host_missing.blocksHost).toBe(false);
  });

  it("each reason is a known delivery reason for failed and for not_delivered", () => {
    for (const r of HOST_FAILURE_REASONS) {
      expect(DELIVERY_REASONS.failed as readonly string[]).toContain(r);
      expect(DELIVERY_REASONS.not_delivered as readonly string[]).toContain(r);
    }
  });

  it("readiness and the owner page carry the new values; an older reader's unknown value stays tolerant", () => {
    const r = ReadinessSchema.parse({
      receivers: { live: 0, headless: "model_unavailable", headless_reason: "model_unavailable" },
      program: "service",
      service_installed: true,
      version: "0.3.0",
    });
    expect(r.receivers).toMatchObject({
      headless: "model_unavailable",
      headless_reason: "model_unavailable",
    });
    expect(
      ReadinessSchema.parse({
        receivers: { live: 0, headless: "something_newer", headless_reason: "Bad Reason!" },
        program: "service",
        service_installed: true,
        version: "0.3.0",
      }).receivers,
    ).toEqual({ live: 0, headless: "unknown" });
    const page = AgentDeliveryResponseSchema.parse({
      v: 1,
      program: { state: "service", since: null },
      can_answer: { state: "needs_fix", reason: "hook_blocked" },
      waiting: { count: 0, oldest_at: null, items: [] },
    });
    expect(page.can_answer).toEqual({ state: "needs_fix", reason: "hook_blocked" });
  });
});

describe("RAHOOKS a refused cli_args has its own reason and a next step that is true", () => {
  const h = HOST_FAILURES.run_options_refused;
  it("names Baoboo's own settings, not the app's, and sends nobody to doctor (which does not check cli_args)", () => {
    expect(h.ownerFix).toContain("cli_args");
    expect(h.ownerFix).toContain("config.yaml");
    expect(h.ownerFix).toContain("extra launch options");
    expect(h.ownerFix).not.toMatch(/doctor|app's own error|app settings/i);
    expect(h.full).not.toMatch(/cli_args|config\.yaml/);
  });
  it("does not heal by itself and does not hold back the owner's own messages", () => {
    expect(h).toMatchObject({ heals: false, resend: "after_fix", blocksHost: false });
  });
});
