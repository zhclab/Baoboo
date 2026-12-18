// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { viewOf } from "../sidecar/background.js";
import { parseStatus } from "../src/bridge.js";

describe("a too-old computer is 'Update Baoboo', not 'offline'", () => {
  it.each(["client_too_old", "upgrade_required"] as const)("failed / %s", (reason) => {
    expect(viewOf({ actual: "failed", reason } as never)).toEqual({
      state: "offline",
      update_needed: reason,
    });
  });
  it("other failures stay offline without the update flag", () => {
    for (const reason of ["crashed", "ended", "refused", undefined])
      expect(viewOf({ actual: "failed", reason } as never)).toEqual({ state: "offline" });
  });
  it("the bridge keeps the flag for the web app", () => {
    const s = parseStatus({
      version: "0.3.0",
      state: "offline",
      paused: false,
      server: "https://api.test",
      agents: [
        {
          id: "1234 5678",
          actor_id: "a",
          device_id: "d",
          driver: "codex",
          state: "offline",
          update_needed: "upgrade_required",
        },
      ],
    });
    expect(s.agents[0]!.update_needed).toBe("upgrade_required");
  });
});
