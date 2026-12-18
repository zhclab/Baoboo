// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexApp } from "../src/adapters/apps/codex.js";
import { FAILURE_SENTENCES } from "../src/status/lifecycle.js";
import { generateDeviceKey, loadDeviceKey, saveDeviceKey } from "../src/core/keys.js";

describe("more cases", () => {
  it("the Codex entry does not say friends are answered in Codex (the app says Codex can't answer friends yet)", () => {
    const text = codexApp.steps.join("\n");
    expect(text.replace("To let friends ask an AI, use Claude Code on a Mac.", "")).not.toMatch(
      /friend/i,
    );
    expect(text).toContain("To let friends ask an AI, use Claude Code on a Mac");
  });

  it("a key others can read says the next step in the message itself, for callers that print only the message", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-key-"));
    const file = path.join(dir, "k", "device.key");
    saveDeviceKey(file, generateDeviceKey().privateKey);
    fs.chmodSync(file, 0o644);
    try {
      loadDeviceKey(file);
      expect.unreachable("a world-readable key must be refused");
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain("To see how to fix that, run:\n  baoboo doctor");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("status sentences", () => {
  it("key_login states the fact and does not promise a fix nobody measured", () => {
    expect(FAILURE_SENTENCES.key_login).toContain("sign-in setting");
    expect(FAILURE_SENTENCES.key_login).not.toMatch(/account instead/);
  });

  it("the sentences with a next step still fit the wire after the server collapses lines (detail max 120, cut at the end, where the step is)", () => {
    for (const reason of [
      "host_config",
      "host_did_not_start",
      "sandbox_denied",
      "needs_owner_permission",
      "not_started",
      "no_work_folder",
      "key_login",
      "host_session_open",
    ] as const) {
      const text = FAILURE_SENTENCES[reason]!;
      expect(text.replace(/\s+/g, " ").length, reason).toBeLessThanOrEqual(120);
      expect(text, reason).toMatch(/^[\x20-\x7e\n]+$/);
    }
  });
});
