// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { PendingBindingSchema, PutBindingRequestSchema } from "../src/index.js";

const pending = {
  request_id: "0192f3a0-0000-7000-8000-000000000001",
  host: "claude-code",
  session_label: null,
  workdir: "/Users/me/p",
  permission_mode: "default",
  requested_mode: "collaborate",
  unverified_host_version: false,
  requested_at: "2026-11-21T10:00:00.000Z",
  expires_at: "2026-11-21T10:30:00.000Z",
};

describe("restart_needed", () => {
  it("a share request may say it; only a boolean", () => {
    const base = { v: 1, host: "claude-code", state: "pending_confirm" };
    expect(PutBindingRequestSchema.parse({ ...base, restart_needed: true }).restart_needed).toBe(
      true,
    );
    expect(PutBindingRequestSchema.safeParse(base).success).toBe(true);
    expect(PutBindingRequestSchema.safeParse({ ...base, restart_needed: "yes" }).success).toBe(
      false,
    );
  });
  it("the pending request carries it; an older server that leaves it out still parses", () => {
    expect(PendingBindingSchema.parse({ ...pending, restart_needed: true }).restart_needed).toBe(
      true,
    );
    expect(PendingBindingSchema.parse(pending).restart_needed).toBeUndefined();
  });
});
