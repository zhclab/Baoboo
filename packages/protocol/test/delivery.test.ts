// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  COARSE_DELIVERY,
  DELIVERY_LIMITS,
  DELIVERY_NONTERMINAL_STATES,
  DELIVERY_REASONS,
  DELIVERY_ROUTES,
  DELIVERY_STATE_BOUNDS,
  DELIVERY_STATES,
  DELIVERY_TERMINAL_STATES,
  DELIVERY_CAPPED_STATES,
  DeliveryAckRequestSchema,
  DeliveryAckResponseSchema,
  DeliveryCoarsePayloadSchema,
  DeliveryFullPayloadSchema,
  DeliveryNoticeListQuerySchema,
  DeliveryNoticeListResponseSchema,
  DeliveryReasonSchema,
  DeliveryStateTolerantSchema,
  MessageDeliveriesFieldSchema,
  MessageDeliveryCoarseSchema,
  MessageDeliveryFullSchema,
  ON_COMPUTER_BOUNDS,
  ON_COMPUTER_REASONS,
  ReadinessFrameSchema,
  ReadinessSchema,
  ResendRequestSchema,
  ResendResponseSchema,
  SendDeliverySchema,
  SentenceKeySchema,
  WAKE_PINNED,
  WakeOutcomeWithDeliverySchema,
  WakePinnedDetailsSchema,
  coarseDelivery,
  deliverySentenceKey,
  isResendable,
  isTerminalDelivery,
  readinessVerdict,
  toCoarseDelivery,
  wakeResultForDelivery,
  type DeliveryState,
} from "../src/index.js";

