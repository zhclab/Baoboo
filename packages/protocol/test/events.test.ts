// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  ClientFrameSchema,
  DurableEventSchema,
  EphemeralEventSchema,
  MessageSchema,
  ROUTES,
  ServerFrameSchema,
  isEventDeliverable,
  isKnownDurableEvent,
  isKnownEphemeralEvent,
  isKnownMessage,
  negotiateCapabilities,
  requiredCapability,
} from "../src/index.js";
import { fixtures, id } from "./fixtures.js";

describe("unknown event types", () => {
  it("keeps sync moving across damaged message payloads", () => {
    const message = fixtures.textMessage();
    const event = {
      t: "event",
      v: 1,
      inbox_seq: 1,
      type: "message.new",
      created_at: message.created_at,
      conversation_id: message.conversation_id,
    };
    const page = ROUTES.sync_get.responses[200].parse({
      v: 1,
      head_inbox_seq: 3,
      has_more: false,
      full_sync_required: false,
      events: [
        {
          ...event,
          payload: { message: { ...message, metadata: { schema: "baoboo/system@1" } } },
        },
        { ...event, inbox_seq: 2, payload: { message: { id: "broken" } } },
        { ...event, inbox_seq: 3, payload: { message } },
      ],
    });
    expect(page.events).toMatchObject([
      {
        inbox_seq: 1,
        payload: {
          message: { id: message.id, type: "unavailable", content: null, metadata: {} },
        },
      },
      { inbox_seq: 2, type: "message.unavailable", payload: {} },
      { inbox_seq: 3, payload: { message } },
    ]);
  });

  it("parse into an UnknownEvent instead of throwing, keeping the payload", () => {
    const ev = {
      t: "event",
      v: 1,
      inbox_seq: 9001,
      type: "feed.post_created",
      created_at: "2026-11-10T14:03:22.200Z",
      payload: { anything: ["goes", 1, { here: true }] },
    };
    const r = DurableEventSchema.safeParse(ev);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(isKnownDurableEvent(r.data)).toBe(false);
    expect(r.data.type).toBe("feed.post_created");
    expect(r.data.inbox_seq).toBe(9001);
    expect(r.data.payload).toEqual(ev.payload);
    expect(ServerFrameSchema.safeParse(ev).success).toBe(true);
  });

  it("still needs a valid envelope (inbox_seq, created_at)", () => {
    expect(
      DurableEventSchema.safeParse({ t: "event", v: 1, type: "x.y", payload: {} }).success,
    ).toBe(false);
  });

  it("unknown ephemeral events are tolerated too", () => {
    const r = EphemeralEventSchema.parse({
      t: "ephemeral",
      v: 1,
      type: "reaction.burst",
      created_at: "2026-11-10T14:03:22.200Z",
      payload: { n: 3 },
    });
    expect(isKnownEphemeralEvent(r)).toBe(false);
  });

  it("a KNOWN type with a broken payload is an error, not silently 'unknown'", () => {
    const bad = {
      t: "event",
      v: 1,
      inbox_seq: 5,
      type: "wake.cancelled",
      created_at: "2026-11-10T14:03:22.200Z",
      payload: { wake_id: "not-a-uuid", reason: "ai_stopped" },
    };
    expect(DurableEventSchema.safeParse(bad).success).toBe(false);
  });

  it("known events keep their discriminated type", () => {
    const r = DurableEventSchema.parse({
      t: "event",
      v: 1,
      inbox_seq: 5,
      type: "wake.cancelled",
      created_at: "2026-11-10T14:03:22.200Z",
      payload: { wake_id: id(0x14), reason: "message_revoked" },
    });
    expect(isKnownDurableEvent(r)).toBe(true);
    if (isKnownDurableEvent(r) && r.type === "wake.cancelled")
      expect(r.payload.reason).toBe("message_revoked");
  });
});

