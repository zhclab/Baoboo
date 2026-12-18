// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AI_LINK_ANSWER_STATES,
  AI_LINK_CAPABILITY,
  AI_LINK_ROUTES,
  ASKLINK_DEVICE_CAPABILITY,
  ASK_TRUTH_KEYS,
  ActorProfileWithOwnerResponseSchema,
  AiLinkCodeSchema,
  AiLinkJoinRowSchema,
  CAPABILITY_RE,
  DELIVERY_REASONS,
  DURABLE_EVENT_TYPES,
  DurableEventSchema,
  GrantIndexReportSchema,
  KnownDurableEventSchema,
  PushPayloadSchema,
  ROUTES,
  WAKE_RULES,
  WakeSchema,
  aiLinkUrl,
  askTruthExact,
  parseAiLinkCode,
} from "../src/index.js";

const CODE = "abcdefghijklmnopqrs2";
const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

describe("code parser", () => {
  it("reads the bare code, a path and a full address, any host, query or fragment", () => {
    expect(parseAiLinkCode(CODE)).toBe(CODE);
    expect(parseAiLinkCode(` ${CODE.toUpperCase()} `)).toBe(CODE);
    expect(parseAiLinkCode(`/a/${CODE}`)).toBe(CODE);
    expect(parseAiLinkCode(`https://heybaoboo.com/a/${CODE}`)).toBe(CODE);
    expect(parseAiLinkCode(`https://staging.example/a/${CODE}/?x=1#y`)).toBe(CODE);
  });
  it("refuses everything else", () => {
    for (const bad of [
      "",
      CODE.slice(1),
      `${CODE}a`,
      "abcdefghijklmnopqrs1",
      `https://heybaoboo.com/invite/${CODE}`,
      `https://heybaoboo.com/a/${CODE}/x`,
      `https://heybaoboo.com/?a=${CODE}`,
      "Ada Lovelace",
      "x".repeat(5000),
    ])
      expect(parseAiLinkCode(bad), bad).toBeNull();
  });
  it("builds the address the parser reads back", () => {
    const u = aiLinkUrl("https://heybaoboo.com/", CODE);
    expect(u).toBe(`https://heybaoboo.com/a/${CODE}`);
    expect(parseAiLinkCode(u)).toBe(CODE);
    expect(AiLinkCodeSchema.safeParse(CODE).success).toBe(true);
  });
});

