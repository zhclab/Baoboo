// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { URL } from "node:url";
import { expect, it } from "vitest";
import { macReadinessRange, shellLine, syncedArchive } from "../sync-install-readiness.mjs";

const script = fs.readFileSync(
  process.env.MAC_READINESS_WIRE_SCRIPT || new URL("../install-macos.sh", import.meta.url),
  "utf8",
);
const archive = fs.readFileSync(
  process.env.ARCHIVE_READINESS_WIRE_SCRIPT ||
    new URL("../../../apps/daemon/packaging/install.sh", import.meta.url),
  "utf8",
);
const helpers = script.slice(shellLine(script, "monotonic_ms() {"), macReadinessRange(script).end);
const decision = script.slice(
  shellLine(script, "READY=6; MODE=pairing;"),
  shellLine(script, "keep_previous() {"),
);
const footer = script.slice(shellLine(script, 'case "$MIG_RC" in '));

it("checks and repairs the shared readiness block without replacing the surrounding shell", () => {
  expect(syncedArchive(script, archive)).toBe(archive);
  const stale = archive.replace("bounded() {", "bounded() {\n  : stale");
  expect(stale).not.toBe(archive);
  expect(syncedArchive(script, stale)).toBe(archive);
});
it("rejects missing or duplicate executable anchors", () => {
  expect(() =>
    syncedArchive(script.replace("stop_unconfirmed() {", "renamed() {"), archive),
  ).toThrow("Missing installer anchor");
  expect(() => syncedArchive(script + "\nstop_unconfirmed() { :; }\n", archive)).toThrow(
    "Duplicate installer anchor",
  );
});

