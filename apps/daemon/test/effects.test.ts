// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  restoreEffects,
  restoreEffectsReport,
  writeInstructionBlock,
  writeReplyRules,
} from "../src/session-bind/effects.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function shared() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "uninstall-effects-"));
  dirs.push(d);
  const w = path.join(d, "proj");
  fs.mkdirSync(w);
  const ins = writeInstructionBlock(w, "CLAUDE.local.md", "Mia", "reply" as never);
  const perm = writeReplyRules(w, "claude-code");
  return { d, w, restore: { restore: { instructions: ins, permissions: perm } } as never };
}

describe("restoreEffects undoes each part on its own", () => {
  it("one refused part does not skip the other, and is named with its edit", () => {
    const s = shared();
    const settings = path.join(s.w, ".claude", "settings.local.json");
    expect(fs.readFileSync(settings, "utf8")).toContain("mcp__baoboo__");
    const real = path.join(s.d, "real.json");
    fs.copyFileSync(settings, real);
    fs.rmSync(settings);
    fs.symlinkSync(real, settings);
    const rep = restoreEffectsReport(s.restore);
    expect(rep.left).toHaveLength(1);
    expect(rep.left[0]!.file).toBe(settings);
    expect(rep.left[0]!.edit).toContain("mcp__baoboo__");
    const md = path.join(s.w, "CLAUDE.local.md");
    expect(!fs.existsSync(md) || !fs.readFileSync(md, "utf8").includes("BAOBOO:BEGIN")).toBe(true);
    fs.rmSync(settings);
    fs.symlinkSync(real, settings);
    writeInstructionBlock(s.w, "CLAUDE.local.md", "Mia", "reply" as never);
    expect(() => restoreEffects(s.restore)).toThrow();
    expect(!fs.existsSync(md) || !fs.readFileSync(md, "utf8").includes("BAOBOO:BEGIN")).toBe(true);
  });

  it("a folder that is gone is reported as missing, not as removed", () => {
    const s = shared();
    fs.rmSync(s.w, { recursive: true });
    const rep = restoreEffectsReport(s.restore);
    expect(rep.left).toEqual([]);
    expect(rep.missing.length).toBe(2);
  });

  it("a normal share is removed with nothing left or missing", () => {
    const s = shared();
    const rep = restoreEffectsReport(s.restore);
    expect(rep).toEqual({ left: [], missing: [], total: 2 });
  });

  it("one missing file is named; the other part is still removed", () => {
    const s = shared();
    const md = path.join(s.w, "CLAUDE.local.md");
    fs.rmSync(md);
    const rep = restoreEffectsReport(s.restore);
    expect(rep.left).toEqual([]);
    expect(rep.missing).toEqual([md]);
    expect(rep.total).toBe(2);
    expect(fs.existsSync(path.join(s.w, ".claude", "settings.local.json"))).toBe(false);
  });

  it("a settings file that is not JSON is reported as left, with the edit", () => {
    const s = shared();
    const settings = path.join(s.w, ".claude", "settings.local.json");
    fs.appendFileSync(settings, "\n,,, not json mcp__baoboo__x");
    const rep = restoreEffectsReport(s.restore);
    expect(rep.left).toHaveLength(1);
    expect(rep.left[0]!.file).toBe(settings);
    expect(rep.left[0]!.edit).toContain("mcp__baoboo__");
  });

  it("the same rule in another list does not make the removal 'left'", () => {
    const s = shared();
    const settings = path.join(s.w, ".claude", "settings.local.json");
    const doc = JSON.parse(fs.readFileSync(settings, "utf8"));
    const rule = doc.permissions.allow.find((x: string) => x.startsWith("mcp__baoboo__"));
    doc.permissions.deny = [rule];
    fs.writeFileSync(settings, JSON.stringify(doc));
    const rep = restoreEffectsReport(s.restore);
    expect(rep.left).toEqual([]);
  });
});
