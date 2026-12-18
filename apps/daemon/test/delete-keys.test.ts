// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { uninstallCommand, type UninstallDeps } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";
import { acquireLock } from "../src/core/lock.js";

const dirs: string[] = [];
const tmp = (p: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function loggedOutHome() {
  const home = tmp("scratch-home-");
  const userHome = tmp("scratch-user-");
  new ConfigStore(home);
  fs.mkdirSync(path.join(home, "agents", "d1"), { recursive: true });
  fs.writeFileSync(path.join(home, "agents", "d1", "store.db"), "cached message text");
  fs.mkdirSync(path.join(home, "logs"));
  fs.writeFileSync(path.join(home, "logs", "baoboo.log"), "log line");
  const deps: UninstallDeps = {
    service: async () => "none",
    stopPid: () => true,
    identify: async () => ({
      exe: "/usr/local/bin/node",
      startEpochMs: Date.now() - 60_000,
      command: "node /usr/local/bin/baoboo run",
    }),
    userHome,
    isTty: true,
  };
  return { home, deps };
}

describe("uninstall --delete-keys with no key left", () => {
  it("asks, then deletes the folder with its message cache and logs", async () => {
    const { home, deps } = loggedOutHome();
    const out: string[] = [];
    const asked: string[] = [];
    await uninstallCommand({
      home,
      deps,
      deleteKeys: true,
      ask: async (q) => (asked.push(q), "y"),
      out: (l) => out.push(l),
      env: {},
    });
    expect(asked).toHaveLength(1);
    const t = out.join("\n");
    expect(t).toContain(`Delete Baoboo's local folder at ${home}`);
    expect(t).toContain("message copies");
    expect(t).toContain(`Deleted ${home}.`);
    expect(fs.existsSync(home)).toBe(false);
  });

  it("No keeps everything", async () => {
    const { home, deps } = loggedOutHome();
    const out: string[] = [];
    await uninstallCommand({
      home,
      deps,
      deleteKeys: true,
      ask: async () => "n",
      out: (l) => out.push(l),
      env: {},
    });
    expect(fs.existsSync(path.join(home, "agents", "d1", "store.db"))).toBe(true);
    expect(out.join("\n")).toMatch(/Baoboo kept its local data folder/);
  });

  it("deletes nothing while Baoboo still runs on this computer", async () => {
    const { home, deps } = loggedOutHome();
    const release = acquireLock(path.join(home, "runner.lock"), "supervisor")!;
    try {
      const out: string[] = [];
      await uninstallCommand({
        home,
        deps: { ...deps, stopBackground: async () => "timeout" as const },
        deleteKeys: true,
        yes: true,
        out: (l) => out.push(l),
        env: {},
      });
      expect(fs.existsSync(path.join(home, "agents", "d1", "store.db"))).toBe(true);
      expect(out.join("\n")).toContain("is still running, so its local data folder was kept");
      expect(out.join("\n")).not.toContain("Deleted ");
    } finally {
      release();
    }
  });
});
