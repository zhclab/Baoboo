// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { URL } from "node:url";
import { expect, it, vi } from "vitest";
import { askYesNo } from "../../../apps/daemon/src/core/ask.js";

const source = fs.readFileSync(new URL("../install-macos.sh", import.meta.url), "utf8").split("\n");
function audited(marker, length, digest) {
  const starts = source.flatMap((line, i) => (line.startsWith(marker) ? [i] : []));
  expect(starts).toHaveLength(1);
  const text = source.slice(starts[0], starts[0] + length).join("\n") + "\n";
  expect(createHash("sha256").update(text).digest("hex")).toBe(digest);
  return text;
}
const blocks = {
  options: () =>
    audited(
      'if [ "${1:-}" = "--uninstall" ]; then',
      5,
      "140a431366c0eb372ecce7e9c4bf63b6a40cfb520c4b60c451ad794232eb439f",
    ),
  warnings: () =>
    audited(
      "  fail_exit() {",
      3,
      "634ce1566177355c55fc78ee12437094fa69ccb9eb3343344f5abd5b3223209a",
    ),
  recovery: () =>
    audited(
      '  if ! usable "$APP" && ! trash_copy',
      5,
      "26e17383082eb9fc40a2ed1af4c9811ff5d45210c838b8ebc853a2e4289e722f",
    ),
  receipt: () =>
    audited(
      '    case "$UN_RC" in 0|3)',
      6,
      "746df19a3b152dd8c7060c13962697ef8d727b05d1806c34b387e2e49e9c0df3",
    ),
  app: () =>
    audited(
      '  [ "$FAIL" = no ] || fail_exit',
      8,
      "f17bbd5e6a214e08f6e768510ff80102aa87ca59291f7ecc28efcee56daec328",
    ),
  kept: () =>
    audited(
      '  if [ "$DELETE" = no ]; then case "$VERDICT"',
      6,
      "8e5c20b27c1a177883d38afa83e277cca0e373a55c7ef63fa676060054738671",
    ),
};

async function consent(key) {
  const input = new PassThrough();
  const output = new PassThrough();
  let said = "";
  output.on("data", (chunk) => (said += String(chunk)));
  if (key === undefined) {
    input.end("y");
    return { yes: await askYesNo("Delete it? [y/N] ", { input, output }), said };
  }
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (state) => {
    input.isRaw = state;
    return input;
  };
  vi.useFakeTimers();
  try {
    const result = askYesNo("Delete it? [y/N] ", { input, output, settleMs: 5 });
    await vi.advanceTimersByTimeAsync(20);
    input.write(key);
    return { yes: await result, said };
  } finally {
    vi.useRealTimers();
  }
}

