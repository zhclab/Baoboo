// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { whyNoIndexReport } from "../src/tasks/approvals.js";

const ok = { hasStore: true, hasBinding: true, declared: true, state: "ok", hasDocument: true };
describe("whyNoIndexReport", () => {
  it("is null when a report can be sent", () => expect(whyNoIndexReport(ok)).toBeNull());
  it.each([
    [{ hasStore: false }, "no_grants_store"],
    [{ hasBinding: false }, "no_binding"],
    [{ declared: false }, "grants_capability_not_declared"],
    [{ state: "corrupt" }, "grants_file_corrupt"],
    [{ state: undefined }, "grants_file_unreadable"],
    [{ hasDocument: false }, "grants_file_empty"],
  ])("names %j", (change, why) => expect(whyNoIndexReport({ ...ok, ...change })).toBe(why));
});