describe("unknown fields and types are tolerated", () => {
  it("extra fields on a message and nested objects are ignored", () => {
    const msg = {
      ...fixtures.textMessage(),
      future_field: 1,
      sender: { ...fixtures.textMessage().sender, badge: "x" },
    };
    const r = MessageSchema.parse(msg);
    expect(r.id).toBe(msg.id);
    expect(r).not.toHaveProperty("future_field");
  });

  it("an unknown message type parses as an unknown-typed message with its content", () => {
    const r = MessageSchema.parse({
      ...fixtures.textMessage(),
      type: "voice",
      content: "[\u8bed\u97f3]",
    });
    expect(isKnownMessage(r)).toBe(false);
    expect(r.type).toBe("voice");
    expect(r.content).toBe("[\u8bed\u97f3]");
  });

  it("a known type with a broken metadata payload is rejected", () => {
    const bad = {
      ...fixtures.textMessage(),
      type: "meme",
      metadata: { schema: "baoboo/status-sticker@1", state: 5, pack: "default" },
    };
    expect(MessageSchema.safeParse(bad).success).toBe(false);
  });

  it("a baoboo schema in the wrong message type is rejected", () => {
    const bad = {
      ...fixtures.textMessage(),
      type: "text",
      metadata: { schema: "baoboo/status-sticker@1", state: "done", pack: "default" },
    };
    expect(MessageSchema.safeParse(bad).success).toBe(false);
  });

  it("third-party metadata schemas and unknown keys pass through", () => {
    const r = MessageSchema.parse({
      ...fixtures.textMessage(),
      metadata: { schema: "git-diff", base: "a1b2c3", n: 2 },
    });
    expect(r.metadata).toEqual({ schema: "git-diff", base: "a1b2c3", n: 2 });
  });

  it("non-empty metadata without schema is rejected; empty is fine", () => {
    expect(
      MessageSchema.safeParse({ ...fixtures.textMessage(), metadata: { base: "x" } }).success,
    ).toBe(false);
    expect(MessageSchema.safeParse({ ...fixtures.textMessage(), metadata: {} }).success).toBe(true);
  });

  it("unknown frame fields are ignored", () => {
    const r = ClientFrameSchema.parse({ t: "ack", inbox_seq: 5, future: true });
    expect(r).toEqual({ t: "ack", v: 1, inbox_seq: 5 });
  });
});

describe("frames", () => {
  it("accepts ping / ack / auth with or without v, rejects bad frames", () => {
    expect(ClientFrameSchema.parse({ t: "ping", ts: 1768053802123 }).t).toBe("ping");
    expect(ClientFrameSchema.parse({ t: "auth", token: "bat_x" }).t).toBe("auth");
    expect(ClientFrameSchema.safeParse({ t: "ack", inbox_seq: -1 }).success).toBe(false);
    expect(ClientFrameSchema.safeParse({ t: "wat" }).success).toBe(false);
  });
  it("accepts pong and auth_ok server frames", () => {
    expect(ServerFrameSchema.parse({ t: "pong", ts: 1 }).t).toBe("pong");
    expect(
      ServerFrameSchema.parse({ t: "auth_ok", expires_at: "2026-11-10T14:18:22.123Z" }).t,
    ).toBe("auth_ok");
    expect(ServerFrameSchema.parse({ t: "replay_end", v: 1 }).t).toBe("replay_end");
  });
});

describe("capability gating", () => {
  it("gates only the events the spec names", () => {
    expect(requiredCapability("wake.assigned")).toBe(CAPABILITIES.wake);
    expect(requiredCapability("wake.cancelled")).toBe(CAPABILITIES.wake);
    expect(requiredCapability("permission.request")).toBe(CAPABILITIES.permission);
    expect(requiredCapability("nudge.request")).toBe(CAPABILITIES.nudge);
    expect(requiredCapability("message.updated", { change: "edited" })).toBe(
      CAPABILITIES.message_edit,
    );
    expect(requiredCapability("message.updated", { change: "reactions" })).toBe(
      CAPABILITIES.message_reactions,
    );
    expect(requiredCapability("message.updated", { change: "recalled" })).toBeNull();
    expect(requiredCapability("message.updated", { change: "card_state" })).toBeNull();
    expect(requiredCapability("message.new")).toBeNull();
    expect(requiredCapability("presence")).toBeNull();
    expect(requiredCapability("some.future.event")).toBeNull();
  });
  it("negotiates the intersection and decides deliverability", () => {
    const negotiated = negotiateCapabilities(
      ["wake.v1", "x.y.v1", "wake.v1"],
      ["wake.v1", "message.edit.v1"],
    );
    expect(negotiated).toEqual(["wake.v1"]);
    expect(isEventDeliverable({ type: "wake.assigned" }, negotiated)).toBe(true);
    expect(
      isEventDeliverable({ type: "message.updated", payload: { change: "edited" } }, negotiated),
    ).toBe(false);
    expect(isEventDeliverable({ type: "message.new" }, new Set<string>())).toBe(true);
  });
});
