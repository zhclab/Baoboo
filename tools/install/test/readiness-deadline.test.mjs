// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { URL } from "node:url";
import { macReadinessRange } from "../sync-install-readiness.mjs";
import { expect, it } from "vitest";

const installer = fs.readFileSync(new URL("../install-macos.sh", import.meta.url), "utf8");
const { start, end } = macReadinessRange(installer);
const readiness = installer.slice(start, end);
it.each([
  [1, 0],
  [31, 8],
])(
  "a successful probe observed at second %i returns %i against the 30 s cutoff",
  (second, code) => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-deadline-"));
    const run = spawnSync(
      "/bin/bash",
      [
        "-c",
        `
    ${readiness}
    VERSION=0.3.1; TMP=$1; SECONDS=0; now=0
    monotonic_ms() { printf '%s\\n' "$now"; }
    app_program() { printf '%s\\n' "baoboo-readiness-v1 0 ready 0.3.1 -"; }
    # Advancing the test clock when ps sees the completed child models a late wake, not a real install.
    ps() { SECONDS=${second}; now=${second * 1000}; return 1; }
    wait_ready once
  `,
        "readiness-test",
        dir,
      ],
      { encoding: "utf8", timeout: 2000 },
    );
    fs.rmSync(dir, { recursive: true, force: true });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(code);
  },
);

it("reports failure when the monotonic deadline elapses between probes", () => {
  const run = spawnSync(
    "/bin/bash",
    [
      "-c",
      `
    ${readiness}
    SECONDS=0; now=0; probes=0
    monotonic_ms() { printf '%s\\n' "$now"; }
    runner_ready() { probes=$((probes + 1)); R_REASON=no_reply; R_VERSION=-; R_RESTORE=-; R_DETAIL=""; return 1; }
    sleep_ms() { now=30000; SECONDS=30; }
    if wait_ready; then exit 2; fi
    test "$probes" -eq 1
  `,
    ],
    { encoding: "utf8", timeout: 2000 },
  );
  expect(run.error).toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
});

