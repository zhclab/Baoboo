// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { offerLevelsForTests } from "../src/tasks/admission.js";
import { hostLevelsFor } from "../src/tasks/admission.js";
import {
  CODEX_LEVELS_MEASURED,
  checkInventory,
  codexProfileValue,
  codexTaskArgs,
} from "../src/tasks/codex-task.js";

const T = "/private/tmp/bb-1a2b3c4d/9f0e";

describe("Codex Sandbox building blocks", () => {
  it("the profile gives the run temp write after /private/tmp none; only on Sandbox, only the earlier change's shape", () => {
    const v = codexProfileValue("sandbox", ["/usr/bin"], [], undefined, T);
    expect(v.indexOf(`"/private/tmp"="none"`)).toBeGreaterThan(0);
    expect(v.indexOf(`"${T}"="write"`)).toBeGreaterThan(v.indexOf(`"/private/tmp"="none"`));
    expect(() => codexProfileValue("ask", [], [], undefined, T)).toThrow();
    expect(() => codexProfileValue("sandbox", [], [], undefined, "/private/tmp")).toThrow();
    expect(() => codexProfileValue("sandbox", [], [], undefined, `${T}"="write`)).toThrow();
    const argv = codexTaskArgs({
      level: "sandbox",
      sourceThreadId: "00000000-0000-7000-8000-000000000002",
      cwd: "/copy",
      runTemp: T,
      mcp: { url: "http://127.0.0.1:1/mcp", bearerEnv: "BAOBOO_TASK_TOKEN" },
    });
    expect(argv.join(" ")).toContain(`"${T}"="write"`);
  });

  it("the inventory accepts the run temp only as exactly that path with write, and requires it when given", () => {
    const inv = {
      forkedFrom: undefined,
      tools: [],
      mcpTools: [],
      mcpNamespaces: [],
      skills: [],
      skillRoots: [],
      profileId: "baoboo_sbx",
      workspaceAccess: "write",
      minimalRead: true,
      extraReadRoots: [],
      network: "restricted",
      disabledPluginIds: undefined,
      fsEntries: [
        { kind: "special:minimal", access: "read" },
        { kind: "path", path: "/copy", access: "write" },
        ...[
          "/private/tmp",
          "/tmp",
          "/System/Volumes/Data/private/tmp",
          "/private/var/tmp",
          "/var/tmp",
          "/System/Volumes/Data/private/var/tmp",
        ].map((p) => ({ kind: "path", path: p, access: "deny" })),
      ],
    };
    const want = {
      level: "sandbox" as const,
      cwd: "/copy",
      codexHome: "/h",
      devRoots: [],
      denyFiles: [],
      taskTools: [],
    };
    const withTemp = {
      ...inv,
      fsEntries: [...inv.fsEntries, { kind: "path", path: T, access: "write" }],
    };
    expect(checkInventory(inv, want)).toEqual({ ok: true });
    expect(checkInventory(withTemp, { ...want, runTemp: T })).toEqual({ ok: true });
    expect(checkInventory(inv, { ...want, runTemp: T })).toEqual({
      ok: false,
      why: "run_temp_missing",
    });
    expect(checkInventory(withTemp, want)).toMatchObject({ ok: false });
    expect(
      checkInventory(
        {
          ...inv,
          fsEntries: [...inv.fsEntries, { kind: "path", path: `${T}x`, access: "write" }],
        },
        { ...want, runTemp: T },
      ),
    ).toMatchObject({ ok: false });
  });

  it("Codex Sandbox is reported unsupported until its version is measured AND the Sandbox switch is on", () => {
    expect(CODEX_LEVELS_MEASURED.sandbox).toEqual([]);
    const measured = { ask: [], sandbox: ["0.167.1"] };
    const at = (sw: boolean, m?: typeof measured) =>
      hostLevelsFor(
        "codex",
        "darwin",
        false,
        { version: "0.167.1", ...(m ? { measured: m } : {}) },
        undefined,
        undefined,
        sw,
      ).sandbox;
    expect(at(false)).toEqual({ state: "unsupported", reason: "host_version_unverified" });
    expect(at(true)).toEqual({ state: "unsupported", reason: "host_version_unverified" });
    expect(at(false, measured)).toEqual({ state: "unsupported", reason: "host_path_off" });
    expect(at(true, measured)).toEqual({ state: "supported" });
    expect(hostLevelsFor("codex", "darwin").sandbox.state).toBe("unsupported");
  });
});

beforeAll(() => offerLevelsForTests(["ask", "sandbox", "codrive"]));
afterAll(() => offerLevelsForTests(undefined));
