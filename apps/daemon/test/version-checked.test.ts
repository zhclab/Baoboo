// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ClaudeCodeHost } from "../src/session-bind/claude-host.js";
import {
  builtinHostRules,
  claudeVersionMeasured,
  tableOf,
} from "../src/session-bind/host-rules.js";
import type { BoundSession } from "../src/session-bind/types.js";

const binding: BoundSession = {
  host: "claude-code",
  nativeSessionId: "sid-1",
  workdir: "/w",
  transport: "inbox_socket",
  boundAt: "",
  permissionSnapshot: null,
  mode: "collaborate",
};

describe("a Claude Code version is 'checked' exactly when the measured table in force lists it", () => {
  const darwin = builtinHostRules("darwin");

  it("the measured 2.1.330 is checked; a version of the old range that was never measured is not", () => {
    const h = new ClaudeCodeHost({ binding, platform: "darwin", rules: () => darwin });
    expect(h.versionVerified("2.1.330")).toBe(true);
    expect(h.versionVerified("2.1.325")).toBe(true);
    expect(h.versionVerified("2.1.310")).toBe(false);
    expect(h.versionVerified("2.1.999")).toBe(false);
    expect(h.versionVerified(undefined)).toBe(false);
  });

  it("follows the table: a version a signed file adds becomes checked, a removed one stops being checked", () => {
    let table = darwin;
    const h = new ClaudeCodeHost({ binding, platform: "darwin", rules: () => table });
    expect(h.versionVerified("2.1.350")).toBe(false);
    table = tableOf(
      [
        {
          platform: "darwin",
          host: "claude-code",
          version: "2.1.350",
          rules: ["registry", "transcript", "stream"],
          levels: [],
        },
      ],
      "darwin",
      darwin,
    );
    expect(h.versionVerified("2.1.350")).toBe(true);
    table = { serial: 9, hosts: { "claude-code": { registry: [], transcript: [], stream: [] } } };
    expect(h.versionVerified("2.1.330")).toBe(false);
  });

  it("one rule: a version listed for only some format rules is not checked (the doctor's rule)", () => {
    const partial = tableOf(
      [
        {
          platform: "darwin",
          host: "claude-code",
          version: "2.1.351",
          rules: ["stream"],
          levels: [],
        },
      ],
      "darwin",
    );
    expect(claudeVersionMeasured(partial, "2.1.351")).toBe(false);
    expect(claudeVersionMeasured(darwin, "2.1.330")).toBe(true);
  });
});
