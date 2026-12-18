// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { restartAfterInstall } from "../src/commands/after-install.js";
import type { RestartObservation } from "../src/commands/install-readiness.js";
import {
  readServiceChoice,
  rememberServiceChoice,
  serviceCommand,
} from "../src/commands/service.js";
import { acquireLock, anyRunning } from "../src/core/lock.js";
import { newDataVersion, writeDataVersion } from "../src/core/migrate/data-version.js";
import { versionInfo } from "../src/version.js";
import { shortHome } from "./helpers.js";

function hold(home: string) {
  const dir = path.join(home, "agents", "fixture");
  fs.mkdirSync(dir, { recursive: true });
  const release = acquireLock(path.join(dir, "engine.lock"), "run");
  if (!release) throw new Error("fixture did not acquire its lock");
  return release;
}

const platforms = ["darwin", "linux"] as const;
const states = ["idle", "target", "other", "both"] as const;
const cases = platforms.flatMap((platform) =>
  ([undefined, "on", "off"] as const).flatMap((choice) =>
    states.map((state) => ({ platform, choice, state })),
  ),
);

it.each(cases)(
  "observed service restart: $platform login=$choice lock=$state",
  async ({ platform, choice, state }) => {
    const home = shortHome();
    const other = shortHome();
    const userHome = shortHome();
    if (choice) rememberServiceChoice(home, choice);
    const releases = [];
    if (state === "target" || state === "both") releases.push(hold(home));
    if (state === "other" || state === "both") releases.push(hold(other));
    const launch: string[] = [];
    const records: RestartObservation[] = [];
    try {
      const code = await serviceCommand({
        sub: "restart",
        home,
        env: { HOME: userHome, XDG_CONFIG_HOME: path.join(userHome, ".config") },
        deps: {
          platform,
          userHome,
          uid: 501,
          env: { HOME: userHome },
          launchctl: async (args) => {
            launch.push(args.join(" "));
            return { code: 1, out: "Could not find service" };
          },
          systemctl: async (args) => {
            launch.push(args.join(" "));
            return { code: 1, out: "Unit not found" };
          },
        },
        out: () => undefined,
        restartObservation: (proof) => records.push(proof),
      });
      const live = state === "target" || state === "both";
      expect([code, records]).toEqual(
        live
          ? [1, [{ kind: "refused", reason: "not_stopped" }]]
          : choice === "off"
            ? [1, [{ kind: "refused", reason: "declined" }]]
            : [0, [{ kind: "none" }]],
      );
      expect(anyRunning(home)).toBe(live);
      expect(anyRunning(other)).toBe(state === "other" || state === "both");
      expect(readServiceChoice(home) ?? undefined).toBe(choice);
      expect(launch).toEqual([]);
    } finally {
      for (const release of releases) release();
    }
  },
);

it.each([false, true])(
  "archive report entry and default restart, login off, live=%s",
  async (live) => {
    const home = shortHome();
    const userHome = shortHome();
    rememberServiceChoice(home, "off");
    writeDataVersion(home, {
      ...newDataVersion({ from: "none", myVersion: versionInfo().version }),
      state: "complete",
    });
    const release = live ? hold(home) : undefined;
    const reason = live ? "not_stopped" : "declined";
    try {
      const entry = fileURLToPath(new URL("../bin/baoboo.mjs", import.meta.url));
      const env = {
        ...process.env,
        HOME: userHome,
        BAOBOO_HOME: home,
        BAOBOO_NO_UPDATE_CHECK: "1",
      };
      const report = spawnSync(process.execPath, [entry, "service", "restart", "--report"], {
        env,
        encoding: "utf8",
        timeout: 20_000,
      });
      expect(report.error).toBeUndefined();
      expect([report.status, report.stdout, report.stderr]).toEqual([
        1,
        `baoboo-service-v1 1 ${reason} - -\n`,
        "",
      ]);
      const proofs: RestartObservation[] = [];
      expect(
        await restartAfterInstall(home, () => undefined, {
          observe: (proof) => proofs.push(proof),
        }),
      ).toBe(1);
      expect(proofs).toEqual([{ kind: "refused", reason }]);

      const sh = fs.readFileSync(new URL("../packaging/install.sh", import.meta.url), "utf8");
      const start = sh.indexOf("# BEGIN GENERATED INSTALL READINESS");
      const end = sh.indexOf("# END GENERATED INSTALL READINESS");
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      for (const [code, observation, version] of [
        [1, "no_reply", "-"],
        [2, "other_version", "0.3.0"],
      ] as const) {
        const message = spawnSync(
          "/bin/sh",
          [
            "-c",
            `
say() { printf '%s\\n' "$@"; }
tell() { printf '%s\\n' "$@"; }
${sh.slice(start, end)}
install_next "$1" restart no failed "$2" "$3" "$4" - no
render_install_next baoboo archive ""
`,
            "test",
            String(code),
            observation,
            report.stdout.split(" ")[2]!,
            version,
          ],
          {
            env: { HOME: userHome, PATH: "/usr/bin:/bin", VERSION: "0.3.1" },
            encoding: "utf8",
          },
        );
        expect(message.status, message.stderr).toBe(0);
        if (live)
          expect(message.stdout).toMatch(
            /Terminal window[\s\S]*Control-C[\s\S]*\n {2}baoboo run\n/,
          );
        else expect(message.stdout).not.toMatch(/Control-C/i);
      }
      expect(anyRunning(home)).toBe(live);
      expect(readServiceChoice(home)).toBe("off");
    } finally {
      release?.();
    }
  },
);
