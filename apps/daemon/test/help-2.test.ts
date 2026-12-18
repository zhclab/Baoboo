// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { environmentLine, usage } from "../src/cli.js";

const help = (): string => usage();

describe("the help's environment line", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a release build: no BAOBOO_SERVER", () => {
    vi.stubGlobal("__BAOBOO_RELEASE__", true);
    const text = help();
    expect(text).toContain("Environment: BAOBOO_HOME (default ~/.baoboo), BAOBOO_CLAUDE_BIN");
    expect(text).not.toContain("BAOBOO_SERVER");
  });

  it("a source run (and a test pack): BAOBOO_SERVER is listed", () => {
    expect(help()).toContain("BAOBOO_SERVER");
    expect(environmentLine(false)).toContain("BAOBOO_SERVER, ");
    expect(environmentLine(true)).not.toContain("BAOBOO_SERVER");
  });
});
