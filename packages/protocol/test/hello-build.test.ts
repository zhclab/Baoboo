// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { HelloOkFrameSchema } from "../src/index.js";

const base = {
  t: "hello_ok",
  v: 1,
  actor_id: "0190f7a0-0000-7000-8000-000000000001",
  device_id: "0190f7a0-0000-7000-8000-000000000002",
  server_time: "2026-12-10T10:00:00.000Z",
  heartbeat_interval_ms: 30_000,
  resume: { mode: "replay", head_inbox_seq: 0 },
  server_capabilities: [],
  limits: { max_frame_bytes: 1_000_000, max_unacked_events: 500 },
};

describe("hello_ok build_id", () => {
  it("parses with and without it; refuses a huge one", () => {
    expect(HelloOkFrameSchema.parse(base).build_id).toBeUndefined();
    expect(HelloOkFrameSchema.parse({ ...base, build_id: "abc123" }).build_id).toBe("abc123");
    expect(HelloOkFrameSchema.safeParse({ ...base, build_id: "x".repeat(65) }).success).toBe(false);
  });
});
