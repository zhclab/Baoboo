// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { hostContext, stateFolder } from "../src/core/host-paths.js";
import {
  TEST_MARKERS,
  TestStateFolderError,
  assertTestStateFolder,
  testMarker,
} from "../src/core/test-state-guard.js";
import {
  anchorRoot,
  explicitTestStateFolder,
  relocateAnchorRootForTests,
} from "../src/session-bind/roster-anchor.js";

const suiteRoot = hostContext().env.BAOBOO_TEST_STATE_DIR;
afterEach(() => {
  relocateAnchorRootForTests(suiteRoot);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function noTestStateFolder(): void {
  relocateAnchorRootForTests(undefined);
  vi.stubEnv("BAOBOO_TEST_STATE_DIR", "");
}

const realFolder = stateFolder(os.userInfo().homedir, process.platform, {});
const realEntries = (): string[] | null => {
  try {
    return fs.readdirSync(realFolder).sort();
  } catch {
    return null;
  }
};

describe("test markers", () => {
  it("every marker counts on its own; an empty value and an ordinary environment do not", () => {
    for (const k of TEST_MARKERS) expect(testMarker({ [k]: "1" })).toBe(k);
    expect(testMarker({ NODE_ENV: "test" })).toBe("NODE_ENV=test");
    expect(testMarker({ VITEST: "" })).toBeUndefined();
    expect(testMarker({ HOME: "/Users/x", NODE_ENV: "production" })).toBeUndefined();
  });

  it("a marker with no test state folder is refused; with one, or outside a test, nothing is refused", () => {
    expect(() => assertTestStateFolder({ VITEST: "true" }, undefined)).toThrow(
      TestStateFolderError,
    );
    expect(() => assertTestStateFolder({ BAOBOO_TEST: "1" }, "")).toThrow(/inside a test/);
    expect(() => assertTestStateFolder({ VITEST: "true" }, "/tmp/run/state")).not.toThrow();
    expect(() => assertTestStateFolder({}, undefined)).not.toThrow();
  });
});

describe("a test daemon without a test state folder", () => {
  it("the anchor root refuses instead of naming the real state folder", () => {
    noTestStateFolder();
    expect(explicitTestStateFolder()).toBeUndefined();
    expect(() => anchorRoot()).toThrow(TestStateFolderError);
    expect(() => anchorRoot({ env: {} })).toThrow(TestStateFolderError);
    const own = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-state-guard-"));
    try {
      expect(anchorRoot({ home: own, platform: "darwin", env: {} })).toBe(
        path.join(own, "Library", "Application Support", "Baoboo"),
      );
    } finally {
      fs.rmSync(own, { recursive: true, force: true });
    }
  });

  it("the CLI refuses to start (exit 2, one line on stderr) and the real state folder is untouched", async () => {
    const before = realEntries();
    noTestStateFolder();
    const err: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => {
      err.push(String(s));
      return true;
    });
    expect(await main(["status"])).toBe(2);
    expect(err.join("")).toMatch(
      /^baoboo: Baoboo thinks it's inside a test \(\w+ is set in this terminal\)/,
    );
    expect(err.join("")).toContain("Unset VITEST");
    expect(realEntries()).toEqual(before);
  });

  it("with the test state folder given, the anchor root is that folder", () => {
    expect(suiteRoot).toBeTruthy();
    expect(anchorRoot()).toBe(path.resolve(suiteRoot!));
    expect(explicitTestStateFolder()).toBe(path.resolve(suiteRoot!));
  });
});
