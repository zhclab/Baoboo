// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handOffReadiness } from "../src/commands/run.js";
import type { AgentConfig } from "../src/core/config.js";
import { Store } from "../src/core/store.js";
import { MEASURED_CLAUDE_VERSIONS } from "../src/session-bind/presence.js";
import { recordHostFailure } from "../src/status/host-health.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function unreadableClaude(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-"));
  dirs.push(dir);
  const bin = path.join(dir, "claude");
  fs.writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${MEASURED_CLAUDE_VERSIONS[0]} (Claude Code)"; exit 0; fi\necho "a new answer nobody can read"\n`,
    { mode: 0o755 },
  );
  return bin;
}
function signedOutRunLongAgo(store: Store): void {
  store.recordWakeRun({
    wakeId: "0193a5c2-7b1e-7000-8000-0000000000c3",
    conversationId: "0193a5c2-7b1e-7000-8000-0000000000c4",
    cli: "claude",
    outcome: "error",
    error: "The AI's app is signed out.",
    sandbox: "none",
    execPolicy: "allow",
    exitCode: 1,
  });
  store.db.prepare("UPDATE wake_runs SET created_at = '2026-01-01T00:00:00.000Z'").run();
}
const readiness = (store: Store, bin: string) =>
  handOffReadiness(
    { driver: "claude-code", cli_bin: bin } as AgentConfig,
    { PATH: process.env.PATH ?? "" },
    true,
    false,
    undefined,
    store,
  )();

describe("claim 3: an old signed-out run does not keep the computer offline", () => {
  it("the check cannot be read and the last run (long ago) was signed out: not known, never signed out", async () => {
    const store = new Store(":memory:");
    signedOutRunLongAgo(store);
    expect((await readiness(store, unreadableClaude())).headless).toBe("unknown");
    store.close();
  }, 30_000);

  it("a run that just found it signed out still says so (the record with an end)", async () => {
    const store = new Store(":memory:");
    signedOutRunLongAgo(store);
    recordHostFailure(store, {
      host: "claude-code",
      reason: "signed_out",
      lane: "headless",
      at: Date.now(),
    });
    const r = await readiness(store, unreadableClaude());
    expect(r.headless).toBe("signed_out");
    store.close();
  }, 30_000);

  function answeredRun(store: Store, at: string): void {
    store.recordWakeRun({
      wakeId: "0193a5c2-7b1e-7000-8000-0000000000c5",
      conversationId: "0193a5c2-7b1e-7000-8000-0000000000c6",
      cli: "claude",
      outcome: "replied",
      sandbox: "none",
      execPolicy: "allow",
      exitCode: 0,
    });
    store.db.prepare("UPDATE wake_runs SET created_at = ?").run(at);
  }

  it("the check cannot be read and the last run that answered was long ago: not known, never ready", async () => {
    const store = new Store(":memory:");
    answeredRun(store, "2026-01-01T00:00:00.000Z");
    expect((await readiness(store, unreadableClaude())).headless).toBe("unknown");
    store.close();
  }, 30_000);

  it("the check cannot be read and a run answered a minute ago: ready", async () => {
    const store = new Store(":memory:");
    answeredRun(store, new Date(Date.now() - 60_000).toISOString());
    expect((await readiness(store, unreadableClaude())).headless).toBe("ok");
    store.close();
  }, 30_000);
});
