// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { deliverySentence } from "../src/mcp/delivery-text.js";

describe("expired because the app did not check", () => {
  it("has its own sentence; any other expiry keeps the computer's", () => {
    expect(deliverySentence({ state: "expired", reason: "app_did_not_check" }, '"Gwen"')).toMatch(
      /^Not delivered: "Gwen"'s app did not check for messages within a day\./,
    );
    expect(deliverySentence({ state: "expired", reason: null }, '"Gwen"')).toMatch(
      /expired before Baoboo confirmed a start/,
    );
  });
});
