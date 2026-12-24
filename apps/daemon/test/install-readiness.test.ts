// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  INCONCLUSIVE,
  NO_REPLY,
  readinessDecision,
  readinessGuidance,
  waitForReadiness,
  type ReadinessObservation,
  type RestartRefusal,
} from "../src/commands/install-readiness.js";
import { GateRefusal, gateFix, GATE_SENTENCES } from "../src/core/migrate/gate.js";

const source = fs.readFileSync(
  new URL("../../../tools/install/install-macos.sh", import.meta.url),
  "utf8",
);
const rule = source.slice(source.indexOf("install_next() {"), source.indexOf("\nemit_guard()"));
const renderRule = source.slice(
  source.indexOf("install_next() {"),
  source.indexOf("\nstop_unconfirmed() {"),
);
const trusted = "'/fixture/Baoboo Folder/baoboo'";
const shellWord = (text: string): string => "'" + text.replaceAll("'", "'\\''") + "'";
const occurrences = (text: string, fragment: string): number =>
  fragment ? text.split(fragment).length - 1 : 0;

const modes = [
  "service",
  "manual",
  "pairing",
  "migration",
  "linux",
  "check",
  "install-only",
  "restart",
] as const;
const services = [
  "no_screen",
  "foreign",
  "other_copy",
  "declined",
  "refused",
  "unsupported",
  "unknown",
  "gave_up",
  "failed",
] as const satisfies readonly RestartRefusal[];
const restartServices = [
  ...services,
  "busy",
  "not_stopped",
] as const satisfies readonly RestartRefusal[];
const READY = { code: 0, reason: "ready", version: "0.3.1" } as const;
const OTHER = { code: 2, reason: "other_version", version: "0.3.0" } as const;
const STARTING = { code: 3, reason: "starting" } as const;
const HELD = { code: 4, reason: "holder" } as const;
const REFUSALS = [
  new GateRefusal("damaged", GATE_SENTENCES.damaged),
  new GateRefusal("newer", GATE_SENTENCES.newer),
  new GateRefusal("migrating", GATE_SENTENCES.migrating),
  new GateRefusal("not_migrated", GATE_SENTENCES.notMigrated),
  new GateRefusal("store_newer", GATE_SENTENCES.storeNewer("sample")),
  new GateRefusal("restoring", GATE_SENTENCES.restoring(2), 2),
];
const observations = [
  READY,
  NO_REPLY,
  OTHER,
  STARTING,
  ...(
    [
      "holder",
      "draining",
      "migration",
      "restore",
      "socket_failed",
      "protocol",
      "not_allowed",
      "unverified",
    ] as const
  ).map((reason) => ({ code: 4, reason }) as const),
  { code: 5, reason: "not_installed" },
  { code: 6, reason: "migration_failed" },
  ...REFUSALS.map((refusal) => ({ code: 7, reason: refusal.reason, refusal }) as const),
  INCONCLUSIVE,
  { code: 9, reason: "handoff_failed" },
] as const;
const independent = {
  0: ["none", "none", "none", "doctor", "none", "none", "none", "none"],
  1: ["service install", "run", "setup", "service install", "run", "status --ready", "none", "run"],
  2: Array(8).fill("run --stop"),
  3: Array(8).fill("status --ready"),
  4: Array(8).fill("status --ready"),
  5: Array(8).fill("page"),
  6: Array(8).fill("migrate"),
  7: Array(8).fill("guard"),
  8: Array(8).fill("status --ready"),
  9: Array(8).fill("setup"),
} as const;
const preconditions: Partial<Record<RestartRefusal, string>> = {
  no_screen: "service install",
  foreign: "service status",
  other_copy: "service status",
  unknown: "service status",
  gave_up: "service status",
  refused: "service install",
};

