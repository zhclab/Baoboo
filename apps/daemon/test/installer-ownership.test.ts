// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { shortHome } from "./helpers.js";
import {
  buildPlist,
  plistPath,
  serviceCommand,
  type ServiceDeps,
} from "../src/commands/service.js";
import { main } from "../src/cli.js";
import { ConfigError } from "../src/core/config.js";
import { readinessDecision, readinessGuidance } from "../src/commands/install-readiness.js";

const { setup, notice } = vi.hoisted(() => ({ setup: vi.fn(), notice: vi.fn() }));
vi.mock("../src/commands/setup.js", async (load) => ({
  ...(await load<typeof import("../src/commands/setup.js")>()),
  setupCommand: setup,
}));
vi.mock("../src/commands/update.js", async (load) => ({
  ...(await load<typeof import("../src/commands/update.js")>()),
  updateNotice: notice,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setup.mockReset();
  notice.mockReset();
});

it.each([false, true])(
  "a handled setup update belongs to its interpreter, installer=%s",
  async (installer) => {
    vi.stubEnv("BAOBOO_HOME", shortHome());
    vi.stubEnv("BAOBOO_INSTALLER_SETUP", installer ? "1" : "");
    setup.mockRejectedValue(
      new ApiError({
        status: 426,
        code: "upgrade_required",
        message: "This copy is too old",
        retryable: false,
        fromServer: true,
      }),
    );
    const output: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(
      (text) => (output.push(String(text)), true),
    );
    const code = await main(["setup"]);
    if (installer) {
      expect(code).toBe(4);
      expect(notice).not.toHaveBeenCalled();
      expect(output.join("")).toMatch(/Baoboo menu.*Check for Updates/);
      expect(output.join("")).not.toMatch(/^ {2}baoboo (update|setup)$/m);
    } else {
      expect(code).toBe(1);
      expect(notice).toHaveBeenCalledOnce();
      expect(output.join("")).toMatch(/^ {2}baoboo update$/m);
    }
  },
);

it.each(["no_screen", "foreign", "other_copy", "requested"] as const)(
  "the standalone restart reports %s from the service instead of discarding the evidence",
  async (test) => {
    const userHome = shortHome();
    const home = shortHome();
    const script = path.join(userHome, "baoboo.mjs");
    fs.writeFileSync(script, "");
    const file = plistPath(userHome);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      test === "foreign"
        ? "not Baoboo's file"
        : buildPlist({
            node: process.execPath,
            script,
            home: test === "other_copy" ? userHome : home,
          }),
    );
    const before = fs.readFileSync(file);
    const calls: string[][] = [];
    const deps: ServiceDeps = {
      platform: "darwin",
      userHome,
      uid: 501,
      env: {},
      launchctl: async (a) => {
        calls.push(a);
        if (test === "no_screen")
          return { code: 125, out: "Domain does not support specified action" };
        return { code: 0, out: "" };
      },
    };
    const records: unknown[] = [];
    const code = await serviceCommand({
      sub: "restart",
      home,
      argv1: script,
      deps,
      env: {},
      restartObservation: (proof: unknown) => records.push(proof),
      out: () => {},
    });
    expect(fs.readFileSync(file)).toEqual(before);
    if (test === "requested") {
      expect([code, records]).toEqual([0, [{ kind: "requested" }]]);
      expect(calls.filter((a) => a[0] === "kickstart")).toHaveLength(1);
    } else {
      expect([code, records]).toEqual([1, [{ kind: "refused", reason: test }]]);
      expect(calls.filter((a) => a[0] !== "print")).toEqual([]);
    }
  },
);

it("the legacy terminal update notice is not consumed by the installer handoff", async () => {
  vi.stubEnv("BAOBOO_HOME", shortHome());
  vi.stubEnv("BAOBOO_INSTALLER_SETUP", "1");
  updateNoticeWouldAdvise();
  setup.mockResolvedValue(0);
  expect(await main(["setup"])).toBe(0);
  expect(notice).not.toHaveBeenCalled();
  expect(setup).toHaveBeenCalledOnce();
  expect(process.env.BAOBOO_INSTALLER_SETUP).toBeUndefined();
});

function updateNoticeWouldAdvise() {
  notice.mockImplementation(() =>
    process.stderr.write("A newer version is available. Run baoboo update."),
  );
}

it("a handled installer setup parsing error is the CLI's recovery, not a shell retry", async () => {
  vi.stubEnv("BAOBOO_HOME", shortHome());
  vi.stubEnv("BAOBOO_INSTALLER_SETUP", "1");
  const out: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((text) => (out.push(String(text)), true));
  expect(await main(["setup", "--unknown-setup-option"])).toBe(4);
  expect(out.join("")).toMatch(/doesn't know the option --unknown-setup-option/);
  expect(out.join("")).toContain("baoboo --help");
  expect(setup).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});

it("the migration recovery is one immediate command, with a conditional installer replay", () => {
  for (const token of [false, true]) {
    const text = readinessGuidance(
      readinessDecision({ code: 6, reason: "migration_failed" }, "migration", { token }),
    );
    expect(text).toMatch(
      /To finish, run:\n {2}baoboo migrate\nThen paste the install command again\.$/,
    );
    expect(text.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo migrate"]);
  }
});

it("an installer setup plain error gets one explicit diagnostic, not bare prose", async () => {
  vi.stubEnv("BAOBOO_HOME", shortHome());
  vi.stubEnv("BAOBOO_INSTALLER_SETUP", "1");
  setup.mockRejectedValue(new Error("The settings could not be read."));
  const out: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((text) => (out.push(String(text)), true));
  expect(await main(["setup"])).toBe(4);
  expect(out.join("").match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo doctor"]);
  expect(out.join("")).not.toMatch(/baoboo setup|baoboo update/);
});

it("a newer config in installed Mac setup keeps the app's own update path", async () => {
  vi.stubEnv("BAOBOO_HOME", shortHome());
  vi.stubEnv("BAOBOO_INSTALLER_SETUP", "1");
  setup.mockRejectedValue(
    new ConfigError("This is older than the settings. Run:\n  baoboo update", "newer"),
  );
  const out: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((text) => (out.push(String(text)), true));
  expect(await main(["setup"])).toBe(4);
  expect(out.join("")).toContain("Check for Updates");
  expect(out.join("")).not.toMatch(/^ {2}baoboo (setup|update|doctor)$/m);
});
