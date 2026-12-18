// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { restoreEffectsReport, writeReplyRules } from "../src/session-bind/effects.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("uninstall report with a folder shared by two AIs", () => {
  it("a deliberate keep is not a failure; the last AI out removes the rules", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-shared-home-"));
    dirs.push(d);
    const home = path.join(d, "home");
    fs.mkdirSync(home);
    const w = path.join(d, "proj");
    fs.mkdirSync(w);
    const one = { home, ai: "ai-one" };
    const two = { home, ai: "ai-two" };
    const p1 = writeReplyRules(w, "claude-code", one)!;
    const p2 = writeReplyRules(w, "claude-code", two);
    const settings = path.join(w, ".claude", "settings.local.json");

    const r1 = restoreEffectsReport({ restore: { permissions: p1 } }, one);
    expect(r1.left).toEqual([]);
    expect(r1.missing).toEqual([]);
    expect(fs.readFileSync(settings, "utf8")).toContain("mcp__baoboo__");

    const r2 = restoreEffectsReport({ restore: { permissions: p2 ?? p1 } }, two);
    expect(r2.left).toEqual([]);
    expect(
      !fs.existsSync(settings) || !fs.readFileSync(settings, "utf8").includes("mcp__baoboo__"),
    ).toBe(true);
  });
});
