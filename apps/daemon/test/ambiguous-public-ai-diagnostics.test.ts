// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { aiCommand } from "../src/commands/ai.js";
import { runChecks } from "../src/commands/doctor.js";
import { canShowLocalAiSelectors } from "../src/core/cli-error.js";
import { AmbiguousPublicAiError, ConfigSchema, ConfigStore } from "../src/core/config.js";
import * as lock from "../src/core/lock.js";
import { assignFolder } from "../src/core/migrate/steps/folders.js";

const home = "/nonexistent/baoboo-ambiguous-ai-fixture";
const id = "48273915";
const cfg = ConfigSchema.parse({
  agents: [
    {
      handle: id,
      actor_id: "11111111-1111-7111-8111-111111111111",
      device_id: "21111111-1111-7111-8111-111111111111",
    },
    {
      handle: id,
      actor_id: "12222222-2222-7222-8222-222222222222",
      device_id: "22222222-2222-7222-8222-222222222222",
    },
  ],
});
afterEach(() => vi.restoreAllMocks());

describe("ambiguous public AI diagnostics", () => {
  it("keeps the specific error in the AI control, doctor and local folder commands", async () => {
    vi.spyOn(ConfigStore.prototype, "load").mockReturnValue(cfg);
    const remove = vi.fn(async () => []);
    const confirm = vi.fn(async () => "deny" as const);
    const run = vi.fn(async () => "unused");
    const fetch = vi.fn(async () => {
      throw new Error("the ambiguity should refuse before fetching");
    });
    const release = vi.fn();
    vi.spyOn(lock, "acquireLock").mockReturnValue(release);

    await expect(
      aiCommand({
        home,
        argv: ["stop", id],
        out: vi.fn(),
        deps: {
          guard: () => undefined,
          which: () => undefined,
          version: async () => undefined,
          pair: async () => undefined,
          openUrl: vi.fn(),
          report: async () => false,
          confirm,
          remove,
        },
      }),
    ).rejects.toThrow(AmbiguousPublicAiError);
    expect(confirm).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    await expect(
      runChecks(
        {
          platform: "linux",
          env: {},
          home,
          userHome: home,
          nodeVersion: "22.0.0",
          fetch,
          which: () => undefined,
          run,
          readText: () => undefined,
          daemonRunning: () => false,
          authenticate: async () => undefined,
          bindingOf: () => ({ bound: false, pending: false, rosterSize: undefined }),
          liveStatus: () => [],
          serviceInstalled: () => undefined,
        },
        { ai: id },
      ),
    ).rejects.toThrow(AmbiguousPublicAiError);
    expect(run).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    const rename = vi.fn();
    expect(() => assignFolder({ home, folder: "fixture", ai: id, rename })).toThrow(
      AmbiguousPublicAiError,
    );
    expect(rename).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps full selectors out of machine or unverified terminals", () => {
    const ownerTerminal = vi.fn(() => true);
    for (const [command, args, terminal] of [
      ["mcp", [], true],
      ["share", ["--this-conversation"], true],
      ["sharing", ["--json"], true],
      ["ai", ["--json=true"], true],
      ["doctor", [], true],
      ["stop-sharing", [], true],
      ["migrate", [], true],
      ["share", [], false],
    ] as const) {
      expect(canShowLocalAiSelectors({ command, args, terminal, ownerTerminal })).toBe(false);
    }
    expect(ownerTerminal).not.toHaveBeenCalled();
    expect(
      canShowLocalAiSelectors({ command: "share", args: [], terminal: true, ownerTerminal }),
    ).toBe(true);
    expect(
      canShowLocalAiSelectors({
        command: "share",
        args: [],
        terminal: true,
        ownerTerminal: () => false,
      }),
    ).toBe(false);
  });
});