describe("wire", () => {
  it("names the two capabilities", () => {
    expect(CAPABILITY_RE.test(AI_LINK_CAPABILITY)).toBe(true);
    expect(CAPABILITY_RE.test(ASKLINK_DEVICE_CAPABILITY)).toBe(true);
    expect([AI_LINK_CAPABILITY, ASKLINK_DEVICE_CAPABILITY]).toEqual(["ai_link.v1", "asklink.v1"]);
  });
  it("has the nine answer states", () => {
    expect(AI_LINK_ANSWER_STATES).toHaveLength(9);
    expect(AI_LINK_ANSWER_STATES).toContain("not_ready");
  });
  it("a wake may carry session_only; older ones without it still parse", () => {
    const w = {
      id: ID,
      actor_id: ID,
      conversation_id: ID,
      message_id: ID,
      trace_id: null,
      hop_count: 0,
      reason: "dm",
      status: "pending",
      device_id: null,
      lease_until: null,
      attempt: 1,
      expires_at: "2026-11-21T00:00:00.000Z",
      created_at: "2026-11-21T00:00:00.000Z",
      finished_at: null,
    };
    expect(WakeSchema.parse(w).session_only).toBeUndefined();
    expect(WakeSchema.parse({ ...w, session_only: true }).session_only).toBe(true);
    expect(WAKE_RULES).toContain("not_shared");
  });
  it("the report takes the three fields, and stays strict", () => {
    const base = {
      v: 1,
      epoch: 2,
      share_epoch: 1,
      sharing: true,
      host: "claude-code",
      host_version: "2.0.0",
      levels: {
        ask: { state: "supported" },
        sandbox: { state: "unsupported" },
        codrive: { state: "unsupported" },
      },
      grants: [],
      pending_changes: [],
    };
    expect(GrantIndexReportSchema.safeParse(base).success).toBe(true);
    const r = GrantIndexReportSchema.parse({
      ...base,
      only_confirmed: false,
      friends_signed_out: [ID],
      handled_seq: 41,
    });
    expect(r.friends_signed_out).toEqual([ID]);
    expect(r.handled_seq).toBe(41);
    expect(
      GrantIndexReportSchema.safeParse({ ...base, friends_signed_out: Array(501).fill(ID) })
        .success,
    ).toBe(false);
    expect(GrantIndexReportSchema.safeParse({ ...base, handled_seq: -1 }).success).toBe(false);
    expect(GrantIndexReportSchema.safeParse({ ...base, other: 1 }).success).toBe(false);
  });
  it("the not-shared line exists and is a not_delivered reason", () => {
    expect(ASK_TRUTH_KEYS).toContain("not_delivered.not_shared");
    expect(askTruthExact("not_delivered", "not_shared")?.asker).toBe(
      "Not delivered: {name} isn't sharing a conversation right now. You can send it again when it is.",
    );
    expect(DELIVERY_REASONS.not_delivered).toContain("not_shared");
  });
  it("ai_link.joined is a known durable event; push kind ai_link", () => {
    expect(DURABLE_EVENT_TYPES).toContain("ai_link.joined");
    const e = {
      t: "event",
      v: 1,
      inbox_seq: 3,
      type: "ai_link.joined",
      created_at: "2026-11-21T00:00:00.000Z",
      payload: {
        ai_id: ID,
        actor: {
          id: ID,
          type: "human",
          handle: "123456789",
          display_name: "B",
          avatar_file_id: null,
        },
        last_hour: 1,
      },
    };
    expect(KnownDurableEventSchema.parse(e).type).toBe("ai_link.joined");
    expect(DurableEventSchema.safeParse(e).success).toBe(true);
    expect(
      PushPayloadSchema.safeParse({ v: 1, kind: "ai_link", title: "x", tag: "t", url: "/" })
        .success,
    ).toBe(true);
  });
  it("routes: the owner's side is owner-only, the preview is public, the replace needs a key", () => {
    expect(AI_LINK_ROUTES.ai_links_preview.auth).toBe("none");
    expect(AI_LINK_ROUTES.ai_links_join.auth).toBe("owner");
    expect(AI_LINK_ROUTES.ai_link_new.idempotent).toBe("key");
    for (const r of Object.values(AI_LINK_ROUTES)) expect(r.path).not.toContain("{code}");
  });
  it("an AI's profile may name its owner", () => {
    expect(ROUTES.actors_get.responses[200]).toBe(ActorProfileWithOwnerResponseSchema);
    const p = ActorProfileWithOwnerResponseSchema.parse({
      v: 1,
      actor: { id: ID, type: "agent", handle: "1", display_name: "AI", avatar_file_id: null },
      bio: null,
      is_friend: false,
      badges: [],
      owner: { id: ID, display_name: "Ada", handle: "2" },
    });
    expect(p.owner?.display_name).toBe("Ada");
  });
  it("a joined row says whether the link made the owner friendship (Who can use's 'or yours')", () => {
    const row = {
      actor: { id: ID, type: "human", handle: "3", display_name: "Bo", avatar_file_id: null },
      joined_at: "2026-11-21T10:00:00.000Z",
      state: "joined",
      signed_out: "unknown",
    };
    expect(AiLinkJoinRowSchema.safeParse(row).success).toBe(false);
    expect(AiLinkJoinRowSchema.parse({ ...row, made_owner_friend: true }).made_owner_friend).toBe(
      true,
    );
  });
});
