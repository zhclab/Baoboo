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

async function plain(withAi: boolean): Promise<string> {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uninstall-says-")));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  const cs = new ConfigStore(home);
  if (withAi)
    cs.upsertAgent(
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
  else fs.mkdirSync(home, { recursive: true });
  const out: string[] = [];
  await uninstallCommand({
    home,
    deleteKeys: false,
    yes: false,
    ask: async () => "no",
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
  return out.join("\n");
}

it("plain uninstall with an AI here: one sentence that the folder can still act as the AI, and the exact next step", async () => {
  const text = await plain(true);
  expect(text).toContain(
    "Whoever keeps this folder can still act as your AI until you remove this computer: open that AI in the Baoboo app and choose Remove this computer.",
  );
  expect(text.match(/can still act as your AI/g)).toHaveLength(1);
});

it("no AI on this computer: nothing to warn about", async () => {
  expect(await plain(false)).not.toContain("can still act as your AI");
});
