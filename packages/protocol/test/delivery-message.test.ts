// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  CAPABILITY_RE,
  DELIVERY_CAPABILITY,
  HelloFrameSchema,
  HelloOkFrameSchema,
  MessageNewEventSchema,
  MessageSchema,
  serverSupportsDelivery,
} from "../src/index.js";
import { fixtures, id } from "./fixtures.js";

const AT = "2026-11-15T21:21:00.000Z";
const full = {
  actor_id: id(0xa1),
  coarse: "delivered",
  state: "on_computer",
  reason: "will_start",
  at: AT,
};
const coarse = { actor_id: id(0xa2), coarse: "not_yet" };

describe("deliveries[] on every message (4.7)", () => {
  it("a message without deliveries parses as before", () => {
    expect(MessageSchema.parse(fixtures.textMessage()).deliveries).toBeUndefined();
  });

  it("carries full entries (owner and sender) and coarse ones (everyone else)", () => {
    const m = MessageSchema.parse({ ...fixtures.textMessage(), deliveries: [full, coarse] });
    expect(m.deliveries).toEqual([full, coarse]);
  });

  it("a coarse entry never gains the private fields", () => {
    const m = MessageSchema.parse({ ...fixtures.textMessage(), deliveries: [coarse] });
    expect(Object.keys(m.deliveries?.[0] ?? {}).sort()).toEqual(["actor_id", "coarse"]);
  });

  it("is on messages of a type this build does not know, too", () => {
    const m = MessageSchema.parse({
      ...fixtures.textMessage(),
      type: "hologram",
      deliveries: [coarse],
    });
    expect(m.type).toBe("hologram");
    expect(m.deliveries).toEqual([coarse]);
  });

  it("one bad entry is dropped, never the message", () => {
    const m = MessageSchema.parse({
      ...fixtures.textMessage(),
      deliveries: [{ actor_id: "nope", coarse: "not_yet" }, coarse],
    });
    expect(m.deliveries).toEqual([coarse]);
  });

  it("travels in message.new", () => {
    const ev = MessageNewEventSchema.parse({
      t: "event",
      v: 1,
      inbox_seq: 7,
      type: "message.new",
      created_at: AT,
      payload: { message: { ...fixtures.textMessage(), deliveries: [full] } },
    });
    expect(ev.payload.message.deliveries).toEqual([full]);
  });
});

describe("the delivery.v1 capability", () => {
  it("is defined once, as delivery.v1", () => {
    expect(DELIVERY_CAPABILITY).toBe("delivery.v1");
    expect(CAPABILITY_RE.test(DELIVERY_CAPABILITY)).toBe(true);
  });

  const helloOk = (server_capabilities: string[]) => ({
    t: "hello_ok",
    v: 1,
    actor_id: id(1),
    device_id: id(2),
    server_time: AT,
    heartbeat_interval_ms: 30_000,
    resume: { mode: "replay", head_inbox_seq: 0 },
    server_capabilities,
    limits: { max_frame_bytes: 1_000_000, max_unacked_events: 500 },
  });

  it("a server that advertises it in hello_ok supports delivery states; one that does not, does not", () => {
    const yes = HelloOkFrameSchema.parse(helloOk(["wake.v1", DELIVERY_CAPABILITY]));
    expect(serverSupportsDelivery(yes.server_capabilities)).toBe(true);
    const old = HelloOkFrameSchema.parse(helloOk(["wake.v1", "permission.v1"]));
    expect(serverSupportsDelivery(old.server_capabilities)).toBe(false);
    expect(serverSupportsDelivery([])).toBe(false);
  });

  it("a client may list it in hello", () => {
    const h = HelloFrameSchema.parse({
      t: "hello",
      device_id: id(3),
      last_inbox_seq: 0,
      client: { name: "web", version: "1" },
      capabilities: [DELIVERY_CAPABILITY],
    });
    expect(h.capabilities).toEqual([DELIVERY_CAPABILITY]);
  });
});
