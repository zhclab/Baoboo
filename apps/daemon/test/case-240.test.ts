// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/core/local-leftovers.js", async (orig) => {
  const real = await orig<typeof import("../src/core/local-leftovers.js")>();
  return { ...real, removeHomeStateFiles: () => ["/leftover/path-keyed-file"] };
});
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

it("a file outside the folder that could not be removed makes the verdict incomplete, and it is named", async () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uninst-r-")));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  new ConfigStore(home).upsertAgent(
    {
      handle: "11112222",
      actor_id: "01a",
      device_id: "d1",
      driver: "claude-code" as const,
      wake: ["channel" as const, "headless" as const],
      file_roots: [],
    },
    "http://127.0.0.1:1",
  );
  const resultFile = path.join(d, "result");
  const out: string[] = [];
  const code = await uninstallCommand({
    home,
    deleteKeys: true,
    yes: false,
    ask: async () => "yes",
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome: d,
      isTty: false,
    },
    out: (l: string) => out.push(l),
    env: { BAOBOO_UNINSTALL_RESULT: resultFile },
  } as never);
  const text = fs.readFileSync(resultFile, "utf8");
  expect(text).toMatch(/^verdict=incomplete$/m);
  expect(text).toContain("/leftover/path-keyed-file");
  expect(code).toBe(3);
  expect(out.join("\n")).toContain("/leftover/path-keyed-file");
});
