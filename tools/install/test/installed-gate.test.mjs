// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { URL } from "node:url";
import { expect, it } from "vitest";

const source = fs.readFileSync(new URL("../install-macos.sh", import.meta.url), "utf8");
const trustLine =
  '  ! developer_requirement >/dev/null || trusted_app_code "$STAGE/Baoboo.app" || { too_slow "" "$(nothing installed)"; unsafe_dl "the app does not match this release\'s Developer ID. $(nothing installed)."; }';
const installedLine =
  '  if [ ! -x "$APP_NODE" ] || [ ! -f "$APP_MAIN" ]; then READY=5; else wait_verified_ready once || READY=$?; fi';

function checkedLine(expected) {
  const lines = source.split("\n").filter((line) => line === expected);
  expect(lines).toHaveLength(1);
  return lines[0];
}

function fixture({ verdict, probe = 0, incomplete = false, old = false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "d3-installed-gate-"));
  try {
    const appDir = path.join(root, "Applications");
    const installed = path.join(appDir, "Baoboo.app");
    const incoming = path.join(root, "stage", "Baoboo.app");
    const make = (dir, text, sidecar = true) => {
      fs.mkdirSync(path.join(dir, "Contents", "MacOS"), { recursive: true });
      fs.mkdirSync(path.join(dir, "Contents", "Resources", "sidecar"), { recursive: true });
      fs.writeFileSync(path.join(dir, "Contents", "MacOS", "baoboo-node"), "inert fixture\n", {
        mode: 0o700,
      });
      const entry = path.join(dir, "Contents", "Resources", "sidecar", "main.mjs");
      if (sidecar) fs.writeFileSync(entry, text);
      return entry;
    };
    const before = old ? make(installed, "previous fixture\n") : null;
    const ino = before && fs.lstatSync(before).ino;
    fs.mkdirSync(appDir, { recursive: true });
    make(incoming, "new fixture\n", !incomplete);

    const shell = `set -eu
STAGE="$HOME/stage"
APP="$HOME/Applications/Baoboo.app"
APP_NODE="$APP/Contents/MacOS/baoboo-node"
APP_MAIN="$APP/Contents/Resources/sidecar/main.mjs"
developer_requirement() { [ "$#" -eq 0 ]; }
trusted_app_code() {
  [ "$1" = "$STAGE/Baoboo.app" ] && [ -d "$1" ] || exit 91
  printf '%s\\n' verify-fixture
  case "$VERDICT" in
    accepted) TRUST=yes; return 0 ;;
    unsigned) TRUST=no; return 1 ;;
    unavailable) TRUST=unknown; return 2 ;;
    *) exit 92 ;;
  esac
}
nothing() { printf 'Nothing was installed'; }
too_slow() {
  [ "$TRUST" != unknown ] || { printf 'verification-unavailable: %s\\n' "$2" >&2; exit 1; }
}
unsafe_dl() { printf '%s\\n' "$1" >&2; exit 1; }
wait_verified_ready() {
  [ "$1" = once ] && [ -x "$APP_NODE" ] && [ -f "$APP_MAIN" ] || exit 93
  printf '%s\\n' probe-fixture
  return "$PROBE"
}
${checkedLine(trustLine)}
# This is fake publication inside a fixture, not the real swap.
[ ! -e "$APP" ] && [ ! -L "$APP" ] || exit 94
/bin/mv "$STAGE/Baoboo.app" "$APP"
printf '%s\\n' publish-fixture
READY=0
${checkedLine(installedLine)}
printf 'ready-code=%s\\n' "$READY"`;
    const result = spawnSync("/bin/sh", ["-c", shell], {
      cwd: root,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: "/usr/bin:/bin",
        VERDICT: verdict,
        PROBE: String(probe),
      },
      encoding: "utf8",
      timeout: 3000,
    });
    expect(result.error).toBeUndefined();
    return {
      code: result.status,
      out: result.stdout.trim().split("\n"),
      err: result.stderr,
      priorPreserved:
        before &&
        fs.readFileSync(before, "utf8") === "previous fixture\n" &&
        fs.lstatSync(before).ino === ino,
      staged: fs.existsSync(incoming),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

it.each([
  ["unsigned", /does not match this release's Developer ID/],
  ["unavailable", /verification-unavailable/],
])("the release decision refuses %s before publication or runtime", (verdict, reason) => {
  expect(fixture({ verdict, old: true })).toEqual({
    code: 1,
    out: ["verify-fixture"],
    err: expect.stringMatching(reason),
    priorPreserved: true,
    staged: true,
  });
});

it.each([
  ["complete and ready", false, 0, ["probe-fixture", "ready-code=0"]],
  ["complete but not ready", false, 1, ["probe-fixture", "ready-code=1"]],
  ["missing sidecar", true, 0, ["ready-code=5"]],
])("the accepted stand-in's installed-path check handles %s", (_name, incomplete, probe, out) => {
  expect(fixture({ verdict: "accepted", incomplete, probe })).toEqual({
    code: 0,
    out: ["verify-fixture", "publish-fixture", ...out],
    err: "",
    priorPreserved: null,
    staged: false,
  });
});
