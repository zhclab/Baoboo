// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { ContextMessage } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { buildEnvelope } from "../src/session-bind/envelope.js";

const CHAT = "0193a5c2-7b1e-7000-8000-0000000c0002";
const base = {
  nonce: "n1",
  chatId: CHAT,
  chatName: "Dev group",
  fromName: "Bob",
  fromBaobooId: "10306254",
  role: "friend" as const,
  mode: "collaborate" as const,
  flagged: false,
  text: "what now?",
};
const ctx = (seq: number, text = `m${seq}`): ContextMessage => ({
  message_id: `0193a5c2-7b1e-7000-8000-${String(seq).padStart(12, "0")}`,
  seq,
  sender: {
    actor_id: "0193a5c2-7b1e-7000-8000-00000000d001",
    type: "human",
    display_name: "Dave",
    baoboo_id: "55512345",
  },
  role: "friend",
  msg_type: "text",
  text,
  created_at: "2026-11-10T00:00:00.000Z",
});
const cutLine = (t: string) =>
  t.split("\n").find((l) => l.includes("This is a limited excerpt of the chat"));

describe("r2: the envelope says when earlier context was cut", () => {
  it("the server's cap was reached (20 entries): said, with the call and the oldest seq shown", () => {
    const t = buildEnvelope({
      ...base,
      context: Array.from({ length: 20 }, (_, i) => ctx(31 + i)),
    });
    const l = cutLine(t)!;
    expect(l).toBeTruthy();
    expect(l).toContain(`im_get_messages with chat_id="${CHAT}" and before_seq=31`);
  });
  it("the envelope's own budget cut entries: said, before_seq is the oldest one still shown", () => {
    const big = "x".repeat(3000);
    const t = buildEnvelope({
      ...base,
      context: [...Array.from({ length: 11 }, (_, i) => ctx(i + 1, big)), ctx(12, "last")],
    });
    const shown = [...t.matchAll(/\[earlier\]/g)].length;
    expect(shown).toBeLessThan(12);
    expect(t).toContain("last");
    expect(cutLine(t)).toContain(`before_seq=${12 - shown + 1}`);
  });
  it("a short context with nothing cut: no such line", () => {
    expect(cutLine(buildEnvelope({ ...base, context: [ctx(4), ctx(5)] }))).toBeUndefined();
    expect(cutLine(buildEnvelope(base))).toBeUndefined();
  });
});
