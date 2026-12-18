// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { classifyHostText } from "../src/status/host-failure.js";

describe("an unknown-flag error from the host", () => {
  it.each([
    "error: unknown option '--include-hook-events'",
    "Error: unknown option '--x'\n(Did you mean --y?)",
    "error: unrecognized argument: --foo",
    "error: unexpected argument '--bar' found",
  ])("%s -> host_config", (t) => expect(classifyHostText(t)).toBe("host_config"));
  it("prose that mentions it mid-line is not caught", () => {
    expect(
      classifyHostText("I explained that the tool prints an unknown option error when misused."),
    ).toBeUndefined();
  });
});
