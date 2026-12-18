// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { THINKING_LINE_TEMPLATE, workingLine } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { deliverySentence } from "../src/mcp/delivery-text.js";
import { describeStatus } from "../src/status/local.js";

describe("the computer's tools", () => {
  it("tell a sending AI the shared working sentence", () => {
    expect(deliverySentence({ state: "working" }, '"Rex"')).toBe(workingLine('"Rex"'));
  });
  it("tell the owner the shared thinking sentence", () => {
    expect(describeStatus("Rex", { phase: "thinking" })).toBe(
      THINKING_LINE_TEMPLATE.replace("{name}", "Rex"),
    );
  });
});
