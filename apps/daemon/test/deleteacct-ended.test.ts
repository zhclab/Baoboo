// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { endedExit } from "../src/commands/run-modes.js";
import { fatalLine } from "../src/commands/run.js";
import { ENGINE_EXIT } from "../src/core/supervisor.js";

describe("account deleted after a deletion request", () => {
  const f = { code: 4403, reason: "account deleted", refused: true, accountDeleted: true };
  it("the exit code is its own, not 'ended'", () => {
    expect(endedExit([{ lastFatal: f }])).toBe(ENGINE_EXIT.accountDeleted);
    expect(endedExit([{ lastFatal: { code: 4403 } }])).toBe(ENGINE_EXIT.ended);
  });
  it("the line says the account is deleted and gives the one step that is left", () => {
    const l = fatalLine(f);
    expect(l).toContain("account that owned this AI was deleted");
    expect(l).toContain("baoboo uninstall --delete-keys");
    expect(l).not.toMatch(/Connect another computer/i);
  });
});
