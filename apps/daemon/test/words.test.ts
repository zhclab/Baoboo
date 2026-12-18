// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_UPDATES_ITSELF, SWITCH_OLD_COPY } from "../src/core/update-words.js";
import { readinessGuidance, restartRecovery } from "../src/commands/install-readiness.js";
import { ApiError } from "../src/api/errors.js";
import { cliErrorText } from "../src/core/cli-error.js";
import { formatNotMeasuredOwnerLine } from "../src/tasks/engine.js";

const src = (p: string) => readFileSync(join(__dirname, "..", "src", p), "utf8");

describe("one wording for updating the app's copy and switching a running copy", () => {
  it("the old-copy switch names the Terminal window, not 'here', and is the one every path prints", () => {
    expect(SWITCH_OLD_COPY).toContain("go to the Terminal window where it runs, press Control-C");
    expect(SWITCH_OLD_COPY).toContain("baoboo run");
    const recovery = readinessGuidance(restartRecovery({ kind: "refused", reason: "not_stopped" }));
    expect(recovery).toContain("the Terminal window where it runs (press Control-C)");
    expect(recovery.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo run"]);
    expect(src("commands/run-modes.ts")).toContain("restartSupervisorForUpdate");
    expect(src("core/auto-update.ts")).toContain("restartRecovery(");
    expect(src("commands/service.ts")).toContain("SWITCH_OLD_COPY");
  });
  it("no daemon source says 'Ctrl-C here' or sends an app-bundled copy to 'the Mac install steps' to update", () => {
    for (const f of [
      "commands/run-modes.ts",
      "commands/service.ts",
      "commands/update.ts",
      "core/cli-error.ts",
      "cli.ts",
      "tasks/engine.ts",
    ]) {
      expect([f, /Ctrl-C here/.test(src(f))]).toEqual([f, false]);
      expect([f, /follow the Mac install steps/.test(src(f))]).toEqual([f, false]);
    }
  });
  it("the app's own copy is told Check for Updates in cli-error, cli (--auto) and the format notice", () => {
    expect(APP_UPDATES_ITSELF).toContain("Check for Updates");
    const upgrade = cliErrorText(
      new ApiError({ code: "upgrade_required", message: "old", retryable: false, status: 426 }),
    );
    expect(upgrade).toContain("Check for Updates");
    expect(upgrade).not.toMatch(/Mac install steps/);
    expect(
      formatNotMeasuredOwnerLine("/Applications/Baoboo.app/Contents/MacOS/baoboo-node"),
    ).toContain("Check for Updates");
  });
});

describe("the installer's own restore message", () => {
  it("says to run the install line again, not 'follow the Mac install steps'", () => {
    const sh = readFileSync(join(__dirname, "../../../tools/install/install-macos.sh"), "utf8");
    expect(sh).not.toMatch(/follow the Mac install steps/);
    expect(sh).toMatch(
      /Your previous app is back at \$APP\. To try again, open heybaoboo\.com on your Mac and run the install line there again\./,
    );
  });
});
