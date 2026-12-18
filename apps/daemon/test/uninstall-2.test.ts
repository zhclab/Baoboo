// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const agent = (handle: string) => ({
  handle,
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [],
});

it("a replacement folder keeps its AIs: no logout runs on it, nothing is deleted, the user is told", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "uninstall-options-"));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  new ConfigStore(home).upsertAgent(agent("11112222"), "https://api.heybaoboo.com");
  const out: string[] = [];
  await uninstallCommand({
    home,
    deleteKeys: true,
    yes: false,
    ask: async () => {
      fs.renameSync(home, path.join(d, "moved"));
      new ConfigStore(home).upsertAgent(agent("33334444"), "https://api.heybaoboo.com");
      return "yes";
    },
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome: d,
      isTty: false,
    },
    out: (l: string) => out.push(l),
    env: {},
  } as never);
  const text = out.join("\n");
  expect(text).toContain(
    `The folder at ${home} changed while Baoboo was waiting. Check the folder, then run the removal command again.`,
  );
  expect(text).not.toContain("Not every AI");
  expect(text).not.toContain("Deleted ");
  expect(new ConfigStore(home).load().agents.map((a) => a.handle)).toEqual(["33334444"]);
});