const restartRequirements: Partial<Record<RestartRefusal, readonly [string, string]>> = {
  no_screen: ["service restart", "Log in on the Mac's own screen"],
  foreign: ["service status", "left a login item it did not make alone"],
  other_copy: ["service status", "points to another copy"],
  refused: ["service restart", "without sudo"],
  unknown: ["service status", "couldn't verify the login item"],
  gave_up: ["service status", "stopped restarting Baoboo"],
  failed: ["service status", "could not restart its login item"],
  busy: ["status --ready", "a restart was not confirmed"],
  not_stopped: ["run", "Stop it in the Terminal window where it runs (press Control-C)"],
};

it("every evidence/mode/token/attempt/service/terminal choice has one matching outcome in daemon and Bash", () => {
  expect(rule).toContain("install_next() {");
  const calls: string[] = [];
  const outputs: string[] = [];
  const wholeCalls: string[] = [];
  const wholeCases: Array<{
    executable: string;
    action: string;
    sentence: string;
    continuation?: string;
    guard?: string;
    handoff: boolean;
  }> = [];

  const expected = "0.3.1";
  for (const observed of observations) {
    const { code } = observed;
    for (const mode of modes) {
      for (const token of [false, true]) {
        for (const attempt of ["no", "yes", "failed", "stopped"] as const) {
          for (const canHandoff of [false, true]) {
            for (const service of [
              undefined,
              ...(mode === "restart" ? restartServices : services),
            ]) {
              const selection = readinessDecision(observed, mode, {
                token,
                attempt,
                canHandoff,
                expected,
                ...(service ? { service } : {}),
              });
              const manualStartup =
                mode === "service" && (service === "declined" || service === "unsupported");
              const effective = manualStartup ? (code === 0 && token ? "pairing" : "manual") : mode;
              const restartRequirement =
                effective === "restart" && service ? restartRequirements[service] : undefined;
              const prerequisite =
                effective === "service" && service && code <= 2
                  ? preconditions[service]
                  : restartRequirement && (code === 1 || code === 2 || code === 8)
                    ? restartRequirement[0]
                    : undefined;
              const allowsSetup =
                !prerequisite &&
                (effective === "pairing"
                  ? code === 0 || code === 1
                  : code === 0 && effective === "service");
              let action =
                prerequisite ??
                (effective === "restart" && code === 1 && attempt === "yes" && !service
                  ? "status --ready"
                  : independent[code][modes.indexOf(effective)]!);
              if (allowsSetup && !canHandoff && code === 0) action = "setup";
              if (token && action === "setup") action = "page";
              if (selection.action !== action || selection.handoff !== (allowsSetup && canHandoff))
                throw new Error(
                  JSON.stringify({
                    observed,
                    mode,
                    token,
                    attempt,
                    canHandoff,
                    service,
                    selection,
                    action,
                    allowsSetup,
                  }),
                );
              expect(selection.sentence.trim()).not.toBe("");
              if (observed.code === 2)
                expect(selection.sentence).toContain(
                  `Version ${observed.version} of Baoboo is still answering, not ${expected}.`,
                );
              if (
                restartRequirement &&
                (code === 1 || code === 2 || code === 3 || code === 4 || code === 8)
              )
                expect(selection.sentence).toContain(restartRequirement[1]);
              if (
                effective === "service" &&
                service &&
                preconditions[service] &&
                (code === 0 || code === 1 || code === 2 || code === 3 || code === 4 || code === 8)
              ) {
                expect(selection.sentence).toContain(restartRequirements[service]![1]);
              }
              if (restartRequirement && code === 4 && observed.reason === "migration")
                expect(selection.sentence).toContain(
                  "Baoboo is still updating and isn't answering yet.",
                );
              if (action === "run --stop" && token)
                expect(selection.continuation).toBe(
                  "Once the other copy has stopped, paste the install command from the Baoboo page again.",
                );
              const commands = readinessGuidance(selection).match(/^[ ]{2}baoboo .+$/gm) ?? [];
              const executable =
                action === "status --ready" ? action + " --expect " + expected : action;
              if (observed.code === 7) {
                expect(commands).toEqual(["  " + gateFix(observed.refusal)]);
              } else {
                expect(selection.sentence).not.toContain("\n");
                expect(commands).toEqual(
                  action === "none" || action === "page" ? [] : ["  baoboo " + executable],
                );
              }
              const fields = [
                code,
                mode,
                token ? "yes" : "no",
                attempt,
                observed.reason,
                service ?? "-",
                "version" in observed ? observed.version : "-",
                observed.code === 7 ? (observed.refusal.restoreTo ?? "-") : "-",
                canHandoff ? "yes" : "no",
              ];
              calls.push(
                "install_next " +
                  fields.join(" ") +
                  '; printf \'%s|%s|%s|%s\\n\' "$NEXT_ACTION" "$NEXT_NOTE" "$NEXT_SETUP" "$NEXT_CONT"',
              );
              outputs.push(
                [
                  executable,
                  code === 7 ? "" : selection.sentence,
                  selection.handoff ? "yes" : "no",
                  selection.continuation ?? "",
                ].join("|"),
              );
              const guard = observed.code === 7 ? observed.refusal.message : undefined;
              wholeCases.push({
                executable,
                action,
                sentence: selection.sentence,
                ...(selection.continuation ? { continuation: selection.continuation } : {}),
                ...(guard ? { guard } : {}),
                handoff: selection.handoff,
              });
              wholeCalls.push(
                "install_next " +
                  fields.join(" ") +
                  "; R_DETAIL=" +
                  shellWord(guard ?? "") +
                  "; whole mac; whole archive",
              );
            }
          }
        }
      }
    }
  }
  expect(calls).toHaveLength(28_864);
  const r = spawnSync("/bin/bash", {
    input: ["VERSION=0.3.1", rule, ...calls].join("\n"),
    encoding: "utf8",
    maxBuffer: 10_000_000,
  });
  expect(r.status, r.stderr).toBe(0);
  const got = r.stdout.trimEnd().split("\n");
  expect(got).toHaveLength(outputs.length);
  const first = outputs.findIndex((want, i) => got[i] !== want);
  if (first >= 0)
    throw new Error(calls[first] + "\nexpected " + outputs[first] + "\nreceived " + got[first]);

  expect(renderRule).toContain("render_install_next() {");
  const rendered = spawnSync("/bin/bash", {
    input: [
      "VERSION=0.3.1",
      'say() { printf "%s\\n" "$@"; }; tell() { printf "%s\\n" "$@"; }',
      renderRule,
      "trusted=" + shellWord(trusted),
      `whole() {
        local rt=0
        { if [ "$1:$NEXT_SETUP" = mac:yes ]; then
            printf '%s\\n' HANDOFF
          else
            render_install_next "$trusted" "$1" "No further command." || rt=$?
          fi
        } 2>&1
        printf '\\037%s\\036' "$rt"
      }`,
      ...wholeCalls,
    ].join("\n"),
    encoding: "utf8",
    maxBuffer: 45_000_000,
    timeout: 150_000,
  });
  expect(rendered.error).toBeUndefined();
  expect(rendered.status, rendered.stderr).toBe(0);
  const chunks = rendered.stdout.split("\x1e");
  expect(chunks.pop()).toBe("");
  expect(chunks).toHaveLength(wholeCases.length * 2);
  for (const [i, c] of wholeCases.entries()) {
    for (const [j, surface] of ["mac", "archive"].entries()) {
      const [raw, status] = chunks[i * 2 + j]!.split("\x1f");
      const printed = raw?.trimEnd() ?? "";
      try {
        if (surface === "mac" && c.handoff) {
          expect(printed).toBe("HANDOFF");
          expect(status).toBe("0");
        } else if (c.guard) {
          expect(status).toBe("7");
          expect(printed).toBe(c.guard.replace(/^ {2}baoboo /gm, "  " + trusted + " "));
        } else {
          expect(status).toBe("0");
          expect(printed).not.toContain("HANDOFF");
          const help = c.action !== "none" && c.action !== "page";
          expect(occurrences(printed, trusted + " ")).toBe(help ? 1 : 0);
          if (help) expect(printed).toContain(trusted + " " + c.executable);
          if (c.action === "page") expect(printed).toMatch(/command.*Baoboo page/i);
          if (surface === "mac" && c.action === "doctor")
            expect(printed).toBe(
              "To check that everything works, run: " +
                trusted +
                " doctor" +
                (c.continuation ? "\n" + c.continuation : ""),
            );
          else if (surface === "archive" && c.action === "setup")
            expect(printed).toBe(
              "Baoboo is installed. Next, run:\n  " +
                trusted +
                " setup\n  Setup checks this computer's pairing and Claude Code.",
            );
          else if (help) expect(occurrences(printed, c.sentence)).toBe(1);
          if (c.continuation) expect(occurrences(printed, c.continuation)).toBe(1);
          else expect(printed).not.toMatch(/Once .*paste the install command/);
        }
      } catch (error) {
        throw new Error(wholeCalls[i] + "\nsurface " + surface + "\n" + printed, { cause: error });
      }
    }
  }
}, 180_000);

