// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeHostFacts } from "../src/tasks/host-facts.js";
import { decideLane, type DeliveryContext } from "../src/session-bind/lanes.js";
import { FakeClaude } from "./fake-claude.js";

const made: string[] = [];
const started: FakeClaude[] = [];
afterEach(async () => {
  for (const c of started.splice(0)) await c.stop();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function world(o: { entrypoint?: string; version?: string } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "approval-wiring-")));
  made.push(root);
  const claudeDir = path.join(root, "claude");
  const cwd = path.join(root, "project");
  fs.mkdirSync(cwd, { recursive: true });
  const claude = await new FakeClaude({
    claudeDir,
    cwd,
    ...(o.entrypoint ? { entrypoint: o.entrypoint } : {}),
    version: o.version ?? "2.1.325",
  }).start();
  started.push(claude);
  const reg = path.join(claudeDir, "sessions", `${claude.pid}.json`);
  const j = JSON.parse(fs.readFileSync(reg, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(reg, JSON.stringify({ ...j, statusUpdatedAt: Date.now() }));
  const facts = new ClaudeHostFacts({
    claudeDir,
    claudeBin: "/nonexistent/claude",
    dataDir: path.join(root, "data"),
    env: {},
    versionOf: async () => "2.1.325",
    proc: (pid) => {
      const p = claude.procInfo(pid);
      return p.alive ? { ...p, startEpochMs: Date.UTC(2026, 10, 10, 23, 58, 21) } : p;
    },
  });
  const lane = async (): Promise<string> => {
    const presence = await facts.presence(claude.sessionId, cwd);
    const ctx: DeliveryContext = {
      host: "claude-code",
      hostVersion: await facts.hostVersion(),
      rules: facts.rules(),
      target: "source",
      liveAllowed: true,
      resumeAllowed: true,
      liveInFlight: false,
    };
    return decideLane(presence, ctx).lane;
  };
  return { claude, facts, lane, cwd };
}

describe("real facts → lane", () => {
  it("the owner's terminal, idle: live", async () => {
    const w = await world();
    expect(await w.lane()).toBe("live");
  });
  it("our own -p resume (registered as interactive, entrypoint sdk-cli): held, never a live target, never resumed again", async () => {
    const w = await world({ entrypoint: "sdk-cli" });
    expect(await w.lane()).toBe("hold");
  });
  it("our own run by pid, even if it showed as a terminal: held (ownPids reach the probe)", async () => {
    const w = await world();
    w.facts.addOwnPid(w.claude.pid);
    expect(await w.lane()).toBe("hold");
    w.facts.removeOwnPid(w.claude.pid);
    expect(await w.lane()).toBe("live");
  });
  it("no process, transcript written a moment ago: not closed (the transcript age reaches the probe), no resume", async () => {
    const w = await world();
    await w.claude.stop();
    fs.appendFileSync(w.claude.transcriptFile, "\n");
    expect(["hold", "refuse"]).toContain(await w.lane());
  });
  it("no process, transcript quiet for a minute: closed, resumed headless", async () => {
    const w = await world();
    await w.claude.stop();
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(w.claude.transcriptFile, old, old);
    expect(await w.lane()).toBe("headless");
  });
  it("a terminal on an unchecked version: held (the rules in force reach the probe)", async () => {
    const w = await world({ version: "2.1.999" });
    expect(await w.lane()).toBe("hold");
  });
});
