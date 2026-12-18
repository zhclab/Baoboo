// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { LINUX_OWN_USE_ONLY, WINDOWS_OWN_USE_ONLY, ownUseText } from "../src/core/linux-limit.js";

const HINT = "Nobody is allowed yet. Run `baoboo allow` to review and allow them.";

describe("ownUseText names the system the owner is on", () => {
  it("Windows: the Windows sentence, never the Linux one", () => {
    const t = ownUseText(HINT, "win32");
    expect(t).toBe(`Nobody is allowed yet. ${WINDOWS_OWN_USE_ONLY}`);
    expect(t).not.toContain("On Linux");
    expect(ownUseText("Run `baoboo allow`.", "win32")).toBe(WINDOWS_OWN_USE_ONLY);
  });
  it("Linux: the Linux sentence, as before", () => {
    expect(ownUseText(HINT, "linux")).toBe(`Nobody is allowed yet. ${LINUX_OWN_USE_ONLY}`);
  });
  it("macOS: unchanged", () => {
    expect(ownUseText(HINT, "darwin")).toBe(HINT);
  });
});
