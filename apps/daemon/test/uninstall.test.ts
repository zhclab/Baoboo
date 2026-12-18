// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";
import { acquireLock } from "../src/core/lock.js";

const dirs: string[] = [];
const releases: Array<() => void> = [];
afterEach(() => {
  releases.splice(0).forEach((r) => r());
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
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-uninst-"));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  new ConfigStore(home).upsertAgent(AGENT, "https://api.heybaoboo.com");
  return { d, home };
}
const run = async (home: string, userHome: string, o: { identify?: boolean } = {}) => {
  const out: string[] = [];
  const code = await uninstallCommand({
    home,
    deleteKeys: true,
    yes: true,
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      ...(o.identify ? { identify: async () => ({}) } : {}),
      userHome,
      isTty: false,
    },
    out: (l) => out.push(l),
    env: {},
    execPath: "/Applications/Baoboo.app/Contents/MacOS/baoboo-node",
  });
  return { code, text: out.join("\n") };
};

describe("uninstall --delete-keys and a Baoboo that still runs", () => {
  it("the background program did not stop: nothing is deleted, and the commands that make it possible are said", async () => {
    const { d, home } = scratch();
    const release = acquireLock(path.join(home, "runner.lock"), "supervisor");
    expect(release).toBeTruthy();
    releases.push(release!);
    const r = await run(home, d);
    expect(fs.existsSync(path.join(home, "config.yaml")), "deleted under a running Baoboo").toBe(
      true,
    );
    expect(r.text).toContain(
      "so its local data folder was kept. Quit every Baoboo window and press Ctrl-C in any terminal where Baoboo is running, then run:\n  baoboo run --stop\n  baoboo uninstall --delete-keys",
    );
    expect(r.text).not.toContain(`Deleted ${home}`);
  });
  it("nothing runs: deleted as before", async () => {
    const { d, home } = scratch();
    const r = await run(home, d);
    expect(r.text).toContain(`Deleted ${home}.`);
    expect(fs.existsSync(home)).toBe(false);
  });
  it("an AI's engine held by a process that can't be confirmed: the exact commands to look at it and stop it", async () => {
    const { d, home } = scratch();
    const lockFile = path.join(new ConfigStore(home).paths.agentDir("d1"), "engine.lock");
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    const release = acquireLock(lockFile, "daemon");
    releases.push(release!);
    const r = await run(home, d, { identify: true });
    expect(r.text).toContain(
      `To see what it is, run:\n  ps -p ${process.pid} -o command=\nIf that shows baoboo, stop it and run this again:\n  kill ${process.pid}\n  baoboo uninstall`,
    );
    expect(fs.existsSync(path.join(home, "config.yaml"))).toBe(true);
  });
});

describe("a lock file Baoboo can't use gives the exact command", () => {
  it("another user's file: the command that gives the folder back; a damaged one: the commands that stop Baoboo and delete it", async () => {
    const { LockUnsupportedError } = await import("../src/core/lock.js");
    const f = "/Users/me/my data/.baoboo/runner.lock";
    expect(new LockUnsupportedError(f, undefined, "not_writable").message).toContain(
      `run this (your computer asks for your password), then start Baoboo again:\n  sudo chown -R "$(whoami)" '/Users/me/my data/.baoboo'`,
    );
    expect(new LockUnsupportedError(f, undefined, "not_database").message).toContain(
      `:\n  baoboo run --stop\n  rm -f '${f}.db'`,
    );
  });
});
