// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  ActorRefSchema,
  AddReactionRequestSchema,
  ConversationSchema,
  DurableEventSchema,
  FriendRequestSchema,
  FriendSchema,
  MemberSchema,
  MessageSchema,
  OriginSchema,
  PermissionRequestSchema,
  PermissionResponseSchema,
  PresenceEntrySchema,
  AttachmentSchema,
  ClaimWakeResponseSchema,
  WakeOutcomeSchema,
  WakeSchema,
  DeviceSchema,
  EphemeralEventSchema,
  FileObjectSchema,
  HelloOkFrameSchema,
  MeResponseSchema,
  PairResponseSchema,
  CreateAgentResponseSchema,
  ROUTES,
  ROUTE_LIST,
  tolerantEnum,
  parseKnownMetadata,
} from "../src/index.js";
import { fixtures, id } from "./fixtures.js";

const NOW = "2026-11-10T14:03:22.123Z";
const actor = { ...fixtures.human };
const conv = {
  id: id(0xc0002),
  type: "group",
  name: "g",
  last_seq: 1,
  min_available_seq: 0,
  last_read_seq: 0,
  ai_paused_until: null,
  dissolved_at: null,
  max_ai_hops: 5,
  max_wakes_per_trace: 0,
  default_responder_actor_id: null,
  member_count: 2,
  updated_at: NOW,
};
const wake = {
  id: id(0x14),
  actor_id: id(0xa002),
  conversation_id: id(0xc0002),
  message_id: null,
  trace_id: null,
  hop_count: 0,
  reason: "mention",
  status: "pending",
  device_id: null,
  lease_until: null,
  attempt: 1,
  expires_at: NOW,
  created_at: NOW,
  finished_at: null,
};
const perm = {
  id: id(0x13),
  actor_id: id(0xa002),
  wake_id: null,
  conversation_id: id(0xc0002),
  triggered_by_actor_id: null,
  tool_name: "Bash",
  description: "d",
  input_preview: "ls",
  paths: [],
  reason: "outside_workdir",
  state: "pending",
  decision: null,
  scope: null,
  resolved_by: null,
  created_at: NOW,
  expires_at: NOW,
  resolved_at: null,
};
const U = "from_the_future";

describe("tolerantEnum", () => {
  it("keeps known values, maps any other string to 'unknown', still rejects non-strings", () => {
    const e = tolerantEnum(["a", "b"]);
    expect(e.parse("a")).toBe("a");
    expect(e.parse("zzz")).toBe("unknown");
    expect(e.safeParse(3).success).toBe(false);
    expect(e.safeParse(null).success).toBe(false);
  });
});