it.each([
  ["no_screen", "service restart", "Log in on the Mac's own screen"],
  ["busy", "status --ready --expect 0.3.1", "a restart was not confirmed"],
  ["not_stopped", "run", "Stop it in the Terminal window where it runs"],
  ["foreign", "service status", "left a login item it did not make alone"],
  ["other_copy", "service status", "points to another copy"],
  ["unknown", "service status", "couldn't verify the login item"],
  ["gave_up", "service status", "stopped restarting Baoboo"],
  ["refused", "service restart", "without sudo"],
  ["failed", "service status", "could not restart its login item"],
] as const)(
  "standalone restart refusal %s retains exactly one matching prerequisite and remedy",
  (reason, command, hint) => {
    const decision = readinessDecision(NO_REPLY, "restart", { service: reason, expected: "0.3.1" });
    const r = spawnSync("/bin/bash", {
      input: [
        'VERSION=0.3.1; say() { printf "%s\\n" "$@"; }; tell() { printf "%s\\n" "$@"; }',
        renderRule,
        "install_next 1 restart no failed no_reply " + reason + " - - no",
        "render_install_next " + shellWord(trusted) + " archive 'No further command.'",
      ].join("\n"),
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain(hint);
    expect(
      r.stdout.match(/^ *'?\/fixture\/Baoboo Folder\/baoboo'? .+$/gm)?.map((x) => x.trim()),
    ).toEqual([trusted + " " + command]);
    expect(readinessGuidance(decision)).toContain(hint);
    expect(readinessGuidance(decision).match(/^[ ]{2}baoboo .+$/gm)).toEqual([
      "  baoboo " + command,
    ]);
  },
);

it.each([
  [NO_REPLY, "no", undefined, "run", "Baoboo is not running in the background."],
  [
    NO_REPLY,
    "yes",
    undefined,
    "status --ready --expect 0.3.1",
    "A restart was requested, but this version has not answered yet.",
  ],
  [
    OTHER,
    "failed",
    "no_screen",
    "service restart",
    "Version 0.3.0 of Baoboo is still answering, not 0.3.1.",
  ],
  [
    { code: 4, reason: "migration" },
    "failed",
    "no_screen",
    "status --ready --expect 0.3.1",
    "Baoboo is still updating and isn't answering yet. Give it a moment, then check again.",
  ],
  [
    HELD,
    "failed",
    "not_stopped",
    "status --ready --expect 0.3.1",
    "Stop it in the Terminal window where it runs",
  ],
] as const)(
  "standalone restart keeps requested and verified outcomes separate (%s / %s)",
  (observation, attempt, service, command, note) => {
    const decision = readinessDecision(observation, "restart", {
      attempt,
      expected: "0.3.1",
      ...(service ? { service } : {}),
    });
    const r = spawnSync("/bin/bash", {
      input: [
        'VERSION=0.3.1; say() { printf "%s\\n" "$@"; }; tell() { printf "%s\\n" "$@"; }',
        renderRule,
        [
          "install_next",
          observation.code,
          "restart",
          "no",
          attempt,
          observation.reason,
          service ?? "-",
          "version" in observation ? observation.version : "-",
          "-",
          "no",
        ].join(" "),
        "render_install_next " + shellWord(trusted) + " archive 'No further command.'",
      ].join("\n"),
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain(note);
    if (service === "no_screen") expect(r.stdout).toContain("Log in on the Mac's own screen");
    expect(occurrences(r.stdout, trusted + " ")).toBe(1);
    expect(r.stdout).toContain(trusted + " " + command);
    expect(readinessGuidance(decision)).toContain(note);
    if (service === "no_screen")
      expect(readinessGuidance(decision)).toContain("Log in on the Mac's own screen");
    expect(readinessGuidance(decision).match(/^[ ]{2}baoboo .+$/gm)).toEqual([
      "  baoboo " + command,
    ]);
  },
);

it.each([false, true])("one crash recovery and no new handoff (token=%s)", (token) => {
  const outcome = { code: 9, reason: "handoff_failed" } as const;
  const decision = readinessDecision(outcome, "pairing", { token });
  expect(decision.handoff).toBe(false);
  const shell = spawnSync("/bin/bash", {
    input:
      `${rule}\ninstall_next 9 pairing ${token ? "yes" : "no"} no handoff_failed - - - no\n` +
      `if [ "$NEXT_ACTION" = page ]; then printf '%s\\n' "$NEXT_PAGE"; else printf '%s %s\\n  baoboo %s\\n' "$NEXT_NOTE" "$NEXT_PREFIX" "$NEXT_ACTION"; fi`,
    encoding: "utf8",
  });
  expect(shell.status, shell.stderr).toBe(0);
  expect(shell.stdout.trimEnd()).toBe(readinessGuidance(decision));
  if (token) expect(shell.stdout).toContain("Copy the command again from the Baoboo page");
  else expect(shell.stdout).toBe("Setup did not finish. To try again, run:\n  baoboo setup\n");
});
describe("one deadline, one observed state and reason", () => {
  const run = (tape: readonly ReadinessObservation[], wait: boolean, probeDelay = 0) => {
    let now = 0;
    const seen: number[] = [];
    return {
      seen,
      out: waitForReadiness({
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
        wait,
        probe: async (ms) => {
          const observation = tape[seen.length] ?? tape.at(-1)!;
          seen.push(ms);
          now += probeDelay;
          return observation;
        },
      }),
      now: () => now,
    };
  };

  it.each([NO_REPLY, OTHER, { code: 4, reason: "socket_failed" } as const])(
    "a starting process followed by $reason reports the last answer and its complete evidence",
    async (after) => {
      const f = run([STARTING, after], false);
      expect(await f.out).toEqual(after);
      expect(f.seen).toHaveLength(2);
    },
  );

  it("a late ready answer cannot replace the last in-budget answer", async () => {
    const f = run([STARTING, STARTING, READY], true, 11_000);
    expect(await f.out).toEqual(STARTING);
    expect(f.seen).toEqual([1500, 1500, 1500]);
  });

  it("starting is watched for at most 30 seconds including the first probe", async () => {
    const f = run([STARTING], false);
    expect(await f.out).toEqual(STARTING);
    expect(f.now()).toBe(30_000);
    expect(f.seen).toHaveLength(30);
  });

  it("an authenticated draining responder is not ready; explicit wait can observe its replacement", async () => {
    const draining = { code: 4, reason: "draining" } as const;
    const one = run([draining, READY], false);
    expect(await one.out).toEqual(draining);
    expect(one.seen).toHaveLength(1);
    const wait = run([draining, READY], true);
    expect(await wait.out).toEqual(READY);
    expect(wait.seen).toHaveLength(2);
  });

  it("a lock held before a timeout isn't silently downgraded to no reply", async () => {
    const f = run([HELD, INCONCLUSIVE], false);
    expect(await f.out).toEqual(HELD);
    expect(f.seen).toHaveLength(2);
  });
});
