// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { askSettings } from "../src/tasks/ask-claude.js";
import { localAskLine } from "../src/tasks/preflight/checks.js";
import {
  readSelfCheck,
  clearSelfCheck,
  CHECKING_STALE_MS,
  selfCheckFailedLine,
  selfCheckStatusLine,
  settingsStep,
  writeSelfCheck,
} from "../src/tasks/preflight/self-check-words.js";

const sent = askSettings(["Read(/home/x/**)", "Read(/data/**)"]);
const sentences = (t: string): string[] => t.split(/(?<=[.!?])\s+/);

describe("settings step", () => {
  it("passes when the file comes back unchanged (even reformatted)", () => {
    expect(settingsStep(sent, sent)).toBe("passed");
    expect(settingsStep(sent, JSON.stringify(JSON.parse(sent), null, 2))).toBe("passed");
  });
  it("fails when the file is gone, unreadable or empty", () => {
    expect(settingsStep(sent, undefined)).toBe("stripped");
    expect(settingsStep(sent, "not json")).toBe("stripped");
    expect(settingsStep(sent, "{}")).toBe("stripped");
  });
  it("fails when a permissions or hooks key is stripped or changed", () => {
    const o = JSON.parse(sent);
    const w = (x: unknown) => settingsStep(sent, JSON.stringify(x));
    expect(w({ ...o, permissions: { allow: o.permissions.allow } })).toBe("stripped");
    expect(w({ ...o, permissions: { ...o.permissions, deny: [] } })).toBe("stripped");
    expect(w({ ...o, disableAllHooks: false })).toBe("stripped");
    const rest = { ...o };
    delete rest.disableAllHooks;
    expect(w(rest)).toBe("stripped");
  });
});

describe("the sentences", () => {
  const all = [
    selfCheckFailedLine(),
    ...(["passed", "failed", "checking", "not_finished"] as const).map((r) =>
      selfCheckStatusLine({ result: r, at: 1, program: "P", version: "2.1.345" }, "P", 2)!,
    ),
    localAskLine("2.1.345", "failed"),
  ];
  it("each sentence is 120 characters or fewer, English only, no version number, no command", () => {
    for (const t of all)
      for (const s of sentences(t)) {
        expect(s.length).toBeLessThanOrEqual(120);
        expect(Math.max(...[...s].map((c) => c.charCodeAt(0)))).toBeLessThan(0x2e80);
        expect(s).not.toMatch(/\d+\.\d+\.\d+/);
        expect(s).not.toMatch(/`/);
      }
  });
  it("the failure sentence says friends wait and nothing is needed from the owner", () => {
    expect(selfCheckFailedLine()).toMatch(/friends can't ask/);
    expect(selfCheckFailedLine()).toMatch(/Updating Claude Code or Baoboo starts a new check/);
    expect(selfCheckFailedLine()).not.toMatch(/on it|wait a bit|try again|soon/i);
    expect(selfCheckFailedLine()).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
  });
  it("no status line when no check ran", () => {
    expect(selfCheckStatusLine(undefined, "P", 1)).toBeUndefined();
  });
  it("a state about another program (an update) says nothing; unknown is never shown as done", () => {
    const st = { result: "passed" as const, at: 1, program: "OLD", version: "2.1.1" };
    expect(selfCheckStatusLine(st, "OLD", 2)).toMatch(/passed/);
    expect(selfCheckStatusLine(st, "NEW", 2)).toBeUndefined();
    expect(selfCheckStatusLine(st, undefined, 2)).toBeUndefined();
  });
  it("a 'checking' note left behind by a stopped run reads as not finished", () => {
    const st = { result: "checking" as const, at: 1, program: "P", version: "2.1.1" };
    expect(selfCheckStatusLine(st, "P", 2)).toMatch(/checking/);
    expect(selfCheckStatusLine(st, "P", 1 + CHECKING_STALE_MS + 1)).toMatch(/hasn't finished/);
  });
});

describe("status file", () => {
  it("round-trips and ignores a broken file", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "selfcheck-"));
    try {
      expect(readSelfCheck(d)).toBeUndefined();
      const st = { result: "failed" as const, at: 5, program: "P", version: "2.1.9" };
      writeSelfCheck(d, st);
      expect(readSelfCheck(d)).toEqual(st);
      clearSelfCheck(d);
      expect(readSelfCheck(d)).toBeUndefined();
      fs.writeFileSync(path.join(d, "self-check.json"), "{oops");
      expect(readSelfCheck(d)).toBeUndefined();
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
