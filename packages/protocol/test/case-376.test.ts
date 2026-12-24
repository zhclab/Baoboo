// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { GrantRequestsResponseSchema, MY_LEVEL_STATES, MyGrantLevelSchema } from "../src/index.js";

const id = "01a1e1a9-bd33-74f3-96d6-2f3282c42980";
const at = "2026-11-15T10:00:00.000Z";

describe("my_level", () => {
  it("an older server's answer without the fields still parses", () => {
    expect(GrantRequestsResponseSchema.safeParse({ v: 1, requests: [] }).success).toBe(true);
  });

  it("known, none and unknown are the only states; unknown carries no level", () => {
    expect([...MY_LEVEL_STATES]).toEqual(["known", "none", "unknown"]);
    const unknown = { my_level: null, my_chat_levels: [], my_level_state: "unknown" };
    expect(MyGrantLevelSchema.parse(unknown)).toEqual(unknown);
    expect(MyGrantLevelSchema.safeParse({ ...unknown, my_level_state: "maybe" }).success).toBe(
      false,
    );
  });

  it("a level is level, budget and report time; a chat level adds the chat; nothing else", () => {
    const ok = {
      v: 1,
      requests: [],
      my_level: { level: "ask", budget: "standard", reported_at: at },
      my_chat_levels: [{ conversation_id: id, level: "codrive", budget: "heavy", reported_at: at }],
      my_level_state: "known",
    };
    expect(GrantRequestsResponseSchema.safeParse(ok).success).toBe(true);
    const extra = { ...ok, my_level: { ...ok.my_level, grantee_id: id } };
    expect(GrantRequestsResponseSchema.safeParse(extra).success).toBe(false);
    expect(
      GrantRequestsResponseSchema.safeParse({ ...ok, my_level: { ...ok.my_level, level: "root" } })
        .success,
    ).toBe(false);
  });
});