describe("unknown enum values parse to 'unknown' on server data (§8)", () => {
  it("actors: type, origin relation, conversation type", () => {
    expect(ActorRefSchema.parse({ ...actor, type: U }).type).toBe("unknown");
    expect(
      OriginSchema.parse({ relation: U, trusted_instructions: false, conversation_type: U }),
    ).toMatchObject({
      relation: "unknown",
      conversation_type: "unknown",
    });
  });
  it("messages: system event, sticker state, card states, hop-limit", () => {
    const md = (m: object, type: string) =>
      MessageSchema.parse({ ...fixtures.textMessage(), type, metadata: m }).metadata;
    expect(md({ schema: "baoboo/system@1", event: U }, "system")).toMatchObject({ event: U });
    expect(parseKnownMetadata({ schema: "baoboo/system@1", event: U })).toMatchObject({
      event: "unknown",
    });
    expect(
      parseKnownMetadata({ schema: "baoboo/status-sticker@1", state: U, pack: "default" }),
    ).toMatchObject({ state: "unknown" });
    expect(
      parseKnownMetadata({
        schema: "baoboo/hop-limit@1",
        trace_id: id(1),
        reason: U,
        limit: 5,
        blocked_message_id: id(2),
        state: U,
        resolved_by: null,
      }),
    ).toMatchObject({ reason: "unknown", state: "unknown" });
    expect(
      parseKnownMetadata({
        schema: "baoboo/permission-request@1",
        request_id: id(1),
        state: U,
        wake_id: null,
        triggered_by: { id: id(2), handle: "b", relation: U },
        conversation_id: id(3),
        tool_name: "t",
        description: "d",
        input_preview: "p",
        paths: [],
        reason: U,
        expires_at: NOW,
        decision: U,
        scope: U,
      }),
    ).toMatchObject({ state: "unknown", reason: "unknown", decision: "unknown", scope: "unknown" });
  });
  it("conversations: type, role, presence", () => {
    expect(ConversationSchema.parse({ ...conv, type: U }).type).toBe("unknown");
    expect(MemberSchema.parse({ actor, role: U, last_read_seq: 0, joined_at: NOW }).role).toBe(
      "unknown",
    );
    expect(PresenceEntrySchema.parse({ actor_id: id(1), state: U, activity: U })).toMatchObject({
      state: "unknown",
      activity: "unknown",
    });
  });
  it("friends: request status, suggestion, exec policy", () => {
    const fr = FriendRequestSchema.parse({
      id: id(1),
      from: actor,
      to: actor,
      verify_message: null,
      status: U,
      approver_actor_id: null,
      decided_by: null,
      agent_suggestion: { decision: U },
      created_at: NOW,
      decided_at: null,
    });
    expect(fr.status).toBe("unknown");
    expect(fr.agent_suggestion?.decision).toBe("unknown");
    expect(
      FriendSchema.parse({ actor, permissions: { exec_policy: U }, since: NOW }).permissions
        .exec_policy,
    ).toBe("unknown");
  });
  it("wakes: reason, status, outcome, rule, policy", () => {
    expect(WakeSchema.parse({ ...wake, reason: U, status: U })).toMatchObject({
      reason: "unknown",
      status: "unknown",
    });
    expect(
      WakeOutcomeSchema.parse({ actor_id: id(1), result: U, rule: U, reason: U }),
    ).toMatchObject({ result: "unknown", rule: "unknown", reason: "unknown" });
    const claim = ClaimWakeResponseSchema.parse({
      v: 1,
      wake,
      policy: {
        sender_relation: U,
        exec_policy: U,
        sandbox: {
          confine_to_workdir: true,
          session_dir: "x",
          deny_paths: [],
          allowed_mcp_servers: [],
        },
      },
      context_hint: { from_seq: 1, to_seq: 2, reply_to_message_ids: [] },
    });
    expect(claim.policy).toMatchObject({ sender_relation: "unknown", exec_policy: "unknown" });
  });
  it("permission requests and responses", () => {
    expect(
      PermissionRequestSchema.parse({ ...perm, reason: U, state: U, decision: U, scope: U }),
    ).toMatchObject({
      reason: "unknown",
      state: "unknown",
      decision: "unknown",
      scope: "unknown",
    });
    expect(
      PermissionResponseSchema.safeParse({ v: 1, request: { ...perm, state: U } }).success,
    ).toBe(true);
  });
  it("files and devices", () => {
    const f = {
      file_id: id(1),
      filename: "a",
      mime: "x/y",
      size_bytes: 1,
      sha256: null,
      width: null,
      height: null,
      duration_ms: null,
      has_thumb: false,
    };
    expect(AttachmentSchema.parse(f)).toBeTruthy();
    expect(FileObjectSchema.parse({ ...f, status: U }).status).toBe("unknown");
    const dev = {
      id: id(1),
      actor_id: id(2),
      name: null,
      platform: null,
      driver: "claude-code",
      fingerprint: "0000:0000:0000:0000:0000:0000:0000:0000",
      status: U,
      last_seen_at: null,
      created_at: NOW,
    };
    expect(DeviceSchema.parse(dev).status).toBe("unknown");
    expect(
      PairResponseSchema.parse({
        v: 1,
        device_id: id(1),
        actor_id: id(2),
        status: U,
        fingerprint: dev.fingerprint,
      }).status,
    ).toBe("unknown");
  });
  it("me policy and agent status", () => {
    const me = MeResponseSchema.parse({
      v: 1,
      actor,
      policy: { friend_approval: U, wake_from: U, default_exec_policy: U },
      server_time: NOW,
    });
    expect(me.policy).toEqual({
      friend_approval: "unknown",
      wake_from: "unknown",
      default_exec_policy: "unknown",
    });
    const r = CreateAgentResponseSchema.parse({
      v: 1,
      agent: actor,
      status: U,
      pairing: { token: "PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AA", expires_at: NOW },
      slots: { used: 1, limit: 5 },
    });
    expect(r.status).toBe("unknown");
  });
  it("events: change enums, cancel reason, resolved, presence", () => {
    const ev = (type: string, payload: object, extra: object = { inbox_seq: 5 }, t = "event") => ({
      t,
      v: 1,
      type,
      created_at: NOW,
      payload,
      ...extra,
    });
    const d = (type: string, payload: object) =>
      DurableEventSchema.parse(ev(type, payload)).payload as Record<string, unknown>;
    expect(d("wake.cancelled", { wake_id: id(1), reason: U }).reason).toBe("unknown");
    expect(
      d("permission.resolved", { request_id: id(1), decision: U, scope: U, resolved_by: null }),
    ).toMatchObject({ decision: "unknown", scope: "unknown" });
    expect(d("message.updated", { change: U, message: fixtures.textMessage() }).change).toBe(
      "unknown",
    );
    expect(d("conversation.updated", { change: ["name", U], conversation: conv }).change).toEqual([
      "name",
      "unknown",
    ]);
    expect(
      d("device.updated", {
        change: U,
        device: {
          id: id(1),
          actor_id: id(2),
          name: null,
          platform: null,
          driver: "x",
          fingerprint: "0000:0000:0000:0000:0000:0000:0000:0000",
          status: "active",
          last_seen_at: null,
          created_at: NOW,
        },
      }).change,
    ).toBe("unknown");
    const p = EphemeralEventSchema.parse(
      ev("presence", { actor_id: id(1), state: U, activity: U, at: NOW }, {}, "ephemeral"),
    ).payload;
    expect(p).toMatchObject({ state: "unknown", activity: "unknown" });
  });
  it("realtime: resume mode", () => {
    const r = HelloOkFrameSchema.parse({
      t: "hello_ok",
      v: 1,
      actor_id: id(1),
      device_id: id(2),
      server_time: NOW,
      heartbeat_interval_ms: 1,
      resume: { mode: U, head_inbox_seq: 0 },
      server_capabilities: [],
      limits: { max_frame_bytes: 1, max_unacked_events: 1 },
    });
    expect(r.resume.mode).toBe("unknown");
  });
});

