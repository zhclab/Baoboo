// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { processIdentity as hostIdentity } from "../src/core/proc.js";
import { ClaudeCodeHost, type ProcInfo } from "../src/session-bind/claude-host.js";
import { processIdentity, scanRegistry } from "../src/session-bind/presence.js";
import type { BoundSession } from "../src/session-bind/types.js";
import { FakeClaude } from "./fake-claude.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "host-identity-"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const START = Date.UTC(2026, 10, 10, 23, 58, 21);
const CLAUDE_EXE = "/Users/o/.local/share/claude/versions/2.1.325";

let n = 0;
async function setup(
  patch: Record<string, unknown>,
  proc: (pid: number) => ProcInfo,
): Promise<{ host: ClaudeCodeHost; claude: FakeClaude; entry: Record<string, unknown> }> {
  const dir = path.join(base, `c${++n}`);
  const claude = await new FakeClaude({ claudeDir: dir, cwd: base }).start();
  const file = path.join(dir, "sessions", `${claude.pid}.json`);
  const entry = { ...(JSON.parse(fs.readFileSync(file, "utf8")) as object), ...patch } as Record<
    string,
    unknown
  >;
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete entry[k];
  fs.writeFileSync(file, JSON.stringify(entry));
  fs.utimesSync(claude.transcriptFile, new Date(0), new Date(0));
  const binding: BoundSession = {
    host: "claude-code",
    nativeSessionId: claude.sessionId,
    workdir: base,
    transport: "inbox_socket",
    boundAt: new Date().toISOString(),
    permissionSnapshot: "default",
    mode: "collaborate",
    pid: claude.pid,
  };
  const host = new ClaudeCodeHost({
    binding,
    claudeDir: dir,
    platform: "darwin",
    procInfo: proc,
    recentWriteMs: 0,
  });
  return { host, claude, entry };
}

const alive = (o: Partial<ProcInfo>) => (): ProcInfo => ({ alive: true, ...o });

const CASES: Array<[string, Record<string, unknown>, Partial<ProcInfo>]> = [
  [
    "pid reuse (the kernel's start is a day later)",
    {},
    { startEpochMs: START + 86_400_000, exe: CLAUDE_EXE },
  ],
  [
    "a platform label that does not match this machine (a Linux entry from another machine)",
    { pidDomain: `linux:${"0".repeat(32)}:pid:[4026531836]`, procStart: "23705259" },
    { startEpochMs: START, exe: CLAUDE_EXE },
  ],
  [
    "a start in no measured form",
    { procStart: "2026-11-10T23:58:21Z" },
    { startEpochMs: START, exe: CLAUDE_EXE },
  ],
  ["no start in the entry", { procStart: undefined }, { startEpochMs: START, exe: CLAUDE_EXE }],
  ["no kernel start and no executable", {}, {}],
  ["no kernel start", {}, { exe: CLAUDE_EXE }],
  ["no executable", {}, { startEpochMs: START }],
  ["an executable that is no Claude program", {}, { startEpochMs: START, exe: "/usr/bin/python3" }],
];

describe("the Claude host decides process identity with presence's function", () => {
  for (const [name, patch, kernel] of CASES) {
    it(`${name}: unknown for the host (never open, never closed) and for presence`, async () => {
      const { host, claude, entry } = await setup(patch, alive(kernel));
      try {
        const p = await host.probe();
        expect(p.state).toBe("unknown");
        expect(p.stale).toBeUndefined();
        expect(await host.detect(claude.sessionId)).toBe("unknown");
        const scan = scanRegistry(
          { list: () => [`${claude.pid}.json`], read: () => JSON.stringify(entry) },
          alive(kernel),
        );
        expect(scan.ok && scan.entries[0]?.identityUnverified).toBe(true);
        expect(hostIdentity(entry, { alive: true, ...kernel })).toBe("unverifiable");
      } finally {
        await claude.stop();
      }
    });
  }

  it("the same process: open for the host, same for presence", async () => {
    const kernel = { startEpochMs: START + 400, exe: CLAUDE_EXE };
    const { host, claude, entry } = await setup({}, alive(kernel));
    try {
      expect((await host.probe()).state).toBe("open");
      expect(processIdentity(entry as never, { alive: true, ...kernel })).toBe("same");
    } finally {
      await claude.stop();
    }
  });

  it("a dead pid: closed for the host (the only way to closed), dropped by presence", async () => {
    const { host, claude } = await setup({}, () => ({ alive: false }));
    try {
      expect((await host.probe()).state).toBe("closed");
    } finally {
      await claude.stop();
    }
  });

  for (const [name, text] of [
    ["half-written", '{"pid": 1, "sessionId": "'],
    ["empty", ""],
    ["no session id", '{"pid": 1}'],
    ["not an object", "[]"],
  ] as const) {
    it(`an entry that cannot be read (${name}) whose process is alive: unknown, never closed`, async () => {
      const kernel = { startEpochMs: START, exe: CLAUDE_EXE };
      const { host, claude } = await setup({}, alive(kernel));
      try {
        fs.writeFileSync(path.join(claude.claudeDir, "sessions", `${claude.pid}.json`), text);
        const p = await host.probe();
        expect(p.state).toBe("unknown");
        expect(p.stale).toBeUndefined();
        expect(await host.detect(claude.sessionId)).toBe("unknown");
        await expect(host.inject("x")).rejects.toThrow();
      } finally {
        await claude.stop();
      }
    });
  }

  it("an entry that cannot be read whose process is gone is left out (the session may read closed)", async () => {
    const { host, claude } = await setup({}, () => ({ alive: false }));
    try {
      fs.writeFileSync(path.join(claude.claudeDir, "sessions", `${claude.pid}.json`), '{"pid"');
      expect((await host.probe()).state).toBe("closed");
    } finally {
      await claude.stop();
    }
  });

  it("presence re-exports the one function", () => {
    expect(processIdentity).toBe(hostIdentity);
  });
});