async function fixture({
  mode = "plain",
  key,
  record = true,
  receipt = "normal",
  appKind = "ours",
  lookup = "here",
  damage = false,
  recovery = "",
} = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "d3-uninstall-"));
  try {
    const app = path.join(home, "Applications", "Baoboo.app");
    const node = path.join(app, "Contents", "MacOS", "baoboo-node");
    const main = path.join(app, "Contents", "Resources", "sidecar", "main.mjs");
    const data = path.join(home, ".baoboo");
    const recordFile = path.join(home, "removal-record");
    const unrelated = path.join(home, "Applications", "Other.app");
    fs.mkdirSync(path.dirname(node), { recursive: true });
    fs.mkdirSync(path.dirname(main), { recursive: true });
    fs.mkdirSync(data);
    fs.mkdirSync(unrelated);
    fs.writeFileSync(node, "inert\n", { mode: 0o700 });
    fs.writeFileSync(main, "fixture app\n");
    fs.writeFileSync(path.join(data, "owner-data"), "keep me\n");
    fs.writeFileSync(path.join(unrelated, "other-data"), "not owned\n");
    if (record) fs.writeFileSync(recordFile, "scratch removal record\n");
    const answer = mode === "delete" ? await consent(key) : { yes: false, said: "" };
    const script = `set -eu
APP_DIR="$HOME/Applications"; APP="$APP_DIR/Baoboo.app"
APP_NODE="$APP/Contents/MacOS/baoboo-node"; APP_MAIN="$APP/Contents/Resources/sidecar/main.mjs"
BUNDLE_ID=com.example.fixture
RECORD="$HOME/removal-record"; JOURNAL="$HOME/absent-journal"
REC_APP="$APP"; REC_ID=fixture-id; INPLACE=no
case "$APP_KIND" in shared) INPLACE=yes ;; unrecognized) REC_ID=wrong-id ;; esac
DELETE=no; REMOVE=no; FAIL=no; BAD=""; VERDICT=""; DATA=""
say() { printf '%s\\n' "$@"; }; tell() { say "$@"; }; die() { say "$@" >&2; exit 1; }
${blocks.options()}
[ "$REMOVE" = yes ] || exit 92
${blocks.warnings()}
if [ -n "$RECOVERY_CASE" ]; then
  usable() { return 1; }; trash_copy() { return 1; }
  trusted_app_code() { TRUST="$RECOVERY_CASE"; return 1; }
  developer_requirement() { :; }; unverified_app() { exit 99; }
  can_download() { [ "$RECOVER" = yes ] || exit 98; say fixture-recovery-requested; exit 17; }
${blocks.recovery()}
  exit 97
fi
# The test adapter supplies a report, never invoking the app or its remover.
RES="$HOME/receipt"; UN_RC=0
case "$INPUT_RECEIPT" in incomplete) UN_RC=3 ;; failed) UN_RC=2 ;; esac
if [ "$INPUT_RECEIPT" = missing ]; then : > "$RES"
else
  verdict=kept
  if [ "$DELETE" = yes ]; then
    verdict=declined
    if [ "$CONSENT" = yes ]; then
      [ ! -e "$HOME/data-removed-fixture" ] || exit 93
      /bin/mv "$HOME/.baoboo" "$HOME/data-removed-fixture"
      verdict=deleted
    fi
  fi
  printf 'home=%s/.baoboo\\nverdict=%s\\n' "$HOME" "$verdict" > "$RES"
fi
${blocks.receipt()}
bad() { BAD="$1"; }
left() {
  [ "$1" = file ] && [ "$2" = "$APP" ] || exit 94
  if [ "$LOOKUP" = unknown ]; then say unknown
  elif [ -e "$APP" ]; then say here
  else say gone; fi
}
plist() {
  [ "$1" = "$APP" ] && [ "$2" = CFBundleIdentifier ] || exit 95
  if [ "$APP_KIND" = unrelated ]; then say com.example.other; else say "$BUNDLE_ID"; fi
}
app_id() { say fixture-id; }
trusted_app_code() { return 1; }
drop_app_login() { :; }
rm() {
  [ "$#" = 2 ] && [ "$1" = -rf ] && [ "$2" = "$HOME/Applications/Baoboo.app" ] || exit 96
  if [ "$DAMAGE" = yes ]; then /bin/mv "$APP_NODE" "$HOME/node-partial-fixture"; return 1; fi
  [ ! -e "$HOME/app-removed-fixture" ] || exit 97
  /bin/mv "$APP" "$HOME/app-removed-fixture"
}
${blocks.app()}
# The remaining recipe here is data reporting only. Simulated macOS inventory is empty.
app_writes() { :; }; kept() { KEPT="$1"; }; KEPT=""; KC=""
${blocks.kept()}`;
    const argv = mode === "plain" ? [] : [mode === "delete" ? "--delete-keys" : "--unknown-option"];
    const result = spawnSync("/bin/sh", ["-c", script, "fixture", "--uninstall", ...argv], {
      cwd: home,
      env: {
        HOME: home,
        TMPDIR: home,
        PATH: "/usr/bin:/bin",
        CONSENT: answer.yes ? "yes" : "no",
        APP_KIND: appKind,
        LOOKUP: lookup,
        DAMAGE: damage ? "yes" : "no",
        INPUT_RECEIPT: receipt,
        RECOVERY_CASE: recovery,
      },
      timeout: 3000,
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
    expect(read(path.join(unrelated, "other-data"))).toBe("not owned\n");
    return {
      code: result.status,
      out: result.stdout + result.stderr,
      prompt: answer.said,
      app: read(main),
      node: read(node),
      removed: read(
        path.join(home, "app-removed-fixture", "Contents", "Resources", "sidecar", "main.mjs"),
      ),
      data: read(path.join(data, "owner-data")),
      deleted: read(path.join(home, "data-removed-fixture", "owner-data")),
      record: fs.existsSync(recordFile),
    };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

it("ordinary removal takes only the recorded fixture app, keeps personal data and explains the separate delete step", async () => {
  const result = await fixture();
  expect(result).toMatchObject({
    code: 0,
    app: null,
    removed: "fixture app\n",
    data: "keep me\n",
    deleted: null,
    prompt: "",
  });
  expect(result.out).toContain("Baoboo kept your data");
  expect(result.out).toContain("then run the removal command with --delete-keys");
});

it.each([
  ["default no", "\r"],
  ["negative answer", "n"],
  ["no terminal", undefined],
])("%s does not allow separate data deletion or app removal", async (_name, key) => {
  const result = await fixture({ mode: "delete", key });
  expect(result).toMatchObject({
    code: 1,
    app: "fixture app\n",
    removed: null,
    data: "keep me\n",
    deleted: null,
    record: true,
  });
  expect(result.prompt).toContain("Delete it? [y/N]");
  expect(result.out).not.toContain("Removed ");
});

it("a deliberate yes reaches the mocked delete and final owned-app path", async () => {
  const result = await fixture({ mode: "delete", key: "y" });
  expect(result).toMatchObject({
    code: 0,
    app: null,
    removed: "fixture app\n",
    data: null,
    deleted: "keep me\n",
  });
  expect(result.out).not.toContain("Baoboo kept your data");
});

it.each([
  ["shared", "it is in the shared Applications folder"],
  ["unrelated", "no longer looks like Baoboo's app"],
  ["unrecognized", "not the app this command installed"],
])("leaves a %s app at the target name alone", async (appKind, next) => {
  const result = await fixture({ appKind });
  expect(result).toMatchObject({ code: 0, app: "fixture app\n", removed: null, data: "keep me\n" });
  expect(result.out).toContain(next);
});

it("an uncheckable location keeps the app and record and explains how to retry", async () => {
  const result = await fixture({ lookup: "unknown" });
  expect(result).toMatchObject({
    code: 1,
    app: "fixture app\n",
    removed: null,
    data: "keep me\n",
    record: true,
  });
  expect(result.out).toContain("Check that you can open the folder it is in");
  expect(result.out).toContain("run the removal command again");
});

it("a mocked partial removal never claims success and names the reinstall/removal next step", async () => {
  const result = await fixture({ damage: true });
  expect(result).toMatchObject({
    code: 1,
    app: "fixture app\n",
    node: null,
    removed: null,
    data: "keep me\n",
    record: true,
  });
  expect(result.out).toContain("The Baoboo app in Applications is incomplete");
  expect(result.out).toContain("install Baoboo again");
});

it.each([
  [{ receipt: "missing" }, "couldn't report what was removed"],
  [{ receipt: "incomplete" }, ""],
  [{ receipt: "failed" }, "Run the removal command again"],
  [{ record: false }, "The removal record is missing"],
  [{ mode: "bad" }, "unknown option"],
])("does not proceed on a failed receipt or removal entry (%j)", async (scenario, next) => {
  const result = await fixture(scenario);
  expect(result).toMatchObject({
    code: 1,
    app: "fixture app\n",
    removed: null,
    data: "keep me\n",
    deleted: null,
  });
  if (next) expect(result.out).toContain(next);
  expect(result.out).not.toContain("Removed ");
});

it.each([
  ["no", "is damaged"],
  ["unknown", "didn't finish checking"],
])(
  "a %s trust result requests verified recovery without running the current app",
  async (recovery, reason) => {
    const result = await fixture({ recovery });
    expect(result).toMatchObject({
      code: 17,
      app: "fixture app\n",
      removed: null,
      data: "keep me\n",
      record: true,
    });
    expect(result.out).toContain(reason);
    expect(result.out).toContain("this command won't run it");
    expect(result.out).toContain("fixture-recovery-requested");
  },
);
