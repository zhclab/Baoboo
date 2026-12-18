// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("deferral notice text", () => {
  const src = readFileSync(new URL("../src/session-bind/dispatcher.ts", import.meta.url), "utf8");
  const at = src.indexOf("private async flagDeferred(");
  const body = src.slice(at, src.indexOf("/** M11:", at));
  const detail = /detail:\s*\n?\s*`([^`]+)`/.exec(body)?.[1] ?? "";
  const plain = detail.replace(/\$\{names\}/g, "TOOLS");
  it("is plain, says what to do, and still names the tools (the owner needs to know which)", () => {
    expect(detail.length).toBeGreaterThan(20);
    expect(plain.replace("TOOLS", "")).not.toMatch(/wake|lease|cron|daemon|roster|bind/i);
    expect(plain).toMatch(/type in your AI's own window/i);
    expect(detail).toContain("${names}");
  });
});
