// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ERROR_TABLE, P1_ERROR_TABLE } from "@baoboo/protocol";
import { ApiError } from "../src/api/errors.js";
import { cliErrorText } from "../src/core/cli-error.js";
import { fatalLine } from "../src/commands/run.js";
import { finalRevokeLine } from "../src/core/pending-revokes.js";

const all = { ...ERROR_TABLE, ...P1_ERROR_TABLE } as Record<
  string,
  { status: number; retryable: boolean; message: string }
>;

describe("every server error code has a plain line", () => {
  it.each(Object.entries(all))("%s", (code, row) => {
    const text = cliErrorText(
      new ApiError({
        code,
        message: row.message,
        retryable: row.retryable,
        status: row.status,
        fromServer: true,
      }),
    );
    const first = text.split("\n")[0]!;
    expect(first).not.toMatch(/[a-z]+_[a-z_]+/);
    if (!row.retryable) expect(first).not.toMatch(/^Baoboo could not finish this\. Try again/);
  });
  it("upgrade_required gives the update command", () => {
    const r = ERROR_TABLE.upgrade_required;
    expect(
      cliErrorText(
        new ApiError({
          code: "upgrade_required",
          message: r.message,
          retryable: false,
          status: 426,
        }),
      ),
    ).toBe(
      `This copy of Baoboo is too old to connect. To update it, run:\n  baoboo update\nIf you installed Baoboo as a Mac app, open the Baoboo menu and choose Check for Updates instead.\nDetails: ${r.message}`,
    );
  });
  it("device_not_confirmed says where to confirm", () => {
    const r = ERROR_TABLE.device_not_confirmed;
    expect(
      cliErrorText(
        new ApiError({
          code: "device_not_confirmed",
          message: r.message,
          retryable: true,
          status: 403,
        }),
      ),
    ).toMatch(
      /^This computer is still waiting for you to confirm it\. Confirm it on your AI's page/,
    );
  });
});

describe("`baoboo run` on a 4426 gives the update command, not a code", () => {
  it.each([
    [
      "other",
      /^disconnected: the Baoboo server needs a newer version of Baoboo on this computer\. To update it, run:\n {2}baoboo update$/,
    ],
    ["client_too_old", /already connected this AI with a newer version.*\n {2}baoboo update$/s],
  ] as const)("%s", (upgrade, line) => {
    const text = fatalLine({ code: 4426, reason: "This Baoboo is too old to connect.", upgrade });
    expect(text).toMatch(line);
    expect(text).not.toMatch(/4426/);
  });
  it("4403 (removed, or refused for a paused account): says both, and points to Connect in My AIs", () => {
    const text = fatalLine({ code: 4403, reason: "revoked" });
    expect(text).toMatch(/account is suspended/);
    expect(text).toMatch(/My AIs.*email info@heybaoboo.com/s);
    expect(text).toMatch(/still saved on this computer.*\n {2}baoboo uninstall --delete-keys\n/s);
    expect(text).not.toMatch(/before removing local data/);
    expect(text).not.toMatch(/4403|for good/);
  });
  it("the uninstall command named after a final stop is in the CLI's usage", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toMatch(/baoboo uninstall \[--delete-keys\]/);
    expect(finalRevokeLine("account_deleted")).not.toMatch(/Nothing to do/);
  });
  it("4409 (another copy took over): says so, and what to do", () => {
    const text = fatalLine({ code: 4409, reason: "replaced by a newer connection" });
    expect(text).toMatch(/another copy of Baoboo/);
    expect(text).toMatch(/baoboo run/);
    expect(text).not.toMatch(/4409|for good/);
  });
  it("a code with no line of its own keeps its reason", () => {
    expect(fatalLine({ code: 4500, reason: "x" })).toBe(
      "disconnected and won't reconnect by itself. To start it again, run:\n  baoboo run\nIf it keeps happening, run:\n  baoboo doctor\nDetails: x (code 4500)",
    );
  });
});

describe("a server's own text for a code Baoboo has no sentence for is not shown", () => {
  const unknown = () =>
    new ApiError({
      code: "brand_new_code",
      message: "tool internal_thing failed in module x_y_z",
      retryable: false,
      status: 400,
    });
  it("prints the doctor step only", () => {
    const t = cliErrorText(unknown());
    expect(t).not.toMatch(/internal_thing|Details|x_y_z/);
    expect(t).toMatch(/baoboo doctor/);
  });
});
