// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatGate } from "../src/session-bind/format-gate.js";
import { builtinHostRules } from "../src/session-bind/host-rules.js";
import { formatCheck, turnFormatHold } from "../src/session-bind/turns.js";
import { readRecordsFrom } from "../src/session-bind/transcript.js";
import {
  HOST_FORMAT_UNSEEN_MESSAGE,
  HOST_FORMAT_UNSUPPORTED_MESSAGE,
  hostFormatMessage,
  noAiMessage,
} from "../src/core/identity.js";
import { describeStatus, formatHeldLine } from "../src/status/local.js";
import { FakeClaude } from "./fake-claude.js";

const MAC = builtinHostRules("darwin");
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
const fakes: FakeClaude[] = [];
afterEach(async () => {
  for (const c of fakes.splice(0)) await c.stop().catch(() => undefined);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
async function session(o: { version?: string; stampVersion?: boolean } = {}) {
  const c = await new FakeClaude({
    claudeDir: tmp("format-claude-"),
    cwd: tmp("format-project-"),
    version: o.version ?? "2.1.325",
    stampVersion: o.stampVersion ?? true,
    respond: () => ({ text: "ok", thinkMs: 5 }),
  }).start();
  fakes.push(c);
  return c;
}
const registryFile = (c: FakeClaude) => path.join(c.claudeDir, "sessions", `${c.pid}.json`);

describe("the gate itself: one function, the two halves", () => {
  it("a measured session passes; an entry of a shape never recorded, or of an unlisted version, is held", async () => {
    const c = await session();
    const ok = JSON.parse(fs.readFileSync(registryFile(c), "utf8")) as Record<string, unknown>;
    expect(formatGate({ registry: [ok], rules: MAC })).toBeNull();
    expect(formatGate({ registry: [{ ...ok, startedAt: "soon" }], rules: MAC })).toMatchObject({
      why: "nonconforming",
      version: "2.1.325",
    });
    expect(formatGate({ registry: [{ ...ok, version: "2.1.399" }], rules: MAC })).toMatchObject({
      why: "unchecked_version",
      version: "2.1.399",
    });
    expect(formatGate({ recordedVersion: "2.1.399", rules: MAC })?.why).toBe("unchecked_version");
  });

  it("the lanes' formatMeasured and the gate's transcript half are the same function", async () => {
    const good = await session();
    await good.ownerTurn("hello");
    const bad = await session({ stampVersion: false });
    await bad.ownerTurn("hello");
    for (const c of [good, bad]) {
      const recs = readRecordsFrom(c.transcriptFile, 0);
      expect(formatCheck(recs, MAC).formatMeasured).toBe(turnFormatHold(recs, MAC) === null);
      expect(formatGate({ records: recs, rules: MAC })).toEqual(turnFormatHold(recs, MAC));
    }
    expect(turnFormatHold(readRecordsFrom(bad.transcriptFile, 0), MAC)?.why).toBe("nonconforming");
  });
});

describe("the owner's line: 'update Baoboo' for every format hold, 'this version' only when it is the version", () => {
  it("a checked version in an unfamiliar shape never reads 'doesn't support this version'", () => {
    expect(hostFormatMessage("2.1.325", MAC)).toBe(HOST_FORMAT_UNSEEN_MESSAGE);
    expect(hostFormatMessage(undefined, MAC)).toBe(HOST_FORMAT_UNSEEN_MESSAGE);
    expect(hostFormatMessage("garbage", MAC)).toBe(HOST_FORMAT_UNSEEN_MESSAGE);
    expect(hostFormatMessage("2.1.399", MAC)).toBe(HOST_FORMAT_UNSUPPORTED_MESSAGE);
    expect(HOST_FORMAT_UNSEEN_MESSAGE).not.toMatch(/version/);
    for (const m of [HOST_FORMAT_UNSEEN_MESSAGE, HOST_FORMAT_UNSUPPORTED_MESSAGE])
      expect(m).toMatch(/Nothing is lost/);
    expect(HOST_FORMAT_UNSEEN_MESSAGE).toMatch(/run this and try again:\n {2}baoboo update$/);
    expect(HOST_FORMAT_UNSUPPORTED_MESSAGE).not.toMatch(/baoboo update/);
    expect(HOST_FORMAT_UNSUPPORTED_MESSAGE).toMatch(/Keep Baoboo running/);
    expect(noAiMessage("cannot_tell", [], { why: "format" })).toBe(HOST_FORMAT_UNSEEN_MESSAGE);
  });

  it("baoboo status says the update step for a format never seen, and no update for an unlisted version", () => {
    for (const phase of ["queued", "error"]) {
      const line = describeStatus("Ada", { phase, reason: "format_not_measured" });
      expect(line, phase).toMatch(
        /Ask again after a Baoboo update\. To update once one is out, run:\n {2}baoboo update$/,
      );
      expect(line).not.toMatch(/hit a problem/);
      const unchecked = describeStatus("Ada", {
        phase,
        reason: "host_unchecked",
        owner_wait: true,
      });
      expect(unchecked).toMatch(
        /this version of its app hasn't been checked yet\. Keep Baoboo running/,
      );
      expect(unchecked).not.toMatch(/baoboo update|hit a problem/);
      const friend = describeStatus("Ada", { phase, reason: "host_unchecked" });
      expect(friend).toMatch(/this version of its app hasn't been checked yet\. (If|It can)/);
      expect(friend).not.toMatch(/baoboo update|hit a problem/);
    }
    expect(formatHeldLine("Ada", "format_not_measured", "waiting")).not.toMatch(/version/);
  });
});
