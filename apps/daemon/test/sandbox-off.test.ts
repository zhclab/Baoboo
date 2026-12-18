// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  CLAUDE_SANDBOX_MEASURED,
  SANDBOX_FOR_FRIENDS,
  hostLevelsFor,
} from "../src/tasks/admission.js";
import { CODEX_LEVELS_MEASURED } from "../src/tasks/codex-task.js";

describe("Sandbox is off and unsupported in this build", () => {
  it("the switch is off and nothing is measured", () => {
    expect(SANDBOX_FOR_FRIENDS).toBe(false);
    expect(CLAUDE_SANDBOX_MEASURED).toEqual([]);
    expect(CODEX_LEVELS_MEASURED.sandbox).toEqual([]);
  });

  const hosts = ["claude-code", "claude-desktop", "codex", "agy", "app:cursor"] as const;
  const platforms = ["darwin", "linux", "win32"] as const;
  const versions = [
    undefined,
    "2.1.325",
    "0.167.1",
    { version: "0.167.1" },
    { version: "0.169.0", measured: { ask: [], sandbox: [] } },
  ];

  it("every host, platform and version reports Sandbox unsupported, with a reason (report and engine defaults)", () => {
    for (const host of hosts)
      for (const platform of platforms)
        for (const v of versions) {
          const report = hostLevelsFor(host as never, platform, undefined, v as never);
          const label = `${host} ${platform} ${JSON.stringify(v)}`;
          expect([label, report.sandbox.state]).toEqual([label, "unsupported"]);
          expect([label, typeof report.sandbox.reason]).toEqual([label, "string"]);
          const engine = hostLevelsFor(
            host as never,
            platform,
            undefined,
            v as never,
            undefined,
            undefined,
            undefined,
          );
          expect([label, engine.sandbox.state]).toEqual([label, "unsupported"]);
        }
  });
});