function run(
  code,
  report,
  { err = "", service = "", serviceErr = "", managed = false, optOut = false, token = true } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-wire-"));
  try {
    if (optOut) {
      fs.mkdirSync(path.join(dir, ".baoboo"));
      fs.writeFileSync(path.join(dir, ".baoboo/service-choice.json"), '{"v":1,"choice":"off"}\n');
    }
    const result = spawnSync(
      "/bin/bash",
      [
        "-c",
        `
${helpers}
wait_verified_ready() { wait_ready "$@"; }
say() { printf '%s\\n' "$@"; }; tell() { say "$@"; }
TMP=$1; export HOME="$TMP"; VERSION=1.2.3; APP_DIR="$TMP"; APP_NODE=/bin/sh; APP_MAIN=/bin/sh
RERUN=yes; OLD_ONLINE=no; OLD_SVC=no; MIG_RC=0; PAIR_TOKEN=$8; DATA="$HOME/.baoboo"
LEGACY=no; NO_CLI=no; LAUNCHER_ADDED=yes; BCMD="'$TMP/installed'"; svc_report=$5
[ -z "$svc_report" ] && [ "$7" != yes ] || OLD_ONLINE=yes
app_program() {
  printf '%s\\n' "$*" >> "$TMP/probes"
  case "$*" in
    "status --ready --expect 1.2.3 --report") printf '%s' "$readiness_report"; printf '%s' "$readiness_err" >&2; return "$readiness_rc" ;;
    "status --ready --expect 1.2.3") return "$readiness_rc" ;;
    "service install --report") printf '%s' "$svc_report"; printf '%s' "$svc_err" >&2; return 1 ;;
    *) return 99 ;;
  esac
}
readiness_rc=$2; readiness_report=$3; readiness_err=$4; svc_err=$6
${decision}
${footer}
`,
        "wire",
        dir,
        String(code),
        report,
        err,
        service,
        serviceErr,
        managed ? "yes" : "no",
        token ? "synthetic-non-secret" : "",
      ],
      { encoding: "utf8", timeout: 3000 },
    );
    expect(result.error).toBeUndefined();
    return {
      ...result,
      recovery: `${result.stdout}${result.stderr}`
        .split("\n")
        .filter((l) => l.startsWith(`  '${dir}/installed' `))
        .map((l) => l.slice(`  '${dir}/installed' `.length)),
      calls: fs.readFileSync(path.join(dir, "probes"), "utf8").trim().split("\n"),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const expectStatus = "status --ready --expect 1.2.3";
it.each(["", "baoboo-readiness-v1 0 ready 9.9.9 -\n", "baoboo-readiness-v1 1 no_reply - -\n"])(
  "bare/mismatched status success (%j) cannot fake readiness",
  (row) => {
    const result = run(0, row);
    expect(result.recovery).toEqual([expectStatus]);
    expect(result.stdout).toContain("couldn't verify whether the background program is ready");
    expect(result.calls).toEqual([`${expectStatus} --report`]);
    expect(result.stdout).not.toMatch(/^(Done\.|Baoboo is ready\b)/m);
  },
);
it("a matching ready receipt retains readiness and hands off only through the page without a terminal", () => {
  const result = run(0, "baoboo-readiness-v1 0 ready 1.2.3 -\n");
  expect(result.status).toBe(0);
  expect(result.recovery).toEqual([]);
  expect(result.calls).toEqual([`${expectStatus} --report`]);
  expect(result.stdout).toContain("open Terminal, paste the command from the Baoboo page");
});
it("a matching restore guard remains the only recovery and uses the verified entry", () => {
  const result = run(7, "baoboo-readiness-v1 7 restoring - 2\n", {
    err: "Baoboo has an unfinished restore. To finish it, run:\n  baoboo restore-data 2\n",
  });
  expect(result.status).toBe(7);
  expect(result.recovery).toEqual(["restore-data 2"]);
  expect(result.calls).toEqual([`${expectStatus} --report`]);
  expect(result.stderr).not.toContain("  baoboo restore-data");
});
it.each([
  ["no_screen", "service install", "Log in on the Mac's own screen and open Terminal there."],
  ["foreign", "service status", "Baoboo left a login item it did not make alone."],
  ["failed", "service install", "Details: launchctl could not load the login item"],
])(
  "verified service %s has one recovery and preserves its prerequisite",
  (reason, action, text) => {
    const result = run(1, "baoboo-readiness-v1 1 no_reply - -\n", {
      service: `baoboo-service-v1 1 ${reason} - -\n`,
      serviceErr:
        reason === "failed"
          ? "Details: launchctl could not load the login item\n"
          : "Do not blindly forward this old standalone diagnostic.\n",
    });
    expect(result.calls).toEqual([
      `${expectStatus} --report`,
      "service install --report",
      `${expectStatus} --report`,
    ]);
    expect(result.recovery).toEqual([action]);
    expect(result.stdout).toContain(text);
    expect(result.stdout).toContain("Once Baoboo is ready, paste the install command");
    expect(result.stdout).not.toContain("Do not blindly forward");
  },
);
it("a migration holder is neither a fresh setup nor proof of startup", () => {
  const result = run(4, "baoboo-readiness-v1 4 migration - -\n");
  expect(result.recovery).toEqual([expectStatus]);
  expect(result.calls).toEqual([`${expectStatus} --report`]);
  expect(result.stdout).toContain("Baoboo is still updating and isn't answering yet.");
  expect(result.stdout).not.toContain("still starting");
});

it("a managed token mismatch stops the other copy before repasting, not after this version answers", () => {
  const result = run(2, "baoboo-readiness-v1 2 other_version 1.2.2 -\n", { managed: true });
  expect(result.status).toBe(0);
  expect(result.calls).toEqual([expectStatus + " --report"]);
  expect(result.recovery).toEqual(["run --stop"]);
  expect(result.stdout).toContain("Version 1.2.2 of Baoboo is still answering, not 1.2.3.");
  expect(result.stdout).toContain(
    "Once the other copy has stopped, paste the install command from the Baoboo page again.",
  );
  expect(result.stdout).not.toMatch(/once Baoboo is ready|service install|synthetic-non-secret/i);
});

it.each([false, true])(
  "a real stored opt-out on a stopped rerun (job exists: %s) stays manual",
  (managed) => {
    const result = run(1, "baoboo-readiness-v1 1 no_reply - -\n", {
      optOut: true,
      token: false,
      managed,
    });
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([expectStatus + " --report"]);
    expect(result.recovery).toEqual(["run"]);
    expect(result.stdout).not.toMatch(/service install|setup/);
  },
);

it("an opt-out still allows page pairing with the exact version already answering", () => {
  const result = run(0, "baoboo-readiness-v1 0 ready 1.2.3 -\n", {
    optOut: true,
    managed: true,
  });
  expect(result.status).toBe(0);
  expect(result.calls).toEqual([expectStatus + " --report"]);
  expect(result.recovery).toEqual([]);
  expect(result.stdout).toContain("open Terminal, paste the command from the Baoboo page");
  expect(result.stdout).not.toContain("service install");
});
