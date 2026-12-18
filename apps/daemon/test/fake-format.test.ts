// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeClaude } from "./fake-claude.js";
import { lastTurnEnded } from "../src/session-bind/turns.js";
import { transcriptNonConformance } from "../src/session-bind/conformance.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";

const dirs: string[] = [];
let c: FakeClaude | undefined;
afterEach(async () => {
  await c?.stop();
  c = undefined;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};

describe("the stand-in session's measured transcript format", () => {
  it("after the owner's own turn: conformant, and the turn has ended", async () => {
    c = await new FakeClaude({
      claudeDir: tmp("otf-c-"),
      cwd: tmp("otf-p-"),
      version: "2.1.325",
      stampVersion: true,
      respond: () => ({ text: "ok", thinkMs: 5 }),
    }).start();
    expect(lastTurnEnded(c.records() as never, BUILTIN_HOST_RULES)).toBe(false);
    await c.ownerTurn("hello");
    expect(transcriptNonConformance(c.records())).toBeNull();
    expect(lastTurnEnded(c.records() as never, BUILTIN_HOST_RULES)).toBe(true);
  });

  it("the same turn in a version that was never measured is not an end the owner's turn may trust", async () => {
    c = await new FakeClaude({
      claudeDir: tmp("otf-c-"),
      cwd: tmp("otf-p-"),
      version: "2.1.307",
      stampVersion: true,
      respond: () => ({ text: "ok", thinkMs: 5 }),
    }).start();
    await c.ownerTurn("hello");
    expect(lastTurnEnded(c.records() as never, BUILTIN_HOST_RULES)).toBe(false);
  });
});
