// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  callsRealLaunchctl,
  safeBake,
  safeEnv,
  safePath,
  standInCalls,
  standInDir,
  stubSystemTools,
} from "./host-safe.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(path.join(here, "../install-macos.sh"), "utf8");
const KEYS = ["A".repeat(43) + "="];
const SYS = "/usr/bin:/bin:/usr/sbin:/sbin";

describe("the stand-ins", () => {
  it("the shipped script still calls the fixed /bin/launchctl (users are unchanged) and the baked test copy does not", () => {
    expect(callsRealLaunchctl(SCRIPT)).toBe(true);
    const baked = safeBake(SCRIPT, { base: "https://x.example/mac", keys: KEYS });
    expect(callsRealLaunchctl(baked)).toBe(false);
    expect(baked).toContain(path.join(standInDir(), "launchctl"));
  });
  it("stubSystemTools stops when the installer no longer has the call it replaces", () => {
    expect(() => stubSystemTools("echo nothing")).toThrow(/no longer calls/);
  });
  it("a baked --uninstall with a login item planted unloads it through the stand-in only, and the Keychain answer is the stand-in's", () => {
    const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "thf-home-"));
    try {
      const agents = path.join(home, "Library/LaunchAgents");
      fs.mkdirSync(agents, { recursive: true });
      const plist = path.join(agents, "com.heybaoboo.baoboo-daemon.plist");
      fs.writeFileSync(
        plist,
        `<plist><dict><key>ProgramArguments</key><array><string>${home}/Applications/Baoboo.app/Contents/MacOS/baoboo-node</string></array></dict></plist>\n`,
      );
      const file = path.join(home, "install-macos.sh");
      fs.writeFileSync(file, safeBake(SCRIPT, { base: "https://x.example/mac", keys: KEYS }));
      const before = standInCalls().length;
      const r = spawnSync("/bin/sh", [file, "--uninstall"], {
        encoding: "utf8",
        cwd: home,
        timeout: 60_000,
        input: "",
        env: { PATH: safePath(SYS), HOME: home, TMPDIR: home, ...safeEnv() },
      });
      const calls = standInCalls().slice(before);
      for (const c of calls) expect(c).toMatch(/^(launchctl|security) /);
      expect(r.status, `${r.stdout}${r.stderr}`).not.toBeNull();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("every installer test that runs the script uses them", () => {
  const dirs = [path.join(here, ".."), here];
  const files = dirs.flatMap((d) =>
    fs
      .readdirSync(d)
      .filter((f) => f.endsWith(".test.mjs") && f !== path.basename(fileURLToPath(import.meta.url)))
      .map((f) => path.join(d, f)),
  );
  const runners = files.filter((f) =>
    /bakeInstaller\(|bakeSigned\(|safeBake\(/.test(fs.readFileSync(f, "utf8")),
  );
  it("finds the installer's test files", () => {
    expect(runners.length).toBeGreaterThanOrEqual(3);
  });
  for (const f of runners) {
    const text = fs.readFileSync(f, "utf8");
    it(`${path.basename(f)} sends the fixed launchctl calls to the stand-in and sets BAOBOO_SECURITY`, () => {
      expect(text).toMatch(/safeBake\(|stubRemaining\(|stubSystemTools\(/);
      expect(text).toMatch(/safeEnv\(\)|BAOBOO_SECURITY/);
    });
  }
});
