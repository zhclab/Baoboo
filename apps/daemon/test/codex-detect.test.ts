// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostsFound } from "../src/commands/tools.js";

describe("Codex detection", () => {
  afterEach(() => vi.restoreAllMocks());
  const only = (present: string[]) => {
    const real = fs.existsSync.bind(fs);
    vi.spyOn(fs, "existsSync").mockImplementation((p) =>
      String(p).startsWith("/Applications/") ? present.includes(String(p)) : real(p),
    );
  };
  it("the ChatGPT app alone is not Codex", () => {
    only(["/Applications/ChatGPT.app"]);
    expect(hostsFound({ PATH: "/nonexistent" })).not.toContain("codex");
  });
  it("the Codex app is", () => {
    only(["/Applications/Codex.app"]);
    expect(hostsFound({ PATH: "/nonexistent" })).toContain("codex");
  });
});
