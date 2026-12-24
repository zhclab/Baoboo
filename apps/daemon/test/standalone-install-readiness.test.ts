// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { archiveInstallerEntry } from "./archive-installer-entry.js";
import { expectEvery } from "./every.js";
import { notOn } from "./platform-skip.js";

const script = fs.readFileSync(
  process.env.BAOBOO_ARCHIVE_TEST_SCRIPT || new URL("../packaging/install.sh", import.meta.url),
  "utf8",
);
const tail = archiveInstallerEntry(script);
const noAdvice = "baoboo-install-v1\n";
const hasAdvice = noAdvice + "recovery\n";
const readyArgs = ["status", "--ready", "--expect", "0.3.1", "--report"] as const;
const ready = readyArgs.join(" ");
const restartArgs = "service restart --report";
const restoreRefusal =
  "Baoboo was returning its data on this computer to an earlier version and did not finish. To finish it, run this in a terminal:\n  baoboo restore-data 2";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function run({
  probes,
  restart = 0,
  restartReason = restart === 0 ? "requested" : "failed",
  migration,
  earlierFormat,
  moved = false,
  nested = false,
  foreign = false,
  localPairing = "configured",
}: {
  probes: Array<0 | 1 | 2 | 3 | 4 | 7>;
  restart?: number;
  restartReason?: string;
  migration?: number;
  earlierFormat?: number;
  moved?: boolean;
  nested?: boolean;
  foreign?: boolean;
  localPairing?: string | null;
}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "standalone-ready-"));
  dirs.push(home);
  const prefix = path.join(home, "prefix");
  const live = path.join(prefix, "lib/node_modules/baoboo-cli");
  const entry = path.join(live, "bin/baoboo.mjs");
  const bin = path.join(prefix, "bin");
  const bh = path.join(home, ".baoboo");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(bh);
  if (migration !== undefined) fs.writeFileSync(path.join(bh, "config.yaml"), "agents: []\n");
  if (earlierFormat !== undefined)
    fs.writeFileSync(path.join(bh, "data-version.json"), JSON.stringify({ format: earlierFormat }));
  const log = path.join(home, "calls");
  fs.writeFileSync(
    entry,
    `#!/usr/bin/env node
import fs from "node:fs";
const log = ${JSON.stringify(log)};
const args = process.argv.slice(2).join(" ");
const previous = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
fs.appendFileSync(log, args + "\\n");
const limits = ${JSON.stringify(probes)};
if (JSON.stringify(process.argv.slice(2)) === ${JSON.stringify(JSON.stringify(readyArgs))}) {
  const i = previous.split("\\n").filter((l) => l === ${JSON.stringify(ready)}).length;
  const code = limits[i] ?? limits.at(-1);
  const fields = { 0: "ready 0.3.1 -", 1: "no_reply - -", 2: "other_version 0.3.0 -",
    3: "starting - -", 4: "socket_failed - -", 7: "restoring - 2" };
  console.log("baoboo-readiness-v1 " + code + " " + fields[code]);
  if (code === 7) console.error(${JSON.stringify(restoreRefusal)});
  process.exit(code);
}
if (args.startsWith("migrate") && process.env.BAOBOO_INSTALLER_MIGRATION !== "1") process.exit(99);
if (args.startsWith("migrate")) {
  if (${migration === 10}) console.error("The data folder is not writable. To check it, run:\\n  baoboo doctor");
  process.exit(${migration ?? 0});
}
if (args === "service restart --report") {
  const reason = ${JSON.stringify(restartReason)};
  if (reason) console.log("baoboo-service-v1 " + ${restart} + " " + reason + " - " + (${restart} === 7 ? "2" : "-"));
  if (${restart} === 7) console.error(${JSON.stringify(restoreRefusal)});
  process.exit(${restart});
}
if (args === "service restart") process.exit(${restart});
if (args === "status --local-pairing --report" && ${localPairing !== null}) {
  console.log(${JSON.stringify(localPairing ?? "")});
  process.exit(0);
}
process.exit(99);`,
    { mode: 0o755 },
  );
  const alias = path.join(bin, "baoboo");
  const touched = path.join(home, "foreign-ran");
  if (foreign) fs.writeFileSync(alias, `#!/bin/sh\ntouch "${touched}"\n`, { mode: 0o755 });
  else fs.symlinkSync(entry, alias);
  const result = spawnSync(
    "/bin/sh",
    [
      "-c",
      "set -eu; say() { printf '%s\\n' \"$*\"; }; tell() { printf '%s\\n' \"$@\"; }; shell_name() { printf '%s\\n' sh; }\n" +
        tail,
    ],
    {
      cwd: home,
      env: {
        HOME: home,
        BAOBOO_UPDATE_REPORT: "1",
        TMPDIR: home,
        TMP: home,
        PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
        PREFIX: prefix,
        LIVE: live,
        BH: bh,
        VERSION: "0.3.1",
        MOVED: moved ? "yes" : "no",
        ...(nested ? { BAOBOO_RESTARTS_AFTER: "1" } : {}),
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      timeout: 45_000,
    },
  );
  return {
    code: result.status,
    output: result.stdout,
    stderr: result.stderr,
    receipt: result.output[3],
    entry,
    foreignRan: fs.existsSync(touched),
    calls: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [],
  };
}
describe("standalone archive installer: one readiness decision", () => {
  it("carries the exact generated deadline and decision rules from the Mac installer", () => {
    const code = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../../tools/install/sync-install-readiness.mjs", import.meta.url),
        ),
      ],
      {
        encoding: "utf8",
      },
    );
    expect(code.status, code.stderr).toBe(0);
  });

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "fresh archive: install files then recommend setup only",
    () => {
      const r = run({ probes: [1] });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([ready]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo uninstall", "  baoboo setup"]);
      expect(r.output).toContain("To remove Baoboo later, run:\n  baoboo uninstall");
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "nested updater: report files only, without even a readiness check",
    () => {
      const r = run({ probes: [0], nested: true, moved: true });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([]);
      expect(r.output).toBe("Baoboo is installed.\n");
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "legacy migration and exact readiness precede doctor",
    () => {
      const r = run({ probes: [1, 0], migration: 0 });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual(["migrate --stop-earlier", ready, restartArgs, ready]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo doctor"]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "format 2 migrates before checking readiness, without asking to stop a 0.2.x runner",
    () => {
      const r = run({ probes: [1, 0], migration: 0, earlierFormat: 2 });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual(["migrate", ready, restartArgs, ready]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo doctor"]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "failed migration never restarts or skips the migration guard",
    () => {
      const r = run({ probes: [0], migration: 1 });
      expect(r.code, r.stderr).toBe(1);
      expect(r.receipt).toBe(hasAdvice);
      expect(r.calls).toEqual(["migrate --stop-earlier"]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo migrate"]);
      const refusal = run({ probes: [0], migration: 3 });
      expect(refusal.code).toBe(3);
      expect(refusal.receipt).toBe(noAdvice);
      expect(refusal.calls).toEqual(["migrate --stop-earlier"]);
      expect(refusal.output).not.toMatch(/baoboo (migrate|setup|doctor)/);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "an explained migration exception preserves the one remedy on stderr without replay",
    () => {
      const r = run({ probes: [0], migration: 10 });
      expect(r.code).toBe(10);
      expect(r.receipt).toBe(hasAdvice);
      expect(r.calls).toEqual(["migrate --stop-earlier"]);
      expect(r.output).not.toMatch(/doctor| {2}baoboo migrate|setup/);
      expect(r.stderr).toContain("The data folder is not writable.");
      expect(r.stderr.match(/^ {2}.+$/gm)).toEqual([expect.stringMatching(/ doctor$/)]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "successful migration and a refusal to restart: no doctor or claim the runner is offline",
    () => {
      const r = run({ probes: [1, 1], migration: 0, restart: 1 });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual(["migrate --stop-earlier", ready, restartArgs, ready]);
      expect(r.output).toContain("Baoboo could not restart its login item.");
      expect(r.output).not.toContain("not running");
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo service status"]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "failed service restart cannot erase a later exact-version answer",
    () => {
      const r = run({ probes: [1, 0], migration: 0, restart: 1 });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual(["migrate --stop-earlier", ready, restartArgs, ready]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo doctor"]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "starting then unresponsive: no service command or pairing, and final state wins",
    () => {
      const r = run({ probes: [3, 4], moved: true });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([ready, ready]);
      expect(r.output).toContain("running but not answering");
      expect(r.output).not.toContain("still starting");
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual([
        "  baoboo uninstall",
        "  baoboo status --ready --expect 0.3.1",
      ]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "starting then another version: do not carry the stale starting answer forward",
    () => {
      const r = run({ probes: [3, 2, 2], moved: true, restart: 1, restartReason: "" });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([ready, ready, restartArgs, ready]);
      expect(r.output).toContain("Version 0.3.0 of Baoboo is still answering, not 0.3.1.");
      expect(r.output).not.toContain("still starting");
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual([
        "  baoboo uninstall",
        "  baoboo run --stop",
      ]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "starting then no reply on a fresh install still enables the ordinary setup step",
    () => {
      const r = run({ probes: [3, 1] });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([ready, ready]);
      expect(r.output).not.toContain("still starting");
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo uninstall", "  baoboo setup"]);
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "a restart request that returned success is not an answering daemon after migration",
    () => {
      const r = run({ probes: [1], migration: 0 });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls.slice(0, 3)).toEqual(["migrate --stop-earlier", ready, restartArgs]);
      expectEvery(r.calls.slice(3), (call) => call === ready, "exact-version probes after restart");
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual([
        "  baoboo status --ready --expect 0.3.1",
      ]);
      expect(r.output).not.toContain("doctor");
    },
    45_000,
  );

  it.each([
    ["no_screen", "Log in on the Mac's own screen and open Terminal there.", "service restart"],
    ["foreign", "Baoboo left a login item it did not make alone.", "service status"],
    ["busy", "a restart was not confirmed.", "status --ready --expect 0.3.1"],
  ])(
    "the archive reports its typed %s restart prerequisite exactly once",
    (reason, copy, action) => {
      const r = run({ probes: [1, 1], migration: 0, restart: 1, restartReason: reason });
      expect(r.output).toContain(copy);
      expect(r.calls).toEqual(["migrate --stop-earlier", ready, restartArgs, ready]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo " + action]);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
    },
  );

  it.each([
    ["empty", "setup"],
    ["configured", "run"],
    ["unknown", "status --ready --expect 0.3.1"],
    ["unexpected synthetic output", "status --ready --expect 0.3.1"],
    [null, "status --ready --expect 0.3.1"],
  ])(
    "after a no-reply restart, chooses one action from confirmed local AI state (%s)",
    (localPairing, action) => {
      const r = run({ probes: [1, 1], moved: true, restartReason: "none", localPairing });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([ready, restartArgs, ready, "status --local-pairing --report"]);
      expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual([
        "  baoboo uninstall",
        "  baoboo " + action,
      ]);
      expect(r.output).not.toContain("synthetic");
    },
  );

  it("restart no_screen cannot override a later exact ready responder", () => {
    const r = run({ probes: [1, 0], moved: true, restart: 1, restartReason: "no_screen" });
    expect(r.calls).toEqual([ready, restartArgs, ready]);
    expect(r.output).not.toMatch(/Log in on the Mac|baoboo service restart|baoboo doctor/);
    expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo uninstall", "  baoboo setup"]);
    expect(r.output).toContain("Baoboo is installed. Next, run:\n  baoboo setup");
  });

  it("a typed restart refusal and a later exact older responder keep both facts, one action", () => {
    const r = run({ probes: [2, 2], migration: 0, restart: 1, restartReason: "no_screen" });
    expect(r.calls).toEqual(["migrate --stop-earlier", ready, restartArgs, ready]);
    expect(r.output).toContain("Version 0.3.0 of Baoboo is still answering, not 0.3.1.");
    expect(r.output).toContain("Log in on the Mac's own screen and open Terminal there.");
    expect(r.output.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo service restart"]);
  });

  it("service restart's data refusal is not followed by a readiness check or another recovery", () => {
    const r = run({ probes: [1], migration: 0, restart: 7, restartReason: "restoring" });
    expect(r.code).toBe(7);
    expect(r.receipt).toBe(hasAdvice);
    expect(r.calls).toEqual(["migrate --stop-earlier", ready, restartArgs]);
    expect(r.stderr).toBe(restoreRefusal + "\n");
    expect(r.output).not.toMatch(/^ {2}baoboo /m);
  });

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "an unfinished restore gives only the original guard and never restarts",
    () => {
      const r = run({ probes: [7], moved: true, foreign: true });
      expect(r.code, r.stderr).toBe(7);
      expect(r.receipt).toBe(hasAdvice);
      expect(r.calls).toEqual([ready]);
      expect(r.foreignRan).toBe(false);
      expect(r.stderr).toBe(restoreRefusal.replace("\n  baoboo ", `\n  node '${r.entry}' `) + "\n");
      expect(r.output).not.toMatch(
        /baoboo-readiness-v1|restore-data|baoboo (?:setup|run|status|doctor)/,
      );
    },
  );

  it.skipIf(notOn(["win32"], "the POSIX archive installer requires /bin/sh"))(
    "a foreign npm shortcut is not a command used by the installer or its advice",
    () => {
      const r = run({ probes: [4], foreign: true });
      expect(r.code, r.stderr).toBe(0);
      expect(r.calls).toEqual([ready]);
      expect(r.foreignRan).toBe(false);
      expect(r.output).toContain(`\n  node '${r.entry}' status --ready --expect 0.3.1\n`);
      expect(r.output).not.toMatch(/^ {2}baoboo (?:setup|run|status)(?: |$)/m);
    },
  );
});
