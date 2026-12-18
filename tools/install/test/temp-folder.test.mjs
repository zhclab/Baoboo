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
const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-tmp-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function run({ userTemp, tmpdir }) {
  const dir = fs.mkdtempSync(path.join(root, "run-"));
  const bin = path.join(dir, "bin");
  const home = path.join(dir, "home");
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  const stub = (name, body) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("uname", 'case "$1" in -m) echo arm64 ;; *) echo Darwin ;; esac');
  stub("sw_vers", "echo 14.6.1");
  stub(
    "getconf",
    userTemp === undefined
      ? "exit 1"
      : `[ "$1" = DARWIN_USER_TEMP_DIR ] && { echo "${userTemp}/"; exit 0; }; exit 1`,
  );
  stub("curl", `for a; do last="$a"; done; printf '%s\\n' "$last" >> "${dir}/curl.log"; exit 22`);
  const script = path.join(dir, "install-macos.sh");
  fs.writeFileSync(script, stubRemaining(SCRIPT));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    ...safeEnv(),
    BAOBOO_MAC_BASE: "http://127.0.0.1:9",
    BAOBOO_SHARED_APPS: path.join(dir, "Applications"),
    ...(tmpdir ? { TMPDIR: tmpdir } : {}),
  };
  const r = spawnSync("/bin/sh", [script], { encoding: "utf8", env });
  const log = path.join(dir, "curl.log");
  const first = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n")[0] : undefined;
  return { ...r, tempFolder: first && path.dirname(first) };
}

describe("install-macos.sh makes its temporary folder with any mktemp", () => {
  it("in the per-user temp folder when there is one (as macOS's mktemp -t did), whatever TMPDIR says", () => {
    const userTemp = fs.mkdtempSync(path.join(root, "user-temp-"));
    const other = fs.mkdtempSync(path.join(root, "tmpdir-"));
    const r = run({ userTemp, tmpdir: other });
    expect(r.stderr).not.toMatch(/could not make a temporary folder/);
    expect(r.tempFolder, r.stderr).toMatch(/\/baoboo-install\.[A-Za-z0-9]{8}$/);
    expect(path.dirname(r.tempFolder)).toBe(userTemp);
  });

  it("in TMPDIR where there is no per-user temp folder (Linux, GNU tools)", () => {
    const other = fs.mkdtempSync(path.join(root, "tmpdir-"));
    const r = run({ tmpdir: `${other}/` });
    expect(r.tempFolder, r.stderr).toMatch(/\/baoboo-install\.[A-Za-z0-9]{8}$/);
    expect(path.dirname(r.tempFolder)).toBe(other);
  });

  it("says what to do when the folder cannot be made, and downloads nothing", () => {
    const r = run({ tmpdir: path.join(root, "no-such-folder") });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /could not make a temporary folder in .*no-such-folder\. Nothing was installed\. Check that this Mac has free space, then paste the command again\./,
    );
    expect(r.tempFolder).toBeUndefined();
  });
});
