// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { decoyTestEnv } from "../scripts/lib/decoy-env.mjs";

describe("cargo test environment", () => {
  it("HOME, profile and temp are decoys, folder variables are dropped, the toolchain keeps its real homes", () => {
    const { env, dir } = decoyTestEnv(
      { PATH: "/x", HOME: "/real", XDG_CONFIG_HOME: "/real/.config", CODEX_HOME: "/real/.codex" },
      "/real",
      os.tmpdir(),
    );
    expect(env.HOME).not.toBe("/real");
    expect(env.HOME!.startsWith(dir)).toBe(true);
    expect(env.USERPROFILE).toBe(env.HOME);
    expect(env.TMPDIR!.startsWith(dir)).toBe(true);
    expect(env.XDG_CONFIG_HOME).toBeUndefined();
    expect(env.CODEX_HOME).toBeUndefined();
    expect(env.CARGO_HOME).toBe("/real/.cargo");
    expect(env.RUSTUP_HOME).toBe("/real/.rustup");
    expect(env.PATH).toBe("/x");
    fs.rmSync(dir, { recursive: true });
  });
});

describe("the real home is compared before and after cargo test", () => {
  it("a new LaunchAgent, a changed one, or a new file in the app's folders is reported; reading changes nothing", async () => {
    const { realHomeSnapshot, snapshotChanges } = await import("../scripts/lib/decoy-env.mjs");
    const home = fs.mkdtempSync(`${os.tmpdir()}/env-snapshot-`);
    const agents = `${home}/Library/LaunchAgents`;
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(`${agents}/other.plist`, "a");
    const a = realHomeSnapshot(home);
    expect(snapshotChanges(a, realHomeSnapshot(home))).toEqual([]);
    fs.writeFileSync(`${agents}/Baoboo.plist`, "x");
    expect(snapshotChanges(a, realHomeSnapshot(home))).toEqual(["Library/LaunchAgents"]);
    fs.rmSync(`${agents}/Baoboo.plist`);
    fs.writeFileSync(`${agents}/other.plist`, "ab");
    fs.writeFileSync(`${agents}/com.example.new.plist`, "n");
    expect(snapshotChanges(a, realHomeSnapshot(home))).toEqual([]);
    fs.writeFileSync(`${agents}/com.heybaoboo.baoboo-daemon.plist`, "d1");
    const c = realHomeSnapshot(home);
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(`${agents}/com.heybaoboo.baoboo-daemon.plist`, later, later);
    expect(snapshotChanges(c, realHomeSnapshot(home))).toEqual([]);
    fs.writeFileSync(`${agents}/com.heybaoboo.baoboo-daemon.plist`, "d2");
    expect(snapshotChanges(c, realHomeSnapshot(home))).toEqual(["Library/LaunchAgents"]);
    const logs = `${home}/Library/Logs/com.heybaoboo.desktop`;
    const b = realHomeSnapshot(home);
    fs.mkdirSync(logs, { recursive: true });
    expect(snapshotChanges(b, realHomeSnapshot(home))).toEqual([
      "Library/Logs/com.heybaoboo.desktop",
    ]);
    fs.rmSync(home, { recursive: true });
  });
});
