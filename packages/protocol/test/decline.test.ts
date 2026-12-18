// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { GRANT_ROUTES } from "../src/index.js";

describe("decline body: an optional reason, nothing else", () => {
  const body = GRANT_ROUTES.grant_request_decline.body;
  it("accepts { v: 1 } and { v: 1, because: 'not_available' }", () => {
    expect(body.safeParse({ v: 1 }).success).toBe(true);
    expect(body.safeParse({ v: 1, because: "not_available" }).success).toBe(true);
  });
  it("refuses any other reason, and any other field (the client never names an outcome)", () => {
    expect(body.safeParse({ v: 1, because: "unsupported" }).success).toBe(false);
    expect(body.safeParse({ v: 1, because: "" }).success).toBe(false);
    expect(body.safeParse({ v: 1, outcome: "unsupported" }).success).toBe(false);
    expect(body.safeParse({ v: 1, because: "not_available", level: "codrive" }).success).toBe(
      false,
    );
  });
});
