// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  MessageSchema,
  NEW_WORK_LIMITS,
  SendMessageRequestSchema,
  WORK_KINDS,
  checkWorkKind,
  countsTowardHourlyLimit,
  countsTowardLoopGuard,
  hopCountFor,
  originHumanFor,
  resolveWorkKind,
} from "../src/index.js";
import { fixtures, id } from "./fixtures.js";
const message = fixtures.textMessage();

const req = (o: Record<string, unknown> = {}) => ({ client_msg_id: id(1), content: "hi", ...o });

describe("work_kind", () => {
  it("is optional on the request, so older clients are unchanged", () => {
    expect(SendMessageRequestSchema.safeParse(req()).success).toBe(true);
    expect(SendMessageRequestSchema.parse(req()).work_kind).toBeUndefined();
    for (const k of WORK_KINDS)
      expect(SendMessageRequestSchema.safeParse(req({ work_kind: k })).success).toBe(true);
    expect(SendMessageRequestSchema.safeParse(req({ work_kind: "other" })).success).toBe(false);
  });
  it("new work cannot be an answer", () => {
    expect(
      SendMessageRequestSchema.safeParse(req({ work_kind: "new_work", reply_to: id(2) })).success,
    ).toBe(false);
    expect(
      SendMessageRequestSchema.safeParse(req({ work_kind: "new_work", wake_id: id(3) })).success,
    ).toBe(false);
    expect(
      SendMessageRequestSchema.safeParse(
        req({ work_kind: "reply", reply_to: id(2), wake_id: id(3) }),
      ).success,
    ).toBe(true);
    expect(
      SendMessageRequestSchema.safeParse(req({ work_kind: "new_work", reply_to: null })).success,
    ).toBe(true);
    expect(checkWorkKind({ work_kind: "new_work", reply_to: id(2) })).toBe(
      "new_work_with_reply_to",
    );
    expect(checkWorkKind({ work_kind: "new_work", wake_id: id(2) })).toBe("new_work_with_wake");
    expect(checkWorkKind({})).toBeNull();
  });
  it("the client cannot set a trace or a hop count through this field", () => {
    const parsed = SendMessageRequestSchema.parse(
      req({ work_kind: "new_work", trace_id: id(9), hop_count: 0 }),
    );
    expect(parsed).not.toHaveProperty("trace_id");
    expect(parsed).not.toHaveProperty("hop_count");
  });
  it("the stored message carries it as server-written, tolerant and optional", () => {
    const msg = (o: Record<string, unknown>) =>
      MessageSchema.parse({ ...message, ...o }) as { work_kind?: string | null };
    expect(msg({}).work_kind).toBeUndefined();
    expect(msg({ work_kind: null }).work_kind).toBeNull();
    expect(msg({ work_kind: "new_work" }).work_kind).toBe("new_work");
    expect(msg({ work_kind: "from_the_future" }).work_kind).toBe("unknown");
  });
  it("hop counts: a person starts at 0, an AI's new work at 1 (never 0), a reply one further", () => {
    expect(hopCountFor("new_work", "human", 4)).toBe(0);
    expect(hopCountFor("reply", "human", 4)).toBe(0);
    expect(hopCountFor("new_work", "agent", 4)).toBe(1);
    expect(hopCountFor("new_work", "agent", 0)).toBe(1);
    expect(hopCountFor("reply", "agent", 4)).toBe(5);
    expect(countsTowardLoopGuard("new_work")).toBe(false);
    expect(countsTowardLoopGuard("reply")).toBe(true);
    expect(countsTowardLoopGuard(null)).toBe(true);
    expect(countsTowardLoopGuard(undefined)).toBe(true);
  });
  it("every AI message counts against its hourly limits, new work included", () => {
    expect(countsTowardHourlyLimit("agent")).toBe(true);
    expect(countsTowardHourlyLimit("human")).toBe(false);
  });
  it("an AI's new work is ignored while it holds a wake or inside the reply window, refused over the rate", () => {
    const lim = NEW_WORK_LIMITS.per_ai_per_conversation_per_hour;
    const free = { holds_claimed_wake: false, inside_reply_window: false, new_traces_last_hour: 0 };
    const x = { work_kind: "new_work" as const, sender_type: "agent" as const, ...free };
    expect(resolveWorkKind(x)).toEqual({ ok: true, kind: "new_work" });
    expect(resolveWorkKind({ ...x, holds_claimed_wake: true })).toEqual({
      ok: true,
      kind: "reply",
      ignored: "answers_claimed_wake",
    });
    expect(resolveWorkKind({ ...x, inside_reply_window: true })).toEqual({
      ok: true,
      kind: "reply",
      ignored: "inside_reply_window",
    });
    expect(resolveWorkKind({ ...x, holds_claimed_wake: true, new_traces_last_hour: lim })).toEqual({
      ok: true,
      kind: "reply",
      ignored: "answers_claimed_wake",
    });
    expect(resolveWorkKind({ ...x, new_traces_last_hour: lim - 1 })).toEqual({
      ok: true,
      kind: "new_work",
    });
    expect(resolveWorkKind({ ...x, new_traces_last_hour: lim })).toEqual({
      ok: false,
      reason: "new_work_rate",
    });
    expect(resolveWorkKind({ work_kind: "new_work", sender_type: "human" })).toEqual({
      ok: true,
      kind: "new_work",
    });
    expect(resolveWorkKind({ sender_type: "agent", ...free, new_traces_last_hour: 999 })).toEqual({
      ok: true,
      kind: "reply",
    });
    expect(resolveWorkKind({ ...x, reply_to: id(1) })).toEqual({
      ok: false,
      reason: "new_work_with_reply_to",
    });
  });
  it("two AIs answering each other with new_work stay on one chain and trip the hop guard", () => {
    const MAX_HOPS = 10;
    let hop = hopCountFor("reply", "human", 0);
    let tripped = -1;
    for (let turn = 1; turn <= 50 && tripped < 0; turn++) {
      const d = resolveWorkKind({
        work_kind: "new_work",
        sender_type: "agent",
        holds_claimed_wake: true,
        inside_reply_window: false,
        new_traces_last_hour: 0,
      });
      expect(d).toMatchObject({ ok: true, kind: "reply" });
      if (!d.ok) throw new Error("unreachable");
      expect(countsTowardLoopGuard(d.kind)).toBe(true);
      hop = hopCountFor(d.kind, "agent", hop);
      if (hop >= MAX_HOPS) tripped = turn;
    }
    expect(tripped).toBe(MAX_HOPS);
    const late = resolveWorkKind({
      work_kind: "new_work",
      sender_type: "agent",
      holds_claimed_wake: false,
      inside_reply_window: true,
      new_traces_last_hour: 0,
    });
    expect(late).toMatchObject({ ok: true, kind: "reply" });
    expect(hopCountFor("new_work", "agent", 9)).toBe(1);
  });
  it("work_kind never changes the origin human", () => {
    expect(originHumanFor.length).toBe(1);
    expect(originHumanFor({ sender_type: "agent", inherited: id(7) })).toBe(id(7));
    expect(originHumanFor({ sender_type: "agent", inherited: null })).toBeNull();
    expect(originHumanFor({ sender_type: "human", sender_id: id(8) })).toBe(id(8));
    const parsed = SendMessageRequestSchema.parse(
      req({ work_kind: "new_work", origin_human_id: id(9) }),
    );
    expect(parsed).not.toHaveProperty("origin_human_id");
  });
});
