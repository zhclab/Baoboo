// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { CLOSED_ROOT_HOLD, FIXED_CLOSURE_HOLD } from "../src/adapters/policy.js";
import { OTHER_CHAT_REFUSED, OTHER_CHAT_USE_REFUSED } from "../src/mcp/send-scope.js";

describe("new texts", () => {
  it("a project in a system folder has one text, whichever closed place holds it", () => {
    expect(FIXED_CLOSURE_HOLD).toBe(CLOSED_ROOT_HOLD);
    expect(CLOSED_ROOT_HOLD).toBe(
      "This project is in a system folder, so friends can't ask about it. Move it to a normal folder such as your home folder.",
    );
  });
  it("'only the chat it came from' has one wording for sending and using", () => {
    expect(OTHER_CHAT_REFUSED("c1")).toBe(OTHER_CHAT_USE_REFUSED("c1"));
    expect(OTHER_CHAT_REFUSED("c1")).toMatch(/^Not done: .*chat_id c1\)\. Answer there\.$/);
  });
});
