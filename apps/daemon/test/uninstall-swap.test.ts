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

it("the folder swapped for another while Baoboo waits is kept, and the user is told", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "uninstall-swap-"));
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
    "https://api.heybaoboo.com",
  );
  const out: string[] = [];
  await uninstallCommand({
    home,
    deleteKeys: true,
    yes: false,
    ask: async () => {
      fs.renameSync(home, path.join(d, "moved"));
      fs.mkdirSync(home);
      fs.writeFileSync(path.join(home, "mine.txt"), "someone else's");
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
  expect(fs.existsSync(path.join(home, "mine.txt"))).toBe(true);
  expect(out.join("\n")).toContain(
    `The folder at ${home} changed while Baoboo was waiting. Check the folder, then run the removal command again.`,
  );
});
