// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  ClientFrameSchema,
  LIMITS,
  ROUTES,
  SendMessageRequestSchema,
  findOversizeSendPayload,
} from "../src/index.js";
import { id } from "./fixtures.js";

describe("oversize send payloads are 413, found on the raw body", () => {
  it("content over 32768 code points, metadata over 64 KB", () => {
    expect(
      findOversizeSendPayload({ content: "a".repeat(LIMITS.content_max_codepoints) }),
    ).toBeNull();
    expect(
      findOversizeSendPayload({ content: "a".repeat(LIMITS.content_max_codepoints + 1) }),
    ).toBe("content");
    expect(
      findOversizeSendPayload({ content: "😀".repeat(LIMITS.content_max_codepoints) }),
    ).toBeNull();
    expect(
      findOversizeSendPayload({
        metadata: { schema: "x", pad: "a".repeat(LIMITS.metadata_max_bytes) },
      }),
    ).toBe("metadata");
    expect(findOversizeSendPayload({ metadata: { schema: "x" } })).toBeNull();
    expect(findOversizeSendPayload(null)).toBeNull();
    expect(findOversizeSendPayload("nope")).toBeNull();
  });
  it("the schema itself still refuses them (a client can check before sending)", () => {
    const base = { client_msg_id: id(1), type: "text" };
    expect(
      SendMessageRequestSchema.safeParse({
        ...base,
        content: "a".repeat(LIMITS.content_max_codepoints + 1),
      }).success,
    ).toBe(false);
  });
  it("the route table says so", () => {
    expect(ROUTES.messages_send.errors).toContain("payload_too_large");
    expect(ROUTES.uploads_create.errors).toContain("payload_too_large");
  });
});

describe("contact card: the client sends a pointer", () => {
  const base = { client_msg_id: id(1), type: "card" };
  it("{schema, actor_id} is a valid send; the profile fields are the server's to fill", () => {
    const r = SendMessageRequestSchema.safeParse({
      ...base,
      metadata: { schema: "baoboo/contact-card@1", actor_id: id(2) },
    });
    expect(r.success).toBe(true);
    expect(r.data?.metadata).toMatchObject({ schema: "baoboo/contact-card@1", actor_id: id(2) });
  });
  it("without actor_id it is still invalid", () => {
    expect(
      SendMessageRequestSchema.safeParse({ ...base, metadata: { schema: "baoboo/contact-card@1" } })
        .success,
    ).toBe(false);
  });
  it("other metadata is unchanged", () => {
    expect(
      SendMessageRequestSchema.safeParse({
        ...base,
        type: "text",
        content: "x",
        metadata: { schema: "acme/thing@1", a: 1 },
      }).success,
    ).toBe(true);
    expect(
      SendMessageRequestSchema.safeParse({
        ...base,
        type: "text",
        content: "x",
        metadata: { a: 1 },
      }).success,
    ).toBe(false);
  });
});

describe("owner-side friend calls name the AI", () => {
  it("agent_id on list (optional), patch (required), delete (optional query)", () => {
    expect(ROUTES.friends_list.query.safeParse({ agent_id: id(3) }).success).toBe(true);
    expect(ROUTES.friends_list.query.safeParse({}).success).toBe(true);
    expect(
      ROUTES.friends_patch.body.safeParse({
        agent_id: id(3),
        permissions: { exec_policy: "readonly" },
      }).success,
    ).toBe(true);
    expect(
      ROUTES.friends_patch.body.safeParse({ permissions: { exec_policy: "readonly" } }).success,
    ).toBe(false);
    expect(ROUTES.friends_delete.query?.safeParse({ agent_id: id(3) }).success).toBe(true);
    expect(ROUTES.friends_delete.query?.safeParse({}).success).toBe(true);
  });
  it("accept and reject take an optional reason", () => {
    for (const r of [ROUTES.friend_requests_accept, ROUTES.friend_requests_reject]) {
      expect(r.body?.safeParse({ v: 1, reason: "seems friendly" }).success).toBe(true);
      expect(r.body?.safeParse({}).success).toBe(true);
      expect(r.body?.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
    }
  });
});

describe("upload hints, sync device_id, hello without token", () => {
  it("width, height, duration_ms are optional hints", () => {
    const base = { conversation_id: id(1), filename: "a.png", mime: "image/png", size_bytes: 10 };
    expect(
      ROUTES.uploads_create.body.safeParse({ ...base, width: 640, height: 480, duration_ms: null })
        .success,
    ).toBe(true);
    expect(ROUTES.uploads_create.body.safeParse(base).success).toBe(true);
    expect(ROUTES.uploads_create.body.safeParse({ ...base, width: -1 }).success).toBe(false);
  });
  it("sync accepts the polling client's device_id", () => {
    expect(
      ROUTES.sync_get.query.safeParse({ after_inbox_seq: "5", device_id: id(4) }).success,
    ).toBe(true);
  });
  it("a browser's hello has no token (its cookie authenticates the upgrade)", () => {
    const hello = {
      t: "hello",
      v: 1,
      device_id: id(5),
      last_inbox_seq: 0,
      client: { name: "web", version: "1.0.0", platform: "web" },
      capabilities: [],
    };
    expect(ClientFrameSchema.safeParse(hello).success).toBe(true);
    expect(ClientFrameSchema.safeParse({ ...hello, token: "bat_x" }).success).toBe(true);
    expect(ClientFrameSchema.safeParse({ t: "auth", v: 1 }).success).toBe(true);
  });
});
