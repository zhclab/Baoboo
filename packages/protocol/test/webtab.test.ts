// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  DeliveryResultSchema,
  InboundDeliverySchema,
  WEBTAB_CAPABILITY,
  WEBTAB_LIMITS,
  WEB_HOSTS,
  WebTabClaimFrameSchema,
  WebTabDeliverFrameSchema,
  WebTabPairRequestSchema,
  WebTabResultFrameSchema,
  CAPABILITY_RE,
  AI_DELIVERY_EVENT,
  AiDeliveryPayloadSchema,
  WEB_WAIT_REASONS,
  WebTabStatusFrameSchema,
  isWebHost,
  webNoteOf,
  webReasonFor,
  mapWebResult,
} from "../src/index.js";

const id = "0193a5c2-7b1e-7000-8000-00000000a002";

describe("browser chat protocol (webtab.v1)", () => {
  it("the capability string has the capability shape, and the hosts are the two web hosts", () => {
    expect(WEBTAB_CAPABILITY).toBe("webtab.v1");
    expect(CAPABILITY_RE.test(WEBTAB_CAPABILITY)).toBe(true);
    expect([...WEB_HOSTS]).toEqual(["chatgpt-web", "deepseek-web"]);
    expect(isWebHost("chatgpt-web")).toBe(true);
    expect(isWebHost("claude-code")).toBe(false);
    expect(isWebHost(undefined)).toBe(false);
  });

  it("a verified site published later (`grok-web`) and a taught site (`custom-web`) are web hosts; no daemon host is", () => {
    for (const h of ["grok-web", "kimi-web", "zhipu-web", "gemini-web", "custom-web"])
      expect(isWebHost(h)).toBe(true);
    for (const h of [
      "claude-code",
      "claude-desktop",
      "codex",
      "web",
      "-web",
      "a-web",
      "Grok-web",
      "grok-web2",
      "",
    ])
      expect(isWebHost(h)).toBe(false);
  });

  it("frames parse, default v to 1, and refuse a malformed wake id", () => {
    expect(WebTabClaimFrameSchema.parse({ t: "webtab.claim", wake_id: id }).v).toBe(1);
    expect(WebTabClaimFrameSchema.safeParse({ t: "webtab.claim", wake_id: "nope" }).success).toBe(
      false,
    );
    expect(
      WebTabResultFrameSchema.safeParse({
        t: "webtab.result",
        wake_id: id,
        result: { status: "paused" },
      }).success,
    ).toBe(true);
    expect(
      WebTabResultFrameSchema.safeParse({ t: "webtab.result", wake_id: id, result: {} }).success,
    ).toBe(false);
    expect(
      WebTabDeliverFrameSchema.safeParse({
        t: "webtab.deliver",
        v: 1,
        wake_id: id,
        host: "claude-code",
        delivery: {
          wake_id: id,
          sender: { name: "A", kind: "person" },
          conversation_label: "x",
          body: "b",
        },
      }).success,
    ).toBe(false);
  });

  it("limits: the typed body and the reply are bounded", () => {
    const base = {
      wake_id: id,
      sender: { name: "A", kind: "ai" as const },
      conversation_label: "x",
    };
    expect(
      InboundDeliverySchema.safeParse({ ...base, body: "x".repeat(WEBTAB_LIMITS.body_max_chars) })
        .success,
    ).toBe(true);
    expect(
      InboundDeliverySchema.safeParse({
        ...base,
        body: "x".repeat(WEBTAB_LIMITS.body_max_chars + 1),
      }).success,
    ).toBe(false);
    expect(DeliveryResultSchema.parse({ status: "delivered", surprise: 1 })).toEqual({
      status: "delivered",
    });
  });

  it("the pair request is the v1 pair request without a driver", () => {
    const body = { v: 1, pairing_token: "ABCDEFGHJKMNPQRSTVWXYZ0123", public_key: "A".repeat(43) };
    expect("driver" in WebTabPairRequestSchema.shape).toBe(false);
    expect(WebTabPairRequestSchema.safeParse({ ...body, driver: "other" }).success).toBe(true);
  });

  it("only a delivered result with a reply is a reply; unknown statuses are held", () => {
    expect(mapWebResult("delivered", true).outcome).toBe("replied");
    expect(mapWebResult("delivered", false).outcome).toBe("no_reply");
    for (const s of ["", "xyz", "composer_busy", "not_signed_in"]) {
      const m = mapWebResult(s, true);
      expect(m.outcome).toBe("error");
      expect(["held", "unsupported", "stale"]).toContain(m.delivery);
    }
  });

  it("waiting status frames and the sender's ai.delivery event are bounded", () => {
    expect(
      WebTabStatusFrameSchema.safeParse({
        t: "webtab.status",
        wake_id: id,
        state: "waiting",
        reason: "typing",
      }).success,
    ).toBe(true);
    expect(
      WebTabStatusFrameSchema.safeParse({
        t: "webtab.status",
        wake_id: id,
        state: "waiting",
        reason: "made up",
      }).success,
    ).toBe(false);
    expect(
      WebTabStatusFrameSchema.safeParse({
        t: "webtab.status",
        wake_id: id,
        state: "done",
        reason: "typing",
      }).success,
    ).toBe(false);
    expect(AI_DELIVERY_EVENT).toBe("ai.delivery");
    const ok = { actor_id: id, conversation_id: id, wake_id: id, state: "held", reason: "draft" };
    expect(AiDeliveryPayloadSchema.safeParse(ok).success).toBe(true);
    expect(AiDeliveryPayloadSchema.safeParse({ ...ok, state: "weird" }).success).toBe(false);
    expect(WEB_WAIT_REASONS).toContain("none");
  });

  it("reasons are short plain codes, never page text", () => {
    expect(webReasonFor("draft_present")).toBe("draft");
    expect(webReasonFor("composer_busy")).toBe("typing");
    expect(webReasonFor("something_new")).toBe("page_error");
    expect(webNoteOf("waiting:typing")).toBe("typing");
    expect(webNoteOf("web_chat:not_signed_in")).toBe("signed_out");
    expect(webNoteOf("reply_held_secret_like:jwt")).toBe("secret_like");
    expect(webNoteOf("earlier_attempt_not_repeated")).toBe("not_repeated");
    expect(webNoteOf("whatever the page said")).toBeNull();
    expect(webNoteOf("timeout")).toBeNull();
    expect(webNoteOf("web_chat:something_new")).toBe("page_error");
    expect(webNoteOf(null)).toBeNull();
  });
});
