// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { safeEnv, stubRemaining } from "./host-safe.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs
  .readFileSync(path.join(here, "../install-macos.sh"), "utf8")
  .replace("@@BAOBOO_RELEASE_KEYS@@", "AAAA")
  .replace("@@BAOBOO_MIN_VERSION@@", "0.3.0");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-macos-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function run(version) {
  const dir = fs.mkdtempSync(path.join(root, "run-"));
  const bin = path.join(dir, "bin");
  const home = path.join(dir, "home");
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  const stub = (name, body) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  stub("uname", 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac');
  stub("sw_vers", version === undefined ? "exit 1" : `echo ${version}`);
  stub("curl", `echo called >> "${dir}/curl.log"; exit 22`);
  const script = path.join(dir, "install-macos.sh");
  fs.writeFileSync(script, stubRemaining(SCRIPT));
  const r = spawnSync("/bin/sh", [script], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      ...safeEnv(),
      BAOBOO_MAC_BASE: "http://127.0.0.1:9",
      BAOBOO_SHARED_APPS: path.join(dir, "Applications"),
    },
  });
  return { ...r, curled: fs.existsSync(path.join(dir, "curl.log")) };
}

describe("install-macos.sh on an older macOS", () => {
  it.each(["12.7.4", "11.0", undefined])(
    "macOS %s: refused with the next step, nothing downloaded",
    (v) => {
      const r = run(v);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Baoboo needs macOS 13 \(Ventura\) or newer/);
      expect(r.stderr).toMatch(
        /Nothing was installed\. Check your macOS version in About This Mac\. If it is older, update it \(System Settings > General > Software Update\), or use Baoboo in your web browser/,
      );
      expect(r.curled).toBe(false);
    },
  );
  it.each(["13.0", "14.6.1", "27.0"])("macOS %s: goes on to the download", (v) => {
    const r = run(v);
    expect(r.stderr).not.toMatch(/needs macOS/);
    expect(r.curled).toBe(true);
  });
});
