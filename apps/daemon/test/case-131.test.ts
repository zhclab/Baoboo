// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ClientTooOldDetailsSchema, CLOSE_CODES } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { endedExit } from "../src/commands/run-modes.js";
import { ENGINE_EXIT, RESTART_EXIT } from "../src/core/supervisor.js";

describe("the 4426 ends stay distinct", () => {
  it("every engine exit code is distinct, and none is the update-restart code", () => {
    const codes = Object.values(ENGINE_EXIT);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).not.toContain(RESTART_EXIT);
    expect(CLOSE_CODES.upgrade_required).toBe(4426);
  });

  it("the earlier change's floor reason is exactly the one reads as 'this computer already ran a newer version'", () => {
    expect(
      ClientTooOldDetailsSchema.parse({ reason: "client_too_old", minimum_version: "0.3.0" })
        .reason,
    ).toBe("client_too_old");
    expect(endedExit([{ lastFatal: { code: 4426, upgrade: "client_too_old" } }])).toBe(
      ENGINE_EXIT.tooOld,
    );
  });

  it("any other 4426 is 'the server needs a newer version'; a refusal and a removal are their own ends", () => {
    expect(endedExit([{ lastFatal: { code: 4426, upgrade: "other" } }])).toBe(
      ENGINE_EXIT.upgradeRequired,
    );
    expect(endedExit([{ lastFatal: { code: 4426 } }])).toBe(ENGINE_EXIT.upgradeRequired);
    expect(endedExit([{ lastFatal: { code: 4403, refused: true } }])).toBe(ENGINE_EXIT.refused);
    expect(endedExit([{ lastFatal: { code: 4403 } }])).toBe(ENGINE_EXIT.ended);
    expect(endedExit([{ lastFatal: { code: 4409, replaced: true } }])).toBe(ENGINE_EXIT.replaced);
    expect(
      new Set([
        ENGINE_EXIT.tooOld,
        ENGINE_EXIT.upgradeRequired,
        ENGINE_EXIT.refused,
        ENGINE_EXIT.ended,
      ]).size,
    ).toBe(4);
  });
});
