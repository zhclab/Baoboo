// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { wantsStartNotice } from "../src/commands/run-modes.js";
import { SERVICE_ENV, SERVICE_LABEL } from "../src/commands/service.js";

describe("the login-item notice at the start of `run`", () => {
  it("a terminal run checks for a stale job", () => {
    expect(wantsStartNotice({ thisProcess: false }, {})).toBe(true);
    expect(wantsStartNotice({ thisProcess: false, wouldMigrate: false }, {})).toBe(true);
  });
  it("not while the file still names one AI: the migration rewrites it after the backup", () => {
    expect(wantsStartNotice({ thisProcess: false, wouldMigrate: true }, {})).toBe(false);
  });
  it("not in the login item's own process or under the service", () => {
    expect(wantsStartNotice({ thisProcess: true }, {})).toBe(false);
    expect(wantsStartNotice({ thisProcess: false }, { [SERVICE_ENV]: "1" })).toBe(false);
    expect(wantsStartNotice({ thisProcess: false }, { XPC_SERVICE_NAME: SERVICE_LABEL })).toBe(
      false,
    );
  });
});