const ID = (n: number) => `0192f000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const AT = "2026-11-15T21:21:00.000Z";
const SCOPE = "q3Zr8sT1uV2wX3yZ4a5b6c";

describe("states (4.1)", () => {
  it("are exactly the sixteen states of the design", () => {
    expect([...DELIVERY_STATES].sort()).toEqual(
      [
        "recorded",
        "refused",
        "waiting_for_computer",
        "waiting_for_app",
        "sent",
        "on_computer",
        "started",
        "working",
        "no_news",
        "replied",
        "finished_no_reply",
        "failed",
        "not_delivered",
        "expired",
        "outcome_unknown",
        "canceled",
      ].sort(),
    );
    expect([...ON_COMPUTER_REASONS].sort()).toEqual(
      [
        "will_start",
        "earlier_message",
        "session_busy",
        "held_for_owner",
        "waiting_for_owner_allow",
        "host_session_open",
        "owner_turn_busy",
      ].sort(),
    );
  });

  it("terminal and non-terminal split the enum", () => {
    const all = [...DELIVERY_TERMINAL_STATES, ...DELIVERY_NONTERMINAL_STATES].sort();
    expect(all).toEqual([...DELIVERY_STATES].sort());
    expect(new Set(all).size).toBe(DELIVERY_STATES.length);
    expect([...DELIVERY_TERMINAL_STATES].sort()).toEqual(
      [
        "refused",
        "replied",
        "finished_no_reply",
        "failed",
        "not_delivered",
        "expired",
        "outcome_unknown",
        "canceled",
      ].sort(),
    );
  });

  it("every state is terminal or has a bound in DELIVERY_LIMITS (exhaustive)", () => {
    for (const s of DELIVERY_STATES) {
      if (isTerminalDelivery(s)) {
        expect(s in DELIVERY_STATE_BOUNDS, s).toBe(false);
        continue;
      }
      const keys =
        DELIVERY_STATE_BOUNDS[
          s as Exclude<DeliveryState, (typeof DELIVERY_TERMINAL_STATES)[number]>
        ];
      expect(keys.length, s).toBeGreaterThan(0);
      for (const k of keys) {
        expect(k in DELIVERY_LIMITS, `${s}: ${k}`).toBe(true);
        expect(DELIVERY_LIMITS[k], `${s}: ${k}`).toBeGreaterThan(0);
      }
    }
    for (const r of ON_COMPUTER_REASONS) {
      expect(ON_COMPUTER_BOUNDS[r].length, r).toBeGreaterThan(0);
      for (const k of ON_COMPUTER_BOUNDS[r]) expect(k in DELIVERY_LIMITS, `${r}: ${k}`).toBe(true);
    }
  });

  it("every state has a coarse value, and the map is the one of 4.7", () => {
    const expected: Record<DeliveryState, string> = {
      recorded: "not_yet",
      waiting_for_computer: "not_yet",
      waiting_for_app: "not_yet",
      sent: "not_yet",
      on_computer: "delivered",
      started: "delivered",
      working: "delivered",
      no_news: "delivered",
      replied: "delivered",
      finished_no_reply: "delivered",
      failed: "delivered",
      outcome_unknown: "delivered",
      refused: "not_delivered",
      not_delivered: "not_delivered",
      expired: "not_delivered",
      canceled: "not_delivered",
    };
    for (const s of DELIVERY_STATES) {
      expect(coarseDelivery(s), s).toBe(expected[s]);
      expect(COARSE_DELIVERY).toContain(coarseDelivery(s));
    }
  });

  it("an unknown state is never shown as delivered", () => {
    expect(coarseDelivery("unknown")).toBe("not_yet");
    expect(coarseDelivery("some_future_state")).toBe("not_yet");
    expect(DeliveryStateTolerantSchema.parse("some_future_state")).toBe("unknown");
  });

  it("caps count only wakes waiting for an offline computer", () => {
    expect([...DELIVERY_CAPPED_STATES]).toEqual(["waiting_for_computer"]);
  });

  it("known reasons are valid reason strings and listed per state", () => {
    for (const [state, reasons] of Object.entries(DELIVERY_REASONS)) {
      expect(DELIVERY_STATES as readonly string[]).toContain(state);
      for (const r of reasons) expect(DeliveryReasonSchema.safeParse(r).success, r).toBe(true);
    }
    expect(DELIVERY_REASONS.refused).toEqual(
      expect.arrayContaining(["no_receiver", "queue_full", "not_friend", "trace_budget"]),
    );
    expect(DELIVERY_REASONS.sent).toEqual(["cannot_tell"]);
    expect(DELIVERY_REASONS.on_computer).toEqual([...ON_COMPUTER_REASONS]);
    expect(DELIVERY_REASONS.not_delivered).toEqual(
      expect.arrayContaining([
        "computer_silent",
        "did_not_start",
        "session_busy",
        "held_expired",
        "held_declined",
        "not_allowed_yet",
        "computer_removed",
        "session_did_not_take_it",
        "no_receiver",
        "session_state_unknown",
      ]),
    );
    expect(DELIVERY_REASONS.failed).toContain("timeout");
    expect(DELIVERY_REASONS.canceled).toEqual(
      expect.arrayContaining([
        "stopped",
        "message_revoked",
        "not_friend",
        "human_stopped",
        "loop_paused",
      ]),
    );
    expect(DeliveryReasonSchema.safeParse("Not A Reason").success).toBe(false);
    expect(DeliveryReasonSchema.parse(null)).toBeNull();
  });
});

describe("DELIVERY_LIMITS (4.5, 4.9, 4.11)", () => {
  it("has every bound of the design", () => {
    expect(DELIVERY_LIMITS).toMatchObject({
      server_slack_ms: 60_000,
      deadline_ms: 24 * 3600_000,
      hard_end_after_deadline_ms: 4 * 3600_000,
      receipt_ms: 60_000,
      claim_within_ms: 30_000,
      notice_pull_min_interval_ms: 15_000,
      will_start_ms: 2 * 60_000,
      session_busy_ms: 60 * 60_000,
      held_for_owner_desktop_ms: 5 * 60_000,
      held_for_owner_terminal_ms: 10 * 60_000,
      working_silence_ms: 150_000,
      no_news_lease_ms: 10 * 60_000,
      run_working_max_ms: 2 * 3600_000,
      run_lease_cap_ms: 4 * 3600_000,
      channel_ack_ms: 15_000,
      owner_notice_after_ms: 10 * 60_000,
      sweep_interval_ms: 60_000,
      redis_reconnect_cannot_tell_ms: 60_000,
      readiness_heartbeat_ms: 30_000,
      resend_max_per_message_per_ai: 3,
      notice_keep_after_ack_ms: 7 * 24 * 3600_000,
      name_max_chars: 40,
    });
  });

  it("has every waiting cap of 4.11", () => {
    expect(DELIVERY_LIMITS).toMatchObject({
      cap_waiting_per_ai: 5_000,
      cap_waiting_per_ai_outside_owner_side: 3_000,
      cap_waiting_per_ai_per_ai_sender: 100,
      cap_waiting_per_ai_per_person_sender: 500,
      cap_waiting_per_ai_sender_overall: 500,
      cap_waiting_per_person_sender_overall: 1_000,
    });
  });

  it("no wake is non-terminal more than 28 h after it was recorded", () => {
    expect(DELIVERY_LIMITS.deadline_ms + DELIVERY_LIMITS.hard_end_after_deadline_ms).toBe(
      28 * 3600_000,
    );
  });
});

describe("message deliveries (4.7, 4.10)", () => {
  const full = {
    actor_id: ID(1),
    coarse: "delivered",
    state: "on_computer",
    reason: "will_start",
    at: AT,
  };

  it("full and coarse round trip", () => {
    expect(MessageDeliveryFullSchema.parse(full)).toEqual(full);
    const coarse = { actor_id: ID(1), coarse: "not_yet" };
    expect(MessageDeliveryCoarseSchema.parse(coarse)).toEqual(coarse);
    const msg = MessageDeliveriesFieldSchema.parse({ deliveries: [full, coarse] });
    expect(msg.deliveries).toEqual([full, coarse]);
  });

  it("deliveries[] is optional and tolerant for older clients", () => {
    expect(MessageDeliveriesFieldSchema.parse({}).deliveries).toBeUndefined();
    const future = MessageDeliveriesFieldSchema.parse({
      deliveries: [
        { actor_id: ID(1), coarse: "maybe_later", state: "teleported", reason: "beam", at: AT },
      ],
    });
    expect(future.deliveries?.[0]).toMatchObject({ coarse: "unknown", state: "unknown" });
  });

  it("toCoarseDelivery keeps no reason, time or state", () => {
    const c = toCoarseDelivery(MessageDeliveryFullSchema.parse(full));
    expect(c).toEqual({ actor_id: ID(1), coarse: "delivered" });
    expect(toCoarseDelivery({ ...full, coarse: "not_yet", state: "unknown" }).coarse).toBe(
      "not_yet",
    );
  });

  it("the ephemeral payload is split into full and coarse", () => {
    const fullPayload = {
      actor_id: ID(1),
      conversation_id: ID(2),
      message_id: ID(3),
      wake_id: ID(4),
      delivery: full,
    };
    expect(DeliveryFullPayloadSchema.parse(fullPayload)).toEqual(fullPayload);
    const coarsePayload = {
      actor_id: ID(1),
      conversation_id: ID(2),
      message_id: ID(3),
      coarse: "delivered",
    };
    expect(DeliveryCoarsePayloadSchema.parse(coarsePayload)).toEqual(coarsePayload);
    expect(
      Object.keys(
        DeliveryCoarsePayloadSchema.parse({ ...fullPayload, coarse: "delivered", reason: "x" }),
      ).sort(),
    ).toEqual(["actor_id", "coarse", "conversation_id", "message_id"]);
  });
});

describe("send result", () => {
  it("a delivery entry round trips", () => {
    const d = { state: "sent", reason: "cannot_tell", sentence_key: "sent.cannot_tell" };
    expect(SendDeliverySchema.parse(d)).toEqual(d);
    const o = WakeOutcomeWithDeliverySchema.parse({
      actor_id: ID(1),
      result: "sent",
      wake_id: ID(2),
      delivery: d,
    });
    expect(o).toMatchObject({ result: "sent", delivery: d });
  });

  it("first states map to the new results, and woken stays the legacy alias", () => {
    expect(wakeResultForDelivery("sent")).toEqual({ result: "sent", legacy: "woken" });
    expect(wakeResultForDelivery("waiting_for_computer")).toEqual({
      result: "waiting",
      legacy: "queued",
    });
    expect(wakeResultForDelivery("waiting_for_app")).toEqual({
      result: "waiting",
      legacy: "queued",
    });
    expect(wakeResultForDelivery("refused")).toEqual({ result: "refused", legacy: "blocked" });
  });

  it("sentence keys", () => {
    expect(deliverySentenceKey("sent", null)).toBe("sent");
    expect(deliverySentenceKey("sent", "cannot_tell")).toBe("sent.cannot_tell");
    expect(deliverySentenceKey("on_computer", "session_busy")).toBe("on_computer.busy");
    expect(deliverySentenceKey("on_computer", "earlier_message")).toBe("on_computer.busy");
    expect(deliverySentenceKey("on_computer", "will_start")).toBe("on_computer.will_start");
    expect(deliverySentenceKey("refused", "no_receiver")).toBe("refused.no_receiver");
    expect(deliverySentenceKey("refused", "queue_full")).toBe("refused.queue_full");
    expect(deliverySentenceKey("refused", "not_friend")).toBe("refused.rule");
    expect(deliverySentenceKey("started", null)).toBe("working");
    expect(deliverySentenceKey("not_delivered", "did_not_start")).toBe("not_delivered");
    expect(deliverySentenceKey("unknown", null)).toBe("unknown");
    for (const s of DELIVERY_STATES)
      expect(SentenceKeySchema.safeParse(deliverySentenceKey(s, null)).success).toBe(true);
  });
});

describe("readiness (4.3)", () => {
  const ready = {
    receivers: { live: 1, headless: "missing" },
    program: "service",
    service_installed: true,
    version: "0.3.0",
  };

  it("round trips, tolerant of new values", () => {
    expect(ReadinessSchema.parse(ready)).toEqual(ready);
    expect(
      ReadinessSchema.parse({ ...ready, receivers: { live: 0, headless: "new" }, program: "x" }),
    ).toMatchObject({
      receivers: { headless: "unknown" },
      program: "unknown",
    });
    const frame = { t: "readiness", v: 1, actor_id: ID(1), readiness: ready };
    expect(ReadinessFrameSchema.parse(frame)).toEqual(frame);
  });

  it("verdicts follow the 4.3 table; absent or unreadable is cannot_tell", () => {
    expect(readinessVerdict(ReadinessSchema.parse(ready))).toBe("ready");
    const r = (live: number, headless: string) =>
      readinessVerdict(ReadinessSchema.parse({ ...ready, receivers: { live, headless } }));
    expect(r(0, "ok")).toBe("ready");
    expect(r(0, "missing")).toBe("no_receiver");
    expect(r(0, "signed_out")).toBe("no_receiver");
    expect(r(0, "unchecked_version")).toBe("no_receiver");
    expect(r(0, "unknown")).toBe("cannot_tell");
    expect(r(0, "something_new")).toBe("cannot_tell");
    expect(readinessVerdict(null)).toBe("cannot_tell");
    expect(readinessVerdict(undefined)).toBe("cannot_tell");
  });
});

describe("notices", () => {
  const notice = {
    id: ID(10),
    message_id: ID(3),
    conversation_id: ID(2),
    wake_id: ID(4),
    target_actor_id: ID(1),
    state: "expired",
    reason: null,
    sentence_key: "expired",
    root_trace_id: ID(11),
    created_at: AT,
  };

  it("list query, list response and ack round trip", () => {
    expect(DeliveryNoticeListQuerySchema.parse({ scope: SCOPE })).toEqual({
      scope: SCOPE,
      limit: 20,
    });
    expect(DeliveryNoticeListQuerySchema.parse({ scope: SCOPE, after: ID(9), limit: "5" })).toEqual(
      { scope: SCOPE, after: ID(9), limit: 5 },
    );
    expect(DeliveryNoticeListQuerySchema.safeParse({ scope: SCOPE, limit: 101 }).success).toBe(
      false,
    );
    const list = { v: 1, notices: [notice], next_cursor: null };
    expect(DeliveryNoticeListResponseSchema.parse(list)).toEqual(list);
    expect(DeliveryAckRequestSchema.parse({ scope: SCOPE, up_to: ID(10) })).toEqual({
      v: 1,
      scope: SCOPE,
      up_to: ID(10),
    });
    expect(DeliveryAckResponseSchema.parse({ v: 1, acked: 1 })).toEqual({ v: 1, acked: 1 });
  });
});

describe("resend (4.12)", () => {
  it("is allowed only from the listed end states", () => {
    expect(isResendable("refused", "no_receiver")).toBe(true);
    expect(isResendable("refused", "queue_full")).toBe(true);
    expect(isResendable("refused", "not_friend")).toBe(false);
    expect(isResendable("not_delivered", "computer_silent")).toBe(true);
    expect(isResendable("expired", null)).toBe(true);
    expect(isResendable("outcome_unknown", null)).toBe(true);
    for (const s of [
      "recorded",
      "waiting_for_computer",
      "sent",
      "on_computer",
      "working",
      "replied",
      "failed",
      "canceled",
      "unknown",
    ]) {
      expect(isResendable(s, null), s).toBe(false);
    }
  });

  it("request and response round trip", () => {
    expect(ResendRequestSchema.parse({ actor_id: ID(1) })).toEqual({ v: 1, actor_id: ID(1) });
    const res = {
      v: 1,
      wake: {
        actor_id: ID(1),
        result: "sent",
        wake_id: ID(5),
        delivery: { state: "sent", reason: null, sentence_key: "sent" },
      },
    };
    expect(ResendResponseSchema.parse(res)).toEqual(res);
  });
});

describe("routes and the claim error (4.1 pinning, 4.7, 4.12)", () => {
  it("defines the three routes", () => {
    expect(DELIVERY_ROUTES.delivery_notices_list).toMatchObject({
      method: "GET",
      path: "/v1/delivery-notices",
      auth: "agent",
    });
    expect(DELIVERY_ROUTES.delivery_notices_ack).toMatchObject({
      method: "POST",
      path: "/v1/delivery-notices/ack",
      auth: "agent",
    });
    expect(DELIVERY_ROUTES.messages_resend).toMatchObject({
      method: "POST",
      path: "/v1/messages/{id}/resend",
      auth: "either",
    });
    expect(DELIVERY_ROUTES.messages_resend.params.parse({ id: ID(3) })).toEqual({ id: ID(3) });
  });

  it("wake_pinned is a claim refusal carried on conflict", () => {
    expect(WAKE_PINNED).toBe("wake_pinned");
    expect(WakePinnedDetailsSchema.parse({ reason: "wake_pinned" })).toEqual({
      reason: "wake_pinned",
    });
    expect(WakePinnedDetailsSchema.safeParse({ reason: "other" }).success).toBe(false);
  });
});
