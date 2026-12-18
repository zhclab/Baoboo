// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DaemonOfflineError } from "../src/api/errors.js";
import { describe, expect, it } from "vitest";
import { cliErrorText, failedText } from "../src/core/cli-error.js";

describe("(6H row 117): a refused certificate points at the date, not the internet", () => {
  it("names the computer's date and time and the doctor", () => {
    const e = new TypeError("fetch failed", {
      cause: Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }),
    });
    const t = cliErrorText(e);
    expect(t).toBe(
      "Baoboo couldn't verify its server. Check this computer's date and time. If they're right, run `baoboo doctor`.",
    );
    expect(t).not.toMatch(/internet/i);
  });

  it("the API's wrapped failure (DaemonOfflineError) reads the same", () => {
    const cause = new TypeError("fetch failed", {
      cause: Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }),
    });
    const failure = new DaemonOfflineError(cause);
    const t = cliErrorText(failure);
    expect(failedText("Adding an AI did not finish.", failure)).toBe(
      `Adding an AI did not finish. ${t}`,
    );
    expect(t).toBe(
      "Baoboo couldn't verify its server. Check this computer's date and time. If they're right, run `baoboo doctor`.",
    );
  });
});
