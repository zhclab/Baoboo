// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUDGET_LIMITS, OWNER_LIMITS_RANGE, RUN_GUARD_MS } from "@baoboo/protocol";
import {
  ASK_ANSWER_MAX_MS,
  ASK_ANSWER_MAX_TURNS,
  askAnswerBoundMs,
} from "../src/tasks/answer-guard.js";
import { askArgs } from "../src/tasks/ask-claude.js";
import { applyClaimLimits } from "../src/tasks/owner-limits.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "../src");

describe("the Ask answer runaway guard", () => {
  it("is generous: an hour and 300 steps of reading, far beyond a real answer", () => {
    expect(ASK_ANSWER_MAX_MS).toBeGreaterThanOrEqual(60 * 60_000);
    expect(ASK_ANSWER_MAX_MS).toBe(OWNER_LIMITS_RANGE.run_minutes.max * 60_000);
    expect(ASK_ANSWER_MAX_TURNS).toBe(300);
  });

  it("the guard and the range read the one constant, never a literal of their own", () => {
    const guard = fs.readFileSync(path.join(here, "../src/tasks/answer-guard.ts"), "utf8");
    expect(guard).toMatch(/ASK_ANSWER_MAX_MS\s*=\s*ASK_ANSWER_MAX_MINUTES\s*\*/);
    const range = fs.readFileSync(
      path.join(here, "../../../packages/protocol/src/session/owner-limits.ts"),
      "utf8",
    );
    expect(range).toMatch(/run_minutes:\s*\{\s*min:\s*1,\s*max:\s*ASK_ANSWER_MAX_MINUTES\s*\}/);
    expect(range).toMatch(/export const ASK_ANSWER_MAX_MINUTES = 60;/);
  });

  it("with no owner limit, an Ask answer stops at the guard, not at the delivery's 28-hour end", () => {
    const owner = applyClaimLimits(undefined).runMs;
    expect(owner).toBe(RUN_GUARD_MS);
    for (const p of ["light", "standard", "heavy"] as const)
      expect(askAnswerBoundMs(p, owner)).toBe(
        Math.min(BUDGET_LIMITS[p].ask_runtime_ms, ASK_ANSWER_MAX_MS),
      );
    expect(askAnswerBoundMs("standard", undefined)).toBe(ASK_ANSWER_MAX_MS);
  });

  it("an owner's shorter limit still wins", () => {
    const owner = applyClaimLimits({ run_minutes: 5 }).runMs;
    expect(askAnswerBoundMs("standard", owner)).toBe(5 * 60_000);
  });

  it("Claude Code's Ask argv carries --max-turns (measured 2.1.325: the overrun ends with terminal_reason max_turns)", () => {
    const a = askArgs({
      sourceSessionId: "s",
      forkId: "f",
      continueFork: false,
      mcpConfigPath: "m",
      settingsPath: "t",
    });
    const i = a.indexOf("--max-turns");
    expect(i).toBeGreaterThan(0);
    expect(a[i + 1]).toBe(String(ASK_ANSWER_MAX_TURNS));
  });

  it("sweep: every Ask run's clock goes through the one guard (no other use of ask_runtime_ms in the source)", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true }))
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.name.endsWith(".ts")) files.push(path.join(d, e.name));
    };
    walk(src);
    const users = files
      .filter((f) => fs.readFileSync(f, "utf8").includes("ask_runtime_ms"))
      .map((f) => path.relative(src, f));
    expect(users).toEqual(["tasks/answer-guard.ts"]);
    const engine = fs.readFileSync(path.join(src, "tasks/engine.ts"), "utf8");
    expect(engine.match(/askAnswerBoundMs\(/g)?.length).toBe(2);
  });
});
