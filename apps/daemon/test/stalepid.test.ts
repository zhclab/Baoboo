// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ClaudeCodeHost, type ProcInfo } from "../src/session-bind/claude-host.js";
import type { BoundSession } from "../src/session-bind/types.js";
import { FakeClaude } from "./fake-claude.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pid-"));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
const START = Date.UTC(2026, 10, 10, 23, 58, 21);
const kernel = (): ProcInfo => ({
  alive: true,
  startEpochMs: START + 400,
  exe: "/Users/o/.local/share/claude/versions/2.1.325",
});

let n = 0;
async function probeWith(procStart: string | undefined) {
  const dir = path.join(base, `c${++n}`);
  const claude = await new FakeClaude({ claudeDir: dir, cwd: base }).start();
  const shared = crypto.randomUUID();
  const file = claude.transcriptFile.replace(`${claude.sessionId}.jsonl`, `${shared}.jsonl`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      type: "user",
      uuid: crypto.randomUUID(),
      parentUuid: null,
      isSidechain: false,
      version: "2.1.325",
      cwd: base,
      entrypoint: "cli",
      sessionId: shared,
      timestamp: new Date(0).toISOString(),
      message: { role: "user", content: "hello" },
    }) + "\n",
  );
  fs.utimesSync(file, new Date(0), new Date(0));
  const entry = JSON.parse(
    fs.readFileSync(path.join(dir, "sessions", `${claude.pid}.json`), "utf8"),
  ) as { procStart?: string };
  const binding: BoundSession = {
    host: "claude-code",
    nativeSessionId: shared,
    workdir: base,
    transport: "inbox_socket",
    boundAt: new Date().toISOString(),
    permissionSnapshot: "default",
    mode: "collaborate",
    pid: claude.pid,
    ...(procStart === undefined
      ? {}
      : { procStart: procStart === "same" ? entry.procStart : procStart }),
  };
  const host = new ClaudeCodeHost({
    binding,
    claudeDir: dir,
    platform: "darwin",
    procInfo: kernel,
    recentWriteMs: 0,
  });
  try {
    return await host.probe();
  } finally {
    await claude.stop();
  }
}

describe("a reused process number is not the shared window moving on", () => {
  it("the shared process itself now holds another conversation: superseded (unchanged)", async () => {
    expect((await probeWith("same")).stale).toBe("superseded");
  });
  it("another process got the number: not superseded, the shared conversation reads closed", async () => {
    const p = await probeWith("Mon Nov  9 08:00:00 2026");
    expect(p.stale).toBeUndefined();
    expect(p.state).toBe("closed");
  });
  it("a share recorded before the start was kept: as before (superseded)", async () => {
    expect((await probeWith(undefined)).stale).toBe("superseded");
  });
});
