// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AgentGrantsUpdatedPayloadSchema,
  ChangesResolveEventPayloadSchema,
  GRANT_REQUEST_STATES,
  GrantRequestCanceledPayloadSchema,
  GrantDeclineResponseSchema,
  GRANT_ROUTES,
  GrantIndexResponseSchema,
  GrantRequestEventPayloadSchema,
  GrantRequestViewSchema,
  OwnerPendingConfirmationSchema,
  PendingConfirmationSchema,
} from "../src/index.js";

const id = () => "01a1d818-be96-754f-81fd-87b4808060ff";
const ts = "2026-11-13T10:00:00.000Z";

describe("wire additions", () => {
  it("grant.request carries the request id, the grantee the server derived, who asked, and the strict request", () => {
    const ok = {
      request_id: id(),
      grantee_id: id(),
      requested_by: "friend",
      request: { v: 1, action: "ask_level", level: "sandbox" },
    };
    expect(GrantRequestEventPayloadSchema.safeParse(ok).success).toBe(true);
    expect(GrantRequestEventPayloadSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(
      GrantRequestEventPayloadSchema.safeParse({ ...ok, request: { ...ok.request, level: "root" } })
        .success,
    ).toBe(false);
    expect(
      ChangesResolveEventPayloadSchema.safeParse({ task_id: id(), action: "merged" }).success,
    ).toBe(true);
    expect(
      ChangesResolveEventPayloadSchema.safeParse({ task_id: id(), action: "apply" }).success,
    ).toBe(false);
    expect(AgentGrantsUpdatedPayloadSchema.safeParse({ ai_id: id() }).success).toBe(true);
    expect(AgentGrantsUpdatedPayloadSchema.safeParse({ ai_id: id(), paths: [] }).success).toBe(
      false,
    );
  });
  it("a request view has the five states and nothing else", () => {
    expect([...GRANT_REQUEST_STATES]).toEqual([
      "pending",
      "waiting_owner",
      "approved",
      "declined",
      "expired",
    ]);
    const v = {
      id: id(),
      ai_id: id(),
      grantee_id: id(),
      conversation_id: null,
      action: "ask_level",
      level: "ask",
      requested_by: "friend",
      state: "pending",
      outcome: null,
      created_at: ts,
      resolved_at: null,
    };
    expect(GrantRequestViewSchema.safeParse(v).success).toBe(true);
    expect(GrantRequestViewSchema.safeParse({ ...v, state: "applied" }).success).toBe(false);
  });
  it("the grants response may say the computer is older and that a chat-only AI is fixed at Ask", () => {
    const r = {
      v: 1,
      index: null,
      reported_at: null,
      grants_capable: false,
      fixed_level: "ask",
      defaults: { level: "ask", budget: "standard", tool_network: false },
    };
    expect(GrantIndexResponseSchema.safeParse(r).success).toBe(true);
    expect(
      GrantIndexResponseSchema.safeParse({ v: 1, index: null, reported_at: null }).success,
    ).toBe(true);
  });
  it("two owner routes were added; decline is owner-only and has an empty body", () => {
    expect(GRANT_ROUTES.grant_requests_get.method).toBe("GET");
    expect(GRANT_ROUTES.grant_request_decline.method).toBe("POST");
    expect(GRANT_ROUTES.grant_request_decline.auth).toBe("owner");
    expect(GRANT_ROUTES.grant_request_decline.body.safeParse({ v: 1 }).success).toBe(true);
    expect(
      GRANT_ROUTES.grant_request_decline.body.safeParse({ v: 1, level: "codrive" }).success,
    ).toBe(false);
  });
  it("owner-wait entries gain optional fields only: the shape still parses", () => {
    expect(
      PendingConfirmationSchema.safeParse({
        ai_id: id(),
        owner: { id: id(), display_name: "Zoe" },
        since: ts,
        state: "waiting",
      }).success,
    ).toBe(true);
    expect(
      PendingConfirmationSchema.safeParse({
        ai_id: id(),
        owner: { id: id(), display_name: "Zoe" },
        since: ts,
        state: "waiting",
        kind: "level",
      }).success,
    ).toBe(true);
    const actor = {
      id: id(),
      type: "human",
      handle: "h",
      display_name: "n",
      avatar_file_id: null,
      owner_actor_id: null,
    };
    const base = { ai: actor, friend: actor, since: ts, conversation_ids: [], computer: null };
    expect(OwnerPendingConfirmationSchema.safeParse(base).success).toBe(true);
    expect(
      OwnerPendingConfirmationSchema.safeParse({
        ...base,
        kind: "changes",
        task_id: id(),
        files_changed: 2,
      }).success,
    ).toBe(true);
  });
  it("grant.request.canceled names the request and a reason; the decline answer carries the current state", () => {
    expect(
      GrantRequestCanceledPayloadSchema.safeParse({ request_id: id(), reason: "declined_by_owner" })
        .success,
    ).toBe(true);
    expect(
      GrantRequestCanceledPayloadSchema.safeParse({ request_id: id(), reason: "other" }).success,
    ).toBe(false);
    expect(
      GrantRequestCanceledPayloadSchema.safeParse({ request_id: id(), reason: "expired", x: 1 })
        .success,
    ).toBe(false);
    expect(
      GrantDeclineResponseSchema.safeParse({ v: 1, accepted: true, state: "approved" }).success,
    ).toBe(true);
  });
});
