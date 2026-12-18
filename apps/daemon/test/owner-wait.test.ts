// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import path from "node:path";
import { OWNER_ALLOW_WAIT_MS } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { GRANT_WAIT_MS } from "../src/tasks/admission.js";

describe("the owner's-yes wait the friend is told about is the one this computer keeps", () => {
  it("the grant wait is OWNER_ALLOW_WAIT_MS (25 minutes)", () => {
    expect(OWNER_ALLOW_WAIT_MS).toBe(25 * 60_000);
    expect(GRANT_WAIT_MS).toBe(OWNER_ALLOW_WAIT_MS);
  });
  it("a parked message's default wait is OWNER_ALLOW_WAIT_MS, never a number of its own", () => {
    const src = readFileSync(path.join(__dirname, "../src/session-bind/dispatcher.ts"), "utf8");
    expect(src).toMatch(/this\.o\.rosterWaitMs \?\? OWNER_ALLOW_WAIT_MS\)/);
    expect(src).not.toMatch(/rosterWaitMs \?\? \d/);
  });
});