describe("request schemas stay strict", () => {
  const bodies: Array<[string, Record<string, unknown>]> = [
    ["agents_patch", { settings: { default_exec_policy: U } }],
    ["agents_patch", { settings: { wake_from: U } }],
    ["friends_patch", { permissions: { exec_policy: U } }],
    [
      "permissions_create",
      { conversation_id: id(1), tool_name: "t", description: "", input_preview: "", reason: U },
    ],
    ["permissions_resolve", { decision: U }],
    ["permissions_resolve", { decision: "allow", scope: U }],
    ["wakes_claim", { driver: U, tier: 1 }],
    ["wakes_done", { outcome: U }],
    [
      "agents_pair",
      {
        pairing_token: "PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AA",
        public_key: "A".repeat(43),
        driver: U,
      },
    ],
    ["presence_put", { activity: U }],
    ["groups_patch", { member_roles: { [id(1)]: U } }],
  ];
  it.each(bodies)("%s rejects an unknown enum value", (name, body) => {
    const route = ROUTES[name as keyof typeof ROUTES] as {
      body?: { safeParse: (v: unknown) => { success: boolean } };
    };
    expect(route.body!.safeParse(body).success).toBe(false);
  });
  it("query and tool inputs reject unknown values", () => {
    expect(ROUTES.friend_requests_list.query.safeParse({ direction: U }).success).toBe(false);
    expect(
      ROUTES.friend_requests_list.query.safeParse({ direction: "in", status: U }).success,
    ).toBe(false);
    expect(ROUTES.wakes_list.query.safeParse({ status: U }).success).toBe(false);
  });
  it("the strict exports still reject, and the route table is unchanged", () => {
    expect(AddReactionRequestSchema.safeParse({ emoji: "ab" }).success).toBe(false);
    expect(ROUTE_LIST.length).toBe(70);
  });
});
