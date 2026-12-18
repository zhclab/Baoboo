// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";
import { acquireLock } from "../src/core/lock.js";
const dirs: string[] = [];
const rel: Array<() => void> = [];
afterEach(() => {
  rel.splice(0).forEach((r) => r());
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});
const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
function scratch() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "rv-uninst-"));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  new ConfigStore(home).upsertAgent(AGENT, "https://api.heybaoboo.com");
  return { d, home };
}
const run = async (home: string, userHome: string, ask?: (q: string) => Promise<string>) => {
  const out: string[] = [];
  await uninstallCommand({
    home,
    deleteKeys: true,
    yes: !ask,
    ...(ask ? { ask } : {}),
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome,
      isTty: false,
    },
    out: (l) => out.push(l),
    env: {},
    execPath: "/Applications/Baoboo.app/Contents/MacOS/baoboo-node",
  });
  return out.join("\n");
};
it("channel.lock held by a `baoboo mcp` process", async () => {
  const { d, home } = scratch();
  const f = path.join(new ConfigStore(home).paths.agentDir("d1"), "channel.lock");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const r = acquireLock(f, "mcp");
  rel.push(r!);
  await run(home, d);
  expect(fs.existsSync(home)).toBe(true);
});
it("engine.lock of an AI folder that is not in config.yaml", async () => {
  const { d, home } = scratch();
  const f = path.join(home, "agents", "d-gone", "engine.lock");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const r = acquireLock(f, "engine");
  rel.push(r!);
  await run(home, d);
  expect(fs.existsSync(home)).toBe(true);
});
it("a Baoboo starts while the question is open", async () => {
  const { d, home } = scratch();
  await run(home, d, async () => {
    const r = acquireLock(path.join(home, "runner.lock"), "supervisor");
    rel.push(r!);
    return "y";
  });
  expect(fs.existsSync(home)).toBe(true);
});