it("the same-version restart produces one real post-restart probe before the timed-out footer", () => {
  const from = installer.indexOf("READY=6; MODE=pairing;");
  const until = installer.indexOf("keep_previous() {", from);
  const footer = installer.indexOf('case "$MIG_RC" in 3|10)', until);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(until).toBeGreaterThan(from);
  expect(footer).toBeGreaterThan(until);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-readiness-"));
  try {
    const run = spawnSync(
      "/bin/bash",
      [
        "-c",
        `
    ${readiness}
    now=0
    monotonic_ms() { printf '%s\\n' "$now"; }
    sleep_ms() { now=30000; }
    ps() { return 1; } # wait for the real child without sleeping in this fixture
    app_program() {
      printf '%s\\n' "$*" >> "$TMP/probes"
      case "$*" in
        "status --ready --expect 0.3.1 --report") printf '%s\\n' "baoboo-readiness-v1 1 no_reply - -"; return 1 ;;
        "service install --report") printf '%s\\n' "baoboo-service-v1 0 installed - -"; return 0 ;;
        *) return 97 ;;
      esac
    }
    wait_verified_ready() { wait_ready "$@"; }
    say() { printf '%s\\n' "$@"; }; tell() { say "$@"; }
    TMP=$1; VERSION=0.3.1; RERUN=yes; OLD_ONLINE=yes; OLD_SVC=no; MIG_RC=0; PAIR_TOKEN=
    LEGACY=no; UNRECORDED=no; NO_CLI=no; LAUNCHER_ADDED=yes; BCMD=baoboo
    APP_NODE=/bin/bash; APP_MAIN=/bin/bash
    ${installer.slice(from, until)}
    ${installer.slice(footer)}
    `,
        "readiness-test",
        dir,
      ],
      { encoding: "utf8", timeout: 3000 },
    );
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, "probes"), "utf8").trim().split("\n")).toEqual([
      "status --ready --expect 0.3.1 --report",
      "service install --report",
      "status --ready --expect 0.3.1 --report",
    ]);
    expect(run.stdout).not.toMatch(/running again|^Done\./m);
    expect(run.stdout.match(/^[ ]{2}baoboo .+$/gm)).toEqual(["  baoboo service install"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("an adapter timeout cannot turn a starting runner into a reported no-reply exit", () => {
  const run = spawnSync(
    "/bin/bash",
    [
      "-c",
      `
      ${readiness}
      now=0; probes=0
      monotonic_ms() { printf '%s\\n' "$now"; }
      runner_ready() { probes=$((probes + 1)); if [ "$probes" = 1 ]; then R_REASON=starting; R_VERSION=-; R_RESTORE=-; R_DETAIL=""; return 3; fi; return 125; }
      sleep_ms() { if [ "$probes" = 1 ]; then now=1000; else now=30000; fi; }
      wait_ready once
    `,
    ],
    { encoding: "utf8", timeout: 2000 },
  );
  expect(run.error).toBeUndefined();
  expect(run.status, run.stderr).toBe(3);
});

it.each([
  { verification: 4_000, exit: 0, now: 4_000, probes: 1 },
  { verification: 30_000, exit: 8, now: 30_000, probes: 0 },
])(
  "shares the cut-off with provenance checks ($verification ms)",
  ({ verification, exit, now, probes }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readiness-trust-"));
    try {
      const run = spawnSync(
        "/bin/bash",
        [
          "-c",
          `
    ${readiness}
    now=0; probes=0; VERSION=0.3.1; TMP=$1
    monotonic_ms() { printf '%s\\n' "$now"; }
    app_executable_here() { return 0; }
    app_program() { return 96; }
    fixture_verify() {
      [ "$1" = 30000 ] || return 96
      now=${verification}
      [ "$now" -lt "$1" ] || return 125
    }
    bounded() {
      [ "$3" = fixture_probe ] && [ "$1" = "$((now+5000))" ] || return 96
      probes=$((probes+1)); fixture_probe >"$2"
    }
    fixture_probe() { printf '%s\\n' "baoboo-readiness-v1 0 ready 0.3.1 -"; }
    rc=0; wait_ready once fixture_verify fixture_probe || rc=$?
    printf '%s:%s:%s\\n' "$rc" "$now" "$probes"
  `,
          "readiness-trust",
          dir,
        ],
        { encoding: "utf8", timeout: 2000 },
      );
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.trim()).toBe(`${exit}:${now}:${probes}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("keeps the approved installer size ceiling", () => {
  expect(installer.split("\n").length).toBeLessThan(590);
});

it.each([
  { outcome: "timeout", expected: "8:2:1:30000" },
  { outcome: "refused", expected: "unverified" },
])(
  "Mac provenance adapter treats $outcome without launching the app afterward",
  ({ outcome, expected }) => {
    const adapterStart = installer.indexOf("ready_app_provenance() {");
    const adapterEnd = installer.indexOf("\nrun_verified_app() {", adapterStart);
    expect(adapterStart).toBeGreaterThan(0);
    expect(adapterEnd).toBeGreaterThan(adapterStart);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readiness-mac-adapter-"));
    try {
      const run = spawnSync(
        "/bin/bash",
        [
          "-c",
          [
            readiness,
            installer.slice(adapterStart, adapterEnd),
            "TMP=$1; SCENARIO=$2; APP=/fixture; VERSION=0.3.1; now=0; checks=0; probes=0",
            'monotonic_ms() { printf "%s\\n" "$now"; }; sleep_ms() { now=$((now+$1)); }',
            'unverified_app() { [ "$probes" = 0 ] || exit 99; printf "%s\\n" unverified; exit 0; }',
            "bounded() {",
            '  if [ "$3" = app_executable_here ]; then',
            '    checks=$((checks+1)); [ "$1" = 30000 ] || exit 99',
            '    [ "$SCENARIO" != refused ] || return 1',
            '    if [ "$checks" = 1 ]; then now=14800; return 0; fi',
            "    now=$1; return 125",
            "  fi",
            '  [ "$3" = run_verified_app ] && [ "$checks" = 1 ] || exit 99',
            '  probes=$((probes+1)); printf "%s\\n" "baoboo-readiness-v1 8 inconclusive - -" >"$2"; return 8',
            "}",
            "rc=0; wait_verified_ready || rc=$?",
            'printf "%s:%s:%s:%s\\n" "$rc" "$checks" "$probes" "$now"',
          ].join("\n"),
          "readiness-mac-adapter",
          dir,
          outcome,
        ],
        { encoding: "utf8", timeout: 2_000 },
      );
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.trim()).toBe(expected);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
