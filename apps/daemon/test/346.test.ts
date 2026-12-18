// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  BUILTIN_ENTRIES,
  builtinHostRules,
  claudeVersionMeasured,
  levelVerdict,
} from "../src/session-bind/host-rules.js";

const V = "2.1.346";

describe("the shipped table lists 2.1.346", () => {
  it("macOS lists format rules and Ask only; Linux lists nothing", () => {
    const rows = BUILTIN_ENTRIES.filter((e) => e.version === V);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ platform: "darwin", host: "claude-code", levels: ["ask"] });
    const mac = builtinHostRules("darwin");
    expect(claudeVersionMeasured(mac, V)).toBe(true);
    expect(levelVerdict(mac, "claude-code", "ask", V)).toBe("listed");
    expect(levelVerdict(mac, "claude-code", "sandbox", V)).toBe("unchecked");
    expect(claudeVersionMeasured(builtinHostRules("linux"), V)).toBe(false);
  });
  it("the next version nobody measured stays unlisted", () => {
    expect(claudeVersionMeasured(builtinHostRules("darwin"), "2.1.348")).toBe(false);
  });
});
